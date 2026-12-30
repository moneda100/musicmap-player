//! Local SQLite store (`state.db`). Keeps the original v1–v3 schema so existing
//! libraries/favorites/playlists keep working, and adds v4 tables for the Rust app.

use std::collections::HashMap;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension, Row};

use crate::model::{HistoryEntry, Lyrics, PlaylistMeta, Track};

pub const SCHEMA_VERSION: i64 = 5;

const M1: &str = r#"
CREATE TABLE IF NOT EXISTS favorites (
    track_key TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    artist TEXT NOT NULL DEFAULT '',
    album TEXT NOT NULL DEFAULT '',
    duration REAL NOT NULL DEFAULT 0,
    cover_url TEXT,
    file_path TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'local',
    added_at REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    track_key TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    artist TEXT NOT NULL DEFAULT '',
    album TEXT NOT NULL DEFAULT '',
    duration REAL NOT NULL DEFAULT 0,
    cover_url TEXT,
    file_path TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'local',
    played_at REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_history_played_at ON history(played_at DESC);
CREATE TABLE IF NOT EXISTS track_binding (
    track_key TEXT PRIMARY KEY,
    file_path TEXT NOT NULL,
    size INTEGER NOT NULL DEFAULT 0,
    mtime REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS session_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL DEFAULT ''
);
"#;

const M2: &str = r#"
CREATE TABLE IF NOT EXISTS playlists (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at REAL NOT NULL DEFAULT 0,
    updated_at REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS playlist_items (
    playlist_id TEXT NOT NULL,
    track_key TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    artist TEXT NOT NULL DEFAULT '',
    album TEXT NOT NULL DEFAULT '',
    duration REAL NOT NULL DEFAULT 0,
    cover_url TEXT,
    file_path TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'local',
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (playlist_id, track_key)
);
CREATE INDEX IF NOT EXISTS idx_playlist_items ON playlist_items(playlist_id, position);
"#;

const M3: &str = r#"
CREATE TABLE IF NOT EXISTS sync_outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    op TEXT NOT NULL,
    item_id TEXT NOT NULL,
    payload TEXT NOT NULL DEFAULT '{}',
    base_version INTEGER NOT NULL DEFAULT 0,
    created_at REAL NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT
);
"#;

const M4: &str = r#"
CREATE TABLE IF NOT EXISTS library_tracks (
    track_key TEXT PRIMARY KEY,
    path TEXT NOT NULL UNIQUE,
    id TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    artist TEXT NOT NULL DEFAULT '',
    album TEXT NOT NULL DEFAULT '',
    genre TEXT NOT NULL DEFAULT '',
    duration REAL NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'local',
    cover_url TEXT,
    mtime REAL NOT NULL DEFAULT 0,
    size INTEGER NOT NULL DEFAULT 0,
    added_at REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_library_artist ON library_tracks(artist, album);
CREATE TABLE IF NOT EXISTS lyrics_cache (
    track_key TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    fetched_at REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS lastfm_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    artist TEXT NOT NULL,
    title TEXT NOT NULL,
    album TEXT NOT NULL DEFAULT '',
    duration REAL NOT NULL DEFAULT 0,
    played_at INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL DEFAULT ''
);
"#;

const M5: &str = r#"
CREATE TABLE IF NOT EXISTS played_tracks (
    track_key TEXT PRIMARY KEY,
    play_count INTEGER NOT NULL DEFAULT 0,
    last_played_at REAL NOT NULL DEFAULT 0
);
"#;

pub fn now_ts() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0)
}

pub struct Store {
    conn: Connection,
    pub path: String,
    pub schema_version: i64,
}

impl Store {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, String> {
        let path = path.as_ref();
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let conn = Connection::open(path).map_err(|e| e.to_string())?;
        let old_version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap_or(0);
        // Safety copy before touching a database created by another version.
        if old_version > 0 && old_version < SCHEMA_VERSION {
            let backup = path.with_file_name(format!(
                "{}.bak-v{}",
                path.file_name().and_then(|s| s.to_str()).unwrap_or("state.db"),
                old_version
            ));
            let _ = std::fs::copy(path, backup);
        }
        conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;")
            .map_err(|e| e.to_string())?;
        let migrations: [(i64, &str); 5] = [(1, M1), (2, M2), (3, M3), (4, M4), (5, M5)];
        for (version, sql) in migrations {
            if version > old_version {
                conn.execute_batch(sql).map_err(|e| e.to_string())?;
            }
        }
        if old_version < SCHEMA_VERSION {
            conn.execute_batch(&format!("PRAGMA user_version = {};", SCHEMA_VERSION))
                .map_err(|e| e.to_string())?;
        }
        Ok(Self {
            conn,
            path: path.to_string_lossy().to_string(),
            schema_version: old_version.max(SCHEMA_VERSION),
        })
    }

    // ----- meta -----
    pub fn set_meta(&self, key: &str, value: &str) -> Result<(), String> {
        self.conn
            .execute("INSERT INTO app_meta(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![key, value])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_meta(&self, key: &str) -> Option<String> {
        self.conn
            .query_row("SELECT value FROM app_meta WHERE key=?1", params![key], |r| r.get(0))
            .optional()
            .ok()
            .flatten()
    }

    // ----- favorites -----
    pub fn add_favorite(&self, t: &Track) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO favorites(track_key,title,artist,album,duration,cover_url,file_path,source,added_at)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)
                 ON CONFLICT(track_key) DO UPDATE SET title=excluded.title, artist=excluded.artist, album=excluded.album,
                   duration=excluded.duration, cover_url=excluded.cover_url, file_path=excluded.file_path, source=excluded.source",
                params![t.key, t.title, t.artist, t.album, t.duration, t.cover_url, t.path, t.source, now_ts()],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn remove_favorite(&self, key: &str) -> Result<(), String> {
        self.conn.execute("DELETE FROM favorites WHERE track_key=?1", params![key]).map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn is_favorite(&self, key: &str) -> bool {
        self.conn
            .query_row("SELECT 1 FROM favorites WHERE track_key=?1", params![key], |_| Ok(()))
            .optional()
            .ok()
            .flatten()
            .is_some()
    }

    pub fn favorites(&self) -> Vec<Track> {
        let mut stmt = match self.conn.prepare(
            "SELECT track_key,title,artist,album,duration,cover_url,file_path,source FROM favorites ORDER BY added_at DESC",
        ) {
            Ok(s) => s,
            Err(_) => return Vec::new(),
        };
        let rows = stmt.query_map([], |r| Ok(row_to_track(r, 0, 1, 2, 3, 4, 5, 6, 7, "")));
        rows.map(|it| it.filter_map(|r| r.ok()).collect()).unwrap_or_default()
    }

    // ----- history -----
    pub fn add_history(&self, t: &Track, played_at: f64) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO history(track_key,title,artist,album,duration,cover_url,file_path,source,played_at)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                params![t.key, t.title, t.artist, t.album, t.duration, t.cover_url, t.path, t.source, played_at],
            )
            .map_err(|e| e.to_string())?;
        self.conn
            .execute(
                "DELETE FROM history WHERE id NOT IN (SELECT id FROM history ORDER BY played_at DESC, id DESC LIMIT 200)",
                [],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn history(&self, limit: usize) -> Vec<HistoryEntry> {
        let mut stmt = match self.conn.prepare(
            "SELECT id, played_at, track_key,title,artist,album,duration,cover_url,file_path,source
             FROM history ORDER BY played_at DESC, id DESC LIMIT ?1",
        ) {
            Ok(s) => s,
            Err(_) => return Vec::new(),
        };
        let rows = stmt.query_map(params![limit as i64], |r| {
            Ok(HistoryEntry {
                history_id: r.get(0)?,
                played_at: r.get(1)?,
                track: row_to_track(r, 2, 3, 4, 5, 6, 7, 8, 9, ""),
            })
        });
        rows.map(|it| it.filter_map(|r| r.ok()).collect()).unwrap_or_default()
    }

    pub fn remove_history(&self, id: i64) -> Result<(), String> {
        self.conn.execute("DELETE FROM history WHERE id=?1", params![id]).map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn clear_history(&self) -> Result<(), String> {
        self.conn.execute("DELETE FROM history", []).map_err(|e| e.to_string())?;
        Ok(())
    }

    // ----- playlists -----
    pub fn create_playlist(&self, id: &str, name: &str) -> Result<PlaylistMeta, String> {
        let ts = now_ts();
        self.conn
            .execute("INSERT INTO playlists(id,name,created_at,updated_at) VALUES(?1,?2,?3,?4)", params![id, name, ts, ts])
            .map_err(|e| e.to_string())?;
        Ok(PlaylistMeta { id: id.into(), name: name.into(), created_at: ts, updated_at: ts })
    }

    pub fn rename_playlist(&self, id: &str, name: &str) -> Result<(), String> {
        self.conn
            .execute("UPDATE playlists SET name=?2, updated_at=?3 WHERE id=?1", params![id, name, now_ts()])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_playlist(&self, id: &str) -> Result<(), String> {
        self.conn.execute("DELETE FROM playlist_items WHERE playlist_id=?1", params![id]).map_err(|e| e.to_string())?;
        self.conn.execute("DELETE FROM playlists WHERE id=?1", params![id]).map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn playlists(&self) -> Vec<PlaylistMeta> {
        let mut stmt = match self.conn.prepare("SELECT id,name,created_at,updated_at FROM playlists ORDER BY name COLLATE NOCASE") {
            Ok(s) => s,
            Err(_) => return Vec::new(),
        };
        let rows = stmt.query_map([], |r| Ok(PlaylistMeta { id: r.get(0)?, name: r.get(1)?, created_at: r.get(2)?, updated_at: r.get(3)? }));
        rows.map(|it| it.filter_map(|r| r.ok()).collect()).unwrap_or_default()
    }

    pub fn playlist_tracks(&self, id: &str) -> Vec<Track> {
        let mut stmt = match self.conn.prepare(
            "SELECT track_key,title,artist,album,duration,cover_url,file_path,source
             FROM playlist_items WHERE playlist_id=?1 ORDER BY position",
        ) {
            Ok(s) => s,
            Err(_) => return Vec::new(),
        };
        let rows = stmt.query_map(params![id], |r| Ok(row_to_track(r, 0, 1, 2, 3, 4, 5, 6, 7, "")));
        rows.map(|it| it.filter_map(|r| r.ok()).collect()).unwrap_or_default()
    }

    pub fn add_to_playlist(&self, id: &str, t: &Track) -> Result<(), String> {
        let pos: i64 = self
            .conn
            .query_row("SELECT COALESCE(MAX(position),-1)+1 FROM playlist_items WHERE playlist_id=?1", params![id], |r| r.get(0))
            .unwrap_or(0);
        self.conn
            .execute(
                "INSERT INTO playlist_items(playlist_id,track_key,title,artist,album,duration,cover_url,file_path,source,position)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)
                 ON CONFLICT(playlist_id,track_key) DO NOTHING",
                params![id, t.key, t.title, t.artist, t.album, t.duration, t.cover_url, t.path, t.source, pos],
            )
            .map_err(|e| e.to_string())?;
        self.conn.execute("UPDATE playlists SET updated_at=?2 WHERE id=?1", params![id, now_ts()]).map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn remove_from_playlist(&self, id: &str, key: &str) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM playlist_items WHERE playlist_id=?1 AND track_key=?2", params![id, key])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn reorder_playlist(&self, id: &str, keys: &[String]) -> Result<(), String> {
        let tx = self.conn.unchecked_transaction().map_err(|e| e.to_string())?;
        for (i, key) in keys.iter().enumerate() {
            tx.execute(
                "UPDATE playlist_items SET position=?3 WHERE playlist_id=?1 AND track_key=?2",
                params![id, key, i as i64],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())
    }

    // ----- session / bindings -----
    pub fn set_session(&self, key: &str, value: &str) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO session_state(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                params![key, value],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_session(&self, key: &str) -> Option<String> {
        self.conn
            .query_row("SELECT value FROM session_state WHERE key=?1", params![key], |r| r.get(0))
            .optional()
            .ok()
            .flatten()
    }

    pub fn set_binding(&self, key: &str, path: &str, size: u64, mtime: f64) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO track_binding(track_key,file_path,size,mtime) VALUES(?1,?2,?3,?4)
                 ON CONFLICT(track_key) DO UPDATE SET file_path=excluded.file_path, size=excluded.size, mtime=excluded.mtime",
                params![key, path, size as i64, mtime],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_binding(&self, key: &str) -> Option<String> {
        self.conn
            .query_row("SELECT file_path FROM track_binding WHERE track_key=?1", params![key], |r| r.get(0))
            .optional()
            .ok()
            .flatten()
    }

    // ----- library index -----
    pub fn library_existing(&self) -> HashMap<String, (f64, u64)> {
        let mut out = HashMap::new();
        if let Ok(mut stmt) = self.conn.prepare("SELECT path,mtime,size FROM library_tracks") {
            if let Ok(rows) = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, f64>(1)?, r.get::<_, i64>(2)? as u64))) {
                for row in rows.flatten() {
                    out.insert(row.0, (row.1, row.2));
                }
            }
        }
        out
    }

    pub fn upsert_library(&self, rows: &[(Track, f64, u64)]) -> Result<(), String> {
        if rows.is_empty() {
            return Ok(());
        }
        let tx = self.conn.unchecked_transaction().map_err(|e| e.to_string())?;
        {
            let ts = now_ts();
            let mut get_added = tx
                .prepare("SELECT added_at FROM library_tracks WHERE track_key=?1 OR path=?2 LIMIT 1")
                .map_err(|e| e.to_string())?;
            // A row can collide on either unique column: duplicate copies share
            // track_key, tag edits keep the path but change the key. Delete both
            // conflicts inside the transaction so INSERT can never fail on UNIQUE.
            let mut del = tx
                .prepare("DELETE FROM library_tracks WHERE track_key=?1 OR path=?2")
                .map_err(|e| e.to_string())?;
            let mut ins = tx
                .prepare(
                    "INSERT INTO library_tracks(track_key,path,id,title,artist,album,genre,duration,source,cover_url,mtime,size,added_at)
                     VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
                )
                .map_err(|e| e.to_string())?;
            for (t, mtime, size) in rows {
                let added_at: f64 = get_added
                    .query_row(params![t.key, t.path], |r| r.get(0))
                    .optional()
                    .ok()
                    .flatten()
                    .unwrap_or(ts);
                del.execute(params![t.key, t.path]).map_err(|e| e.to_string())?;
                ins.execute(params![
                    t.key, t.path, t.id, t.title, t.artist, t.album, t.genre, t.duration, t.source, t.cover_url, mtime, *size as i64, added_at
                ])
                .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())
    }

    /// Remove tracks from the library index only; files on disk are untouched.
    pub fn delete_library_keys(&self, keys: &[String]) -> Result<usize, String> {
        if keys.is_empty() {
            return Ok(0);
        }
        let tx = self.conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let mut removed = 0;
        {
            let mut stmt = tx.prepare("DELETE FROM library_tracks WHERE track_key=?1").map_err(|e| e.to_string())?;
            for k in keys {
                removed += stmt.execute(params![k]).map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(removed)
    }

    pub fn delete_library_paths(&self, paths: &[String]) -> Result<(), String> {
        if paths.is_empty() {
            return Ok(());
        }
        let tx = self.conn.unchecked_transaction().map_err(|e| e.to_string())?;
        {
            let mut stmt = tx.prepare("DELETE FROM library_tracks WHERE path=?1").map_err(|e| e.to_string())?;
            for p in paths {
                stmt.execute(params![p]).map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn all_library_tracks(&self) -> Vec<Track> {
        let mut stmt = match self.conn.prepare(
            "SELECT track_key,title,artist,album,duration,cover_url,path,source,genre FROM library_tracks ORDER BY artist COLLATE NOCASE, album COLLATE NOCASE, title COLLATE NOCASE",
        ) {
            Ok(s) => s,
            Err(_) => return Vec::new(),
        };
        let rows = stmt.query_map([], |r| Ok(row_to_track(r, 0, 1, 2, 3, 4, 5, 6, 7, &r.get::<_, String>(8)?)));
        rows.map(|it| it.filter_map(|r| r.ok()).collect()).unwrap_or_default()
    }

    // ----- lyrics cache -----
    pub fn get_lyrics(&self, key: &str) -> Option<Lyrics> {
        let payload: String = self
            .conn
            .query_row("SELECT payload FROM lyrics_cache WHERE track_key=?1", params![key], |r| r.get(0))
            .optional()
            .ok()
            .flatten()?;
        serde_json::from_str(&payload).ok()
    }

    pub fn put_lyrics(&self, key: &str, lyrics: &Lyrics) -> Result<(), String> {
        let payload = serde_json::to_string(lyrics).map_err(|e| e.to_string())?;
        self.conn
            .execute(
                "INSERT INTO lyrics_cache(track_key,payload,fetched_at) VALUES(?1,?2,?3)
                 ON CONFLICT(track_key) DO UPDATE SET payload=excluded.payload, fetched_at=excluded.fetched_at",
                params![key, payload, now_ts()],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    // ----- played tracks (lifetime "already heard" markers) -----
    pub fn mark_played(&self, key: &str, played_at: f64) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO played_tracks(track_key,play_count,last_played_at) VALUES(?1,1,?2)
                 ON CONFLICT(track_key) DO UPDATE SET play_count=play_count+1, last_played_at=excluded.last_played_at",
                params![key, played_at],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn played_keys(&self) -> Vec<String> {
        let mut stmt = match self.conn.prepare("SELECT track_key FROM played_tracks ORDER BY last_played_at DESC") {
            Ok(s) => s,
            Err(_) => return Vec::new(),
        };
        let rows = stmt.query_map([], |r| r.get::<_, String>(0));
        rows.map(|it| it.filter_map(|r| r.ok()).collect()).unwrap_or_default()
    }

    // ----- last.fm queue -----
    pub fn enqueue_scrobble(&self, artist: &str, title: &str, album: &str, duration: f64, played_at: i64) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO lastfm_queue(artist,title,album,duration,played_at) VALUES(?1,?2,?3,?4,?5)",
                params![artist, title, album, duration, played_at],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn pending_scrobbles(&self, limit: usize) -> Vec<(i64, String, String, String, f64, i64, i64)> {
        let mut out = Vec::new();
        let Ok(mut stmt) = self.conn.prepare(
            "SELECT id,artist,title,album,duration,played_at,attempts FROM lastfm_queue ORDER BY id LIMIT ?1",
        ) else { return out };
        if let Ok(rows) = stmt.query_map(params![limit as i64], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?))
        }) {
            out.extend(rows.flatten());
        }
        out
    }

    pub fn delete_scrobble(&self, id: i64) -> Result<(), String> {
        self.conn.execute("DELETE FROM lastfm_queue WHERE id=?1", params![id]).map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn bump_scrobble_attempt(&self, id: i64) -> Result<(), String> {
        self.conn.execute("UPDATE lastfm_queue SET attempts=attempts+1 WHERE id=?1", params![id]).map_err(|e| e.to_string())?;
        self.conn.execute("DELETE FROM lastfm_queue WHERE attempts>=10", []).map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn query_i64(&self, sql: &str) -> i64 {
        self.conn.query_row(sql, [], |r| r.get(0)).unwrap_or(0)
    }
}

fn row_to_track(r: &Row, key: usize, title: usize, artist: usize, album: usize, duration: usize, cover: usize, path: usize, source: usize, genre: &str) -> Track {
    let source_val: String = r.get(source).unwrap_or_else(|_| "local".into());
    let file_path: String = r.get(path).unwrap_or_default();
    let track_key: String = r.get(key).unwrap_or_default();
    Track {
        id: if source_val == "youtube" {
            track_key.strip_prefix("yt:").unwrap_or(&track_key).to_string()
        } else {
            file_path.clone()
        },
        key: track_key,
        title: r.get(title).unwrap_or_default(),
        artist: r.get(artist).unwrap_or_default(),
        album: r.get(album).unwrap_or_default(),
        genre: genre.to_string(),
        path: file_path,
        duration: r.get(duration).unwrap_or(0.0),
        source: source_val,
        cover_url: r.get(cover).unwrap_or(None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn track(title: &str) -> Track {
        Track::local(format!("/music/{}.mp3", title), title.into(), "Artist".into(), "Album".into(), "Rock".into(), 120.0)
    }

    #[test]
    fn migrations_are_idempotent() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.db");
        let s = Store::open(&path).unwrap();
        assert_eq!(s.query_i64("PRAGMA user_version"), SCHEMA_VERSION);
        drop(s);
        let s = Store::open(&path).unwrap();
        assert_eq!(s.query_i64("PRAGMA user_version"), SCHEMA_VERSION);
    }

    #[test]
    fn opens_legacy_v3_database_and_backs_up() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.db");
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(M1).unwrap();
            conn.execute_batch(M2).unwrap();
            conn.execute_batch(M3).unwrap();
            conn.execute_batch("PRAGMA user_version=3;").unwrap();
            conn.execute(
                "INSERT INTO favorites(track_key,title,artist,album,duration,file_path,source,added_at) VALUES('local:x','Old','Artist','Album',100,'C:/old.mp3','local',1)",
                [],
            ).unwrap();
        }
        let s = Store::open(&path).unwrap();
        assert!(s.is_favorite("local:x"));
        assert_eq!(s.favorites()[0].path, "C:/old.mp3");
        assert!(dir.path().join("state.db.bak-v3").exists());
    }

    #[test]
    fn favorites_roundtrip() {
        let s = Store::open(":memory:").unwrap();
        let t = track("Song");
        s.add_favorite(&t).unwrap();
        assert!(s.is_favorite(&t.key));
        s.remove_favorite(&t.key).unwrap();
        assert!(!s.is_favorite(&t.key));
    }

    #[test]
    fn history_is_capped_at_200() {
        let s = Store::open(":memory:").unwrap();
        for i in 0..250 {
            s.add_history(&track(&format!("T{}", i)), i as f64).unwrap();
        }
        assert_eq!(s.query_i64("SELECT COUNT(*) FROM history"), 200);
        assert_eq!(s.history(5)[0].track.title, "T249");
    }

    #[test]
    fn playlists_roundtrip_and_dedupe() {
        let s = Store::open(":memory:").unwrap();
        s.create_playlist("p1", "Favoritas").unwrap();
        let t = track("Song");
        s.add_to_playlist("p1", &t).unwrap();
        s.add_to_playlist("p1", &t).unwrap();
        assert_eq!(s.playlist_tracks("p1").len(), 1);
        s.add_to_playlist("p1", &track("Other")).unwrap();
        let keys: Vec<String> = s.playlist_tracks("p1").iter().map(|t| t.key.clone()).collect();
        s.reorder_playlist("p1", &[keys[1].clone(), keys[0].clone()]).unwrap();
        assert_eq!(s.playlist_tracks("p1")[0].title, "Other");
        s.remove_from_playlist("p1", &t.key).unwrap();
        assert_eq!(s.playlist_tracks("p1").len(), 1);
    }

    #[test]
    fn library_upsert_and_delete() {
        let s = Store::open(":memory:").unwrap();
        let t = track("A");
        s.upsert_library(&[(t.clone(), 1.0, 10)]).unwrap();
        assert_eq!(s.all_library_tracks().len(), 1);
        assert_eq!(s.all_library_tracks()[0].genre, "Rock");
        s.upsert_library(&[(t.clone(), 2.0, 20)]).unwrap();
        assert_eq!(s.library_existing().get(&t.path).unwrap().0, 2.0);
        s.delete_library_paths(&[t.path.clone()]).unwrap();
        assert!(s.all_library_tracks().is_empty());
    }

    #[test]
    fn upsert_library_resolves_key_and_path_collisions() {
        let s = Store::open(":memory:").unwrap();
        let mut a = Track::default();
        a.key = "k1".into();
        a.path = "C:/music/a.mp3".into();
        a.title = "A".into();
        a.source = "local".into();
        s.upsert_library(&[(a.clone(), 1.0, 10)]).unwrap();
        // Same track_key from another path (duplicate copy) replaces the old row.
        let mut b = a.clone();
        b.path = "C:/music/copy/a.mp3".into();
        s.upsert_library(&[(b, 2.0, 11)]).unwrap();
        let all = s.all_library_tracks();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].path, "C:/music/copy/a.mp3");
        // Same path with a new key (tag edit) replaces the old key.
        let mut c = a.clone();
        c.key = "k2".into();
        c.path = "C:/music/copy/a.mp3".into();
        s.upsert_library(&[(c, 3.0, 12)]).unwrap();
        let all = s.all_library_tracks();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].key, "k2");
        // Duplicate keys inside one batch collapse to a single row.
        let mut d1 = Track::default();
        d1.key = "k3".into();
        d1.path = "C:/music/d1.mp3".into();
        d1.source = "local".into();
        let mut d2 = d1.clone();
        d2.path = "C:/music/d2.mp3".into();
        s.upsert_library(&[(d1, 1.0, 1), (d2, 1.0, 1)]).unwrap();
        assert_eq!(s.query_i64("SELECT COUNT(*) FROM library_tracks WHERE track_key='k3'"), 1);
        assert_eq!(s.query_i64("SELECT COUNT(*) FROM library_tracks"), 2);
    }

    #[test]
    fn delete_library_keys_removes_only_index_rows() {
        let s = Store::open(":memory:").unwrap();
        let t = track("A");
        let other = track("B");
        s.upsert_library(&[(t.clone(), 1.0, 10), (other.clone(), 1.0, 10)]).unwrap();
        let removed = s.delete_library_keys(&[t.key.clone(), "missing".into()]).unwrap();
        assert_eq!(removed, 1);
        let all = s.all_library_tracks();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].key, other.key);
    }

    #[test]
    fn played_tracks_are_counted_once_per_key() {
        let s = Store::open(":memory:").unwrap();
        s.mark_played("local:a", 10.0).unwrap();
        s.mark_played("local:b", 20.0).unwrap();
        s.mark_played("local:a", 30.0).unwrap();
        assert_eq!(s.played_keys(), vec!["local:a".to_string(), "local:b".to_string()]);
        assert_eq!(s.query_i64("SELECT play_count FROM played_tracks WHERE track_key='local:a'"), 2);
    }

    #[test]
    fn lyrics_cache_roundtrip() {
        let s = Store::open(":memory:").unwrap();
        let l = crate::lyrics::lyrics_from_lrc("[00:01]hola", "lrclib");
        s.put_lyrics("yt:abc", &l).unwrap();
        assert_eq!(s.get_lyrics("yt:abc").unwrap().plain, "hola");
        assert!(s.get_lyrics("missing").is_none());
    }

    #[test]
    fn lastfm_queue_roundtrip() {
        let s = Store::open(":memory:").unwrap();
        s.enqueue_scrobble("A", "T", "", 100.0, 123).unwrap();
        let pending = s.pending_scrobbles(10);
        assert_eq!(pending.len(), 1);
        s.delete_scrobble(pending[0].0).unwrap();
        assert!(s.pending_scrobbles(10).is_empty());
    }
}
