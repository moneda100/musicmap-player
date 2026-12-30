//! Tauri commands exposed to the UI.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use mpp_core::config::{save_config, AppConfig};
use mpp_core::genres::{GenreRec, GenreMapDto, Neighbor};
use mpp_core::lyrics::lyrics_from_lrc;
use mpp_core::model::{DownloadJob, HistoryEntry, Lyrics, PlaylistMeta, Track};
use mpp_core::playlist::{self, RepeatMode};
use mpp_core::trackkey::normalize_text;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::audio::{Cmd, PlayerSnapshot};
use crate::library::{ScanSummary, TagPatch};
use crate::state::{AppState, Bootstrap, ToolsStatus};
use crate::youtube::{DownloadRequest, SearchPage};

// ---------------- bootstrap / config ----------------

#[tauri::command]
pub fn bootstrap(app: AppHandle) -> Bootstrap {
    let st = app.state::<AppState>();
    let config = st.config.lock().unwrap().clone();
    let (favorites, history, played, playlists, order_json) = {
        let store = st.store.lock().unwrap();
        (
            store.favorites(),
            store.history(100),
            store.played_keys(),
            store.playlists(),
            store.get_session("library_order"),
        )
    };
    let library_order: Vec<String> = order_json.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
    let library_count = st.library.read().unwrap().len();
    let attribution = st.genres.dto().attribution;
    Bootstrap {
        version: env!("CARGO_PKG_VERSION").to_string(),
        config,
        genres: st.genres.dto(),
        favorites,
        history,
        played,
        playlists,
        player: st.player.snapshot(),
        library_count,
        library_order,
        tools: st.tools_status(),
        data_root: st.paths.root.to_string_lossy().to_string(),
        attribution,
    }
}

#[tauri::command]
pub fn save_settings(app: AppHandle, config: AppConfig) -> Result<AppConfig, String> {
    let st = app.state::<AppState>();
    let mut cfg = config;
    cfg.volume = cfg.volume.min(100);
    cfg.repeat_mode = match cfg.repeat_mode.as_str() {
        "all" | "one" => cfg.repeat_mode.clone(),
        _ => "none".into(),
    };
    save_config(&st.paths.root, &cfg)?;
    {
        let mut guard = st.config.lock().unwrap();
        *guard = cfg.clone();
    }
    st.player.send(Cmd::SetVolume(cfg.volume));
    st.player.send(Cmd::SetShuffle(cfg.shuffle));
    st.player.send(Cmd::SetRepeat(RepeatMode::parse(&cfg.repeat_mode)));
    let ytdlp = crate::youtube::find_ytdlp(&cfg.ytdlp_path, &st.paths.bin_dir());
    {
        let mut guard = st.ytdlp.lock().unwrap();
        *guard = ytdlp.clone();
    }
    st.player.send(Cmd::SetYtdlp(ytdlp));
    Ok(cfg)
}

// ---------------- dialogs ----------------

#[tauri::command]
pub fn pick_folder() -> Option<String> {
    rfd::FileDialog::new().pick_folder().map(|p| p.to_string_lossy().to_string())
}

#[tauri::command]
pub fn pick_files() -> Vec<String> {
    rfd::FileDialog::new()
        .add_filter("Audio", crate::library::AUDIO_EXTS)
        .pick_files()
        .map(|v| v.into_iter().map(|p| p.to_string_lossy().to_string()).collect())
        .unwrap_or_default()
}

#[tauri::command]
pub fn pick_m3u() -> Option<String> {
    rfd::FileDialog::new().add_filter("Playlist M3U", &["m3u", "m3u8"]).pick_file().map(|p| p.to_string_lossy().to_string())
}

// ---------------- library ----------------

#[tauri::command]
pub fn get_library(app: AppHandle) -> Vec<Track> {
    app.state::<AppState>().library.read().unwrap().clone()
}

/// Insert a single audio file (e.g. a finished download) into the library without a full scan.
#[tauri::command]
pub fn add_local_file(app: AppHandle, path: String) -> Result<Track, String> {
    let p = PathBuf::from(&path);
    if !p.is_file() {
        return Err("El archivo no existe".into());
    }
    if !crate::library::is_audio(&p) {
        return Err("Formato de audio no compatible".into());
    }
    let track = crate::library::read_track_metadata(&p).ok_or("No se pudieron leer los metadatos del archivo")?;
    let meta = std::fs::metadata(&p).map_err(|e| e.to_string())?;
    let mtime = crate::library::mtime_secs(&meta);
    let size = meta.len();
    let st = app.state::<AppState>();
    let tracks = {
        let store = st.store.lock().unwrap();
        store.upsert_library(&[(track.clone(), mtime, size)])?;
        store.all_library_tracks()
    };
    st.set_library(tracks);
    Ok(track)
}

#[tauri::command]
pub async fn scan_library(app: AppHandle, dirs: Option<Vec<String>>) -> Result<ScanSummary, String> {
    {
        let st = app.state::<AppState>();
        if st.scanning.swap(true, Ordering::SeqCst) {
            return Err("Ya hay un escaneo en curso".into());
        }
    }
    let app2 = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || -> Result<ScanSummary, String> {
        let st = app2.state::<AppState>();
        let target_dirs = match dirs {
            Some(d) => d,
            None => st.config.lock().unwrap().library_dirs.clone(),
        };
        let existing = st.store.lock().unwrap().library_existing();
        let emitter = app2.clone();
        let (upserts, removed, mut summary) = crate::library::scan_dirs(&target_dirs, &existing, |seen, _| {
            if seen % 150 == 0 {
                let _ = emitter.emit("library://scan-progress", serde_json::json!({"filesSeen": seen}));
            }
        });
        let (tracks, total) = {
            let store = st.store.lock().unwrap();
            store.upsert_library(&upserts)?;
            store.delete_library_paths(&removed)?;
            let tracks = store.all_library_tracks();
            let total = tracks.len();
            (tracks, total)
        };
        summary.total = total;
        st.set_library(tracks);
        let max_mb = st.config.lock().unwrap().max_cache_mb;
        crate::library::prune_cache(&st.paths.cache_dir(), max_mb);
        let _ = app2.emit("library://updated", &summary);
        Ok(summary)
    })
    .await
    .map_err(|e| e.to_string())?;
    app.state::<AppState>().scanning.store(false, Ordering::SeqCst);
    result
}

#[tauri::command]
pub fn search_local(app: AppHandle, query: String, limit: Option<usize>) -> Vec<Track> {
    let q = normalize_text(&query);
    if q.is_empty() {
        return Vec::new();
    }
    let st = app.state::<AppState>();
    let lib = st.library.read().unwrap();
    let idx = st.search_index.read().unwrap();
    let limit = limit.unwrap_or(300);
    let mut scored: Vec<(u8, &Track)> = Vec::new();
    for (t, text) in lib.iter().zip(idx.iter()) {
        let score = if text.title.starts_with(&q) {
            0
        } else if text.title.contains(&q) {
            1
        } else if text.artist.contains(&q) {
            2
        } else if text.album.contains(&q) {
            3
        } else {
            continue;
        };
        scored.push((score, t));
    }
    scored.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.title.cmp(&b.1.title)));
    scored.into_iter().take(limit).map(|(_, t)| t.clone()).collect()
}

#[tauri::command]
pub async fn get_cover(app: AppHandle, track: Track) -> Option<String> {
    let st = app.state::<AppState>();
    let covers = st.paths.covers_dir();
    if track.is_youtube() || track.cover_url.as_deref().map(|u| u.starts_with("http")).unwrap_or(false) {
        let id = track.id.trim_start_matches("yt:");
        let cache_file = covers.join(format!("yt-{}.jpg", simple_key(id)));
        if cache_file.is_file() {
            if let Ok(bytes) = std::fs::read(&cache_file) {
                return Some(crate::library::to_data_url(&bytes));
            }
        }
        let url = track
            .cover_url
            .clone()
            .filter(|u| u.starts_with("http"))
            .unwrap_or_else(|| format!("https://i.ytimg.com/vi/{}/mqdefault.jpg", id));
        let resp = st.http.get(&url).timeout(Duration::from_secs(6)).send().await.ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let bytes = resp.bytes().await.ok()?;
        let cache2 = cache_file.clone();
        tauri::async_runtime::spawn_blocking(move || crate::library::process_and_cache(&bytes, &cache2))
            .await
            .ok()
            .flatten()
    } else if !track.path.is_empty() {
        let cover_path = track.path.clone();
        let dir = covers.clone();
        tauri::async_runtime::spawn_blocking(move || crate::library::local_cover_data_url(Path::new(&cover_path), &dir))
            .await
            .ok()
            .flatten()
    } else {
        None
    }
}

#[tauri::command]
pub async fn update_tags(app: AppHandle, paths: Vec<String>, patch: TagPatch) -> Result<serde_json::Value, String> {
    let app2 = app.clone();
    let res = tauri::async_runtime::spawn_blocking(move || -> Result<serde_json::Value, String> {
        let (updated, errors) = crate::library::write_tags(&paths, &patch);
        let st = app2.state::<AppState>();
        let mut changes = Vec::new();
        for p in &paths {
            let path = Path::new(p);
            if let Ok(meta) = std::fs::metadata(path) {
                if let Some(track) = crate::library::read_track_metadata(path) {
                    changes.push((track, crate::library::mtime_secs(&meta), meta.len()));
                }
            }
        }
        if !changes.is_empty() {
            let tracks = {
                let store = st.store.lock().unwrap();
                store.upsert_library(&changes)?;
                store.all_library_tracks()
            };
            st.set_library(tracks);
        }
        Ok(serde_json::json!({"updated": updated, "errors": errors}))
    })
    .await
    .map_err(|e| e.to_string())?;
    res
}

/// Remove tracks from the library index (files on disk are kept).
#[tauri::command]
pub fn remove_library_tracks(app: AppHandle, keys: Vec<String>) -> Result<usize, String> {
    let st = app.state::<AppState>();
    let tracks = {
        let store = st.store.lock().unwrap();
        let removed = store.delete_library_keys(&keys)?;
        (store.all_library_tracks(), removed)
    };
    let (tracks, removed) = tracks;
    st.set_library(tracks);
    let total = st.library.read().unwrap().len();
    let _ = app.emit("library://updated", &ScanSummary { added: 0, updated: 0, removed, total, files_seen: 0 });
    Ok(removed)
}

/// Delete local audio files from disk and drop them from the library.
#[tauri::command]
pub async fn delete_library_files(app: AppHandle, keys: Vec<String>) -> Result<serde_json::Value, String> {
    let app2 = app.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<serde_json::Value, String> {
        let st = app2.state::<AppState>();
        // Resolve keys against the backend library, never trust arbitrary UI paths.
        let targets: Vec<Track> = {
            let lib = st.library.read().unwrap();
            lib.iter()
                .filter(|t| keys.contains(&t.key) && t.source == "local" && !t.path.is_empty())
                .cloned()
                .collect()
        };
        let mut deleted_keys: Vec<String> = Vec::new();
        let mut errors: Vec<String> = Vec::new();
        for t in targets {
            let p = Path::new(&t.path);
            if !crate::library::is_audio(p) {
                errors.push(format!("{}: no es un archivo de audio", t.title));
                continue;
            }
            match std::fs::remove_file(p) {
                Ok(_) => deleted_keys.push(t.key.clone()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => deleted_keys.push(t.key.clone()),
                Err(e) => errors.push(format!("{}: {}", t.title, e)),
            }
        }
        let removed = deleted_keys.len();
        let tracks = {
            let store = st.store.lock().unwrap();
            if !deleted_keys.is_empty() {
                store.delete_library_keys(&deleted_keys)?;
            }
            store.all_library_tracks()
        };
        st.set_library(tracks);
        let total = st.library.read().unwrap().len();
        let _ = app2.emit("library://updated", &ScanSummary { added: 0, updated: 0, removed, total, files_seen: 0 });
        Ok(serde_json::json!({ "removed": removed, "errors": errors }))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Persist the user's manual library order (list of track keys).
#[tauri::command]
pub fn set_library_order(app: AppHandle, keys: Vec<String>) -> Result<(), String> {
    let st = app.state::<AppState>();
    let json = serde_json::to_string(&keys).map_err(|e| e.to_string())?;
    let res = st.store.lock().unwrap().set_session("library_order", &json);
    res
}

#[tauri::command]
pub fn prune_cache(app: AppHandle) -> u64 {
    let st = app.state::<AppState>();
    let max_mb = st.config.lock().unwrap().max_cache_mb;
    crate::library::prune_cache(&st.paths.cache_dir(), max_mb)
}

// ---------------- favorites / history / playlists ----------------

#[tauri::command]
pub fn toggle_favorite(app: AppHandle, track: Track) -> Result<bool, String> {
    let st = app.state::<AppState>();
    let store = st.store.lock().unwrap();
    if store.is_favorite(&track.key) {
        store.remove_favorite(&track.key)?;
        Ok(false)
    } else {
        store.add_favorite(&track)?;
        Ok(true)
    }
}

#[tauri::command]
pub fn get_favorites(app: AppHandle) -> Vec<Track> {
    app.state::<AppState>().store.lock().unwrap().favorites()
}

#[tauri::command]
pub fn get_history(app: AppHandle, limit: Option<usize>) -> Vec<HistoryEntry> {
    app.state::<AppState>().store.lock().unwrap().history(limit.unwrap_or(200))
}

#[tauri::command]
pub fn remove_history(app: AppHandle, id: i64) -> Result<(), String> {
    app.state::<AppState>().store.lock().unwrap().remove_history(id)
}

#[tauri::command]
pub fn clear_history(app: AppHandle) -> Result<(), String> {
    app.state::<AppState>().store.lock().unwrap().clear_history()
}

#[tauri::command]
pub fn create_playlist(app: AppHandle, name: String) -> Result<PlaylistMeta, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("El nombre no puede estar vacío".into());
    }
    let id = uuid::Uuid::new_v4().to_string();
    app.state::<AppState>().store.lock().unwrap().create_playlist(&id, name)
}

#[tauri::command]
pub fn rename_playlist(app: AppHandle, id: String, name: String) -> Result<(), String> {
    app.state::<AppState>().store.lock().unwrap().rename_playlist(&id, name.trim())
}

#[tauri::command]
pub fn delete_playlist(app: AppHandle, id: String) -> Result<(), String> {
    app.state::<AppState>().store.lock().unwrap().delete_playlist(&id)
}

#[tauri::command]
pub fn get_playlists(app: AppHandle) -> Vec<PlaylistMeta> {
    app.state::<AppState>().store.lock().unwrap().playlists()
}

#[tauri::command]
pub fn get_playlist_tracks(app: AppHandle, id: String) -> Vec<Track> {
    app.state::<AppState>().store.lock().unwrap().playlist_tracks(&id)
}

#[tauri::command]
pub fn add_to_playlist(app: AppHandle, id: String, tracks: Vec<Track>) -> Result<(), String> {
    let st = app.state::<AppState>();
    let store = st.store.lock().unwrap();
    for t in tracks {
        store.add_to_playlist(&id, &t)?;
    }
    Ok(())
}

#[tauri::command]
pub fn remove_from_playlist(app: AppHandle, id: String, key: String) -> Result<(), String> {
    app.state::<AppState>().store.lock().unwrap().remove_from_playlist(&id, &key)
}

#[tauri::command]
pub fn reorder_playlist(app: AppHandle, id: String, keys: Vec<String>) -> Result<(), String> {
    app.state::<AppState>().store.lock().unwrap().reorder_playlist(&id, &keys)
}

#[tauri::command]
pub fn save_queue_as_playlist(app: AppHandle, name: String) -> Result<PlaylistMeta, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("El nombre no puede estar vacío".into());
    }
    let st = app.state::<AppState>();
    let tracks = st.player.snapshot().tracks;
    if tracks.is_empty() {
        return Err("La cola está vacía".into());
    }
    let id = uuid::Uuid::new_v4().to_string();
    let store = st.store.lock().unwrap();
    let meta = store.create_playlist(&id, name)?;
    for t in tracks {
        store.add_to_playlist(&id, &t)?;
    }
    Ok(meta)
}

#[tauri::command]
pub fn export_playlist(app: AppHandle, id: String, format: String, path: Option<String>, tracks: Option<Vec<Track>>) -> Result<String, String> {
    let st = app.state::<AppState>();
    let tracks = match tracks {
        Some(t) => t,
        None => st.store.lock().unwrap().playlist_tracks(&id),
    };
    let ext = if format == "json" { "json" } else { "m3u" };
    let path = match path {
        Some(p) => p,
        None => {
            let default_name = st
                .store
                .lock()
                .unwrap()
                .playlists()
                .into_iter()
                .find(|p| p.id == id)
                .map(|p| format!("{}.{}", p.name, ext))
                .unwrap_or_else(|| format!("playlist.{}", ext));
            let picked = rfd::FileDialog::new()
                .add_filter(ext, &[ext])
                .set_file_name(&default_name)
                .save_file()
                .ok_or("Exportación cancelada")?;
            picked.to_string_lossy().to_string()
        }
    };
    let content = if ext == "json" { playlist::to_json(&tracks) } else { playlist::to_m3u(&tracks) };
    std::fs::write(&path, content).map_err(|e| e.to_string())?;
    Ok(path)
}

#[tauri::command]
pub fn import_m3u(app: AppHandle, path: Option<String>) -> Result<PlaylistMeta, String> {
    let path = match path {
        Some(p) => p,
        None => rfd::FileDialog::new().add_filter("M3U", &["m3u", "m3u8"]).pick_file().ok_or("Importación cancelada")?.to_string_lossy().to_string(),
    };
    let content = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let base = Path::new(&path).parent();
    let mut tracks = playlist::parse_m3u(&content, base);
    // Enrich imported paths with library metadata when available.
    let st = app.state::<AppState>();
    {
        let lib = st.library.read().unwrap();
        let by_path: HashMap<String, &Track> = lib.iter().map(|t| (t.path.to_lowercase(), t)).collect();
        for t in tracks.iter_mut() {
            if let Some(known) = by_path.get(&t.path.to_lowercase()) {
                let known = (*known).clone();
                *t = known;
            }
        }
    }
    tracks.retain(|t| !t.path.is_empty());
    if tracks.is_empty() {
        return Err("La lista no contiene pistas válidas".into());
    }
    let name = Path::new(&path).file_stem().and_then(|s| s.to_str()).unwrap_or("Importada").to_string();
    let id = uuid::Uuid::new_v4().to_string();
    let store = st.store.lock().unwrap();
    let meta = store.create_playlist(&id, &name)?;
    for t in &tracks {
        store.add_to_playlist(&id, t)?;
    }
    Ok(meta)
}

// ---------------- player ----------------

#[tauri::command]
pub fn player_state(app: AppHandle) -> PlayerSnapshot {
    app.state::<AppState>().player.snapshot()
}

#[tauri::command]
pub fn player_set_queue(app: AppHandle, tracks: Vec<Track>, start: usize, autoplay: bool) {
    app.state::<AppState>().player.send(Cmd::SetQueue { tracks, start, autoplay });
}

#[tauri::command]
pub fn player_enqueue(app: AppHandle, tracks: Vec<Track>) {
    app.state::<AppState>().player.send(Cmd::Enqueue(tracks));
}

#[tauri::command]
pub fn player_play_at(app: AppHandle, index: usize) {
    app.state::<AppState>().player.send(Cmd::PlayAt(index));
}

#[tauri::command]
pub fn player_toggle(app: AppHandle) {
    app.state::<AppState>().player.send(Cmd::Toggle);
}

#[tauri::command]
pub fn player_next(app: AppHandle) {
    app.state::<AppState>().player.send(Cmd::Next);
}

#[tauri::command]
pub fn player_prev(app: AppHandle) {
    app.state::<AppState>().player.send(Cmd::Prev);
}

#[tauri::command]
pub fn player_stop(app: AppHandle) {
    app.state::<AppState>().player.send(Cmd::Stop);
}

#[tauri::command]
pub fn player_seek(app: AppHandle, seconds: f64) {
    if seconds.is_finite() {
        app.state::<AppState>().player.send(Cmd::Seek(seconds.max(0.0)));
    }
}

#[tauri::command]
pub fn player_set_volume(app: AppHandle, volume: u8) {
    let v = volume.min(100);
    app.state::<AppState>().player.send(Cmd::SetVolume(v));
    {
        let st = app.state::<AppState>();
        st.config.lock().unwrap().volume = v;
    }
}

#[tauri::command]
pub fn player_set_shuffle(app: AppHandle, shuffle: bool) {
    app.state::<AppState>().player.send(Cmd::SetShuffle(shuffle));
    let st = app.state::<AppState>();
    let cfg = { st.config.lock().unwrap().clone() };
    let mut cfg = cfg;
    cfg.shuffle = shuffle;
    let _ = save_config(&st.paths.root, &cfg);
    *st.config.lock().unwrap() = cfg;
}

#[tauri::command]
pub fn player_set_repeat(app: AppHandle, mode: String) {
    let m = RepeatMode::parse(&mode);
    app.state::<AppState>().player.send(Cmd::SetRepeat(m));
    let st = app.state::<AppState>();
    let mut cfg = st.config.lock().unwrap().clone();
    cfg.repeat_mode = m.as_str().into();
    let _ = save_config(&st.paths.root, &cfg);
    *st.config.lock().unwrap() = cfg;
}

#[tauri::command]
pub fn player_remove_at(app: AppHandle, index: usize) {
    app.state::<AppState>().player.send(Cmd::RemoveAt(index));
}

#[tauri::command]
pub fn player_move(app: AppHandle, from: usize, to: usize) {
    app.state::<AppState>().player.send(Cmd::MoveItem { from, to });
}

#[tauri::command]
pub fn player_clear(app: AppHandle) {
    app.state::<AppState>().player.send(Cmd::Clear);
}

// ---------------- discovery ----------------

#[tauri::command]
pub fn genre_map(app: AppHandle) -> GenreMapDto {
    app.state::<AppState>().genres.dto()
}

#[tauri::command]
pub fn genre_neighbors(app: AppHandle, id: String) -> Vec<Neighbor> {
    app.state::<AppState>().genres.neighbors(&id)
}

#[tauri::command]
pub fn genre_tracks(app: AppHandle, id: String) -> Vec<Track> {
    let st = app.state::<AppState>();
    let lib = st.library.read().unwrap();
    st.genres.tracks_for_genre(&id, &lib)
}

#[tauri::command]
pub fn genre_artists(app: AppHandle, id: String) -> Vec<String> {
    app.state::<AppState>().genres.similar_artists(&id)
}

fn enrich_with_library(app: &AppHandle, tracks: Vec<Track>) -> Vec<Track> {
    let st = app.state::<AppState>();
    let lib = st.library.read().unwrap();
    let map: HashMap<String, &Track> = lib.iter().map(|t| (t.key.clone(), t)).collect();
    tracks
        .into_iter()
        .map(|t| map.get(&t.key).map(|x| (*x).clone()).unwrap_or(t))
        .collect()
}

#[tauri::command]
pub fn discover_recommendations(app: AppHandle) -> Vec<GenreRec> {
    let st = app.state::<AppState>();
    let (favs, hist) = {
        let store = st.store.lock().unwrap();
        (store.favorites(), store.history(80).into_iter().map(|h| h.track).collect::<Vec<_>>())
    };
    let hist = enrich_with_library(&app, hist);
    let favs = enrich_with_library(&app, favs);
    let lib = st.library.read().unwrap();
    st.genres.recommendations(&hist, &favs, &lib)
}

#[tauri::command]
pub fn discover_gems(app: AppHandle, genre_id: String) -> Vec<Track> {
    let st = app.state::<AppState>();
    let hist: Vec<Track> = st.store.lock().unwrap().history(200).into_iter().map(|h| h.track).collect();
    let hist = enrich_with_library(&app, hist);
    let lib = st.library.read().unwrap();
    st.genres.hidden_gems(&genre_id, &hist, &lib)
}

#[tauri::command]
pub fn library_artists(app: AppHandle, limit: Option<usize>) -> Vec<crate::artists::ArtistCard> {
    let st = app.state::<AppState>();
    let lib = st.library.read().unwrap();
    crate::artists::library_artists(&st.genres, &lib, limit.unwrap_or(10).clamp(1, 30))
}

#[tauri::command]
pub async fn artist_explore(app: AppHandle, artist: String) -> Result<crate::artists::ArtistExplore, String> {
    let st = app.state::<AppState>();
    crate::artists::explore(&st.http, &st.genres, &st.library, &artist).await
}

#[tauri::command]
pub async fn artist_suggestions(
    app: AppHandle,
    likes: Vec<String>,
    dislikes: Vec<String>,
) -> crate::artists::ArtistSuggestions {
    let st = app.state::<AppState>();
    crate::artists::suggestions(&st.http, &st.genres, &st.library, &likes, &dislikes).await
}

#[derive(Debug, Clone, serde::Deserialize)]
pub struct TrackQuery {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub artist: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenreRef {
    pub id: String,
    pub name: String,
    pub family: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenreIdentify {
    /// Per input track, best matches first (empty when nothing matched).
    pub matches: Vec<Vec<GenreRef>>,
    /// Genres detected across the whole list, most frequent first.
    pub genres: Vec<GenreRef>,
    /// Similar genres around the top detected genre.
    pub related: Vec<GenreRef>,
    /// Similar artists to search on YouTube.
    pub artists: Vec<String>,
}

/// Maps YouTube search results onto the bundled genre map: identifies each
/// title/channel and suggests related genres and artists.
#[tauri::command]
pub fn identify_youtube_genres(app: AppHandle, tracks: Vec<TrackQuery>) -> GenreIdentify {
    let st = app.state::<AppState>();
    let map = &st.genres;
    let to_ref = |id: &str| {
        map.get(id).map(|g| GenreRef { id: g.id.clone(), name: g.name.clone(), family: g.family.clone() })
    };
    let mut counts: HashMap<String, i32> = HashMap::new();
    let mut matches: Vec<Vec<GenreRef>> = Vec::with_capacity(tracks.len());
    let mut all_text = String::new();
    for t in &tracks {
        let text = format!("{} {}", t.title, t.artist);
        all_text.push_str(&text);
        all_text.push(' ');
        let refs: Vec<GenreRef> = map.identify_song(&t.title, &t.artist).iter().take(2).filter_map(|id| to_ref(id)).collect();
        for (i, r) in refs.iter().enumerate() {
            *counts.entry(r.id.clone()).or_default() += if i == 0 { 2 } else { 1 };
        }
        matches.push(refs);
    }
    let mut ranked: Vec<(String, i32)> = counts.into_iter().collect();
    ranked.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    let genres: Vec<GenreRef> = ranked.iter().take(3).filter_map(|(id, _)| to_ref(id)).collect();
    let mut related: Vec<GenreRef> = Vec::new();
    let mut artists: Vec<String> = Vec::new();
    if let Some((top, _)) = ranked.first() {
        let skip: Vec<&str> = genres.iter().map(|g| g.id.as_str()).collect();
        for n in map.similar_genres(top) {
            if !skip.contains(&n.id.as_str()) {
                if let Some(r) = to_ref(&n.id) {
                    related.push(r);
                }
            }
        }
        related.truncate(8);
        let norm_all = normalize_text(&all_text);
        for a in map.similar_artists(top) {
            let na = normalize_text(&a);
            if !na.is_empty() && norm_all.contains(&format!(" {} ", na)) {
                continue; // already part of the search
            }
            if !artists.iter().any(|x| normalize_text(x) == na) {
                artists.push(a);
            }
        }
        artists.truncate(8);
    }
    GenreIdentify { matches, genres, related, artists }
}

// ---------------- track insights (genre origin + suggestions) ----------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenreSource {
    pub id: String,
    pub name: String,
    pub family: String,
    /// `tag` (file genre tag), `artist` (known artist in the map) or `inferred`.
    pub source: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumSuggestion {
    pub name: String,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackInsights {
    pub genres: Vec<GenreSource>,
    pub related: Vec<Neighbor>,
    pub similar_artists: Vec<String>,
    pub artist_albums: Vec<AlbumSuggestion>,
    pub same_artist: Vec<Track>,
    pub similar_tracks: Vec<Track>,
}

/// Explain where a track's genres come from and suggest nearby music:
/// other albums/tracks by the same artist plus genres, artists and library
/// tracks close to its detected genres.
#[tauri::command]
pub fn track_insights(app: AppHandle, track: Track) -> TrackInsights {
    let st = app.state::<AppState>();
    let map = &st.genres;
    let lib = st.library.read().unwrap();

    let mut genres: Vec<GenreSource> = Vec::new();
    let push_src = |genres: &mut Vec<GenreSource>, id: &str, source: &str| {
        if genres.iter().any(|g| g.id == id) {
            return;
        }
        if let Some(g) = map.get(id) {
            genres.push(GenreSource { id: g.id.clone(), name: g.name.clone(), family: g.family.clone(), source: source.to_string() });
        }
    };
    for id in map.genres_from_tag(&track.genre) {
        push_src(&mut genres, &id, "tag");
    }
    for id in map.genres_for_artist(&track.artist) {
        push_src(&mut genres, &id, "artist");
    }
    if genres.is_empty() {
        for id in map.identify_song(&track.title, &track.artist) {
            push_src(&mut genres, &id, "inferred");
        }
    }

    let primary: Vec<String> = genres.iter().map(|g| g.id.clone()).collect();
    let mut related: Vec<Neighbor> = Vec::new();
    for id in &primary {
        for n in map.similar_genres(id) {
            if !primary.contains(&n.id) && !related.iter().any(|r| r.id == n.id) && related.len() < 12 {
                related.push(n);
            }
        }
    }

    let norm_cur = normalize_text(&track.artist);
    let mut similar_artists: Vec<String> = Vec::new();
    for id in &primary {
        for a in map.similar_artists(id) {
            let na = normalize_text(&a);
            if na.is_empty() || na == norm_cur {
                continue;
            }
            if !similar_artists.iter().any(|x| normalize_text(x) == na) {
                similar_artists.push(a);
            }
            if similar_artists.len() >= 10 {
                break;
            }
        }
        if similar_artists.len() >= 10 {
            break;
        }
    }
    similar_artists.truncate(10);

    let norm_artist = normalize_text(&track.artist);
    let mut related_ids: Vec<String> = primary.clone();
    related_ids.extend(related.iter().map(|n| n.id.clone()));
    let similar_artist_norm: Vec<String> = similar_artists.iter().map(|a| normalize_text(a)).collect();
    let mut artist_albums: Vec<AlbumSuggestion> = Vec::new();
    let mut same_artist: Vec<Track> = Vec::new();
    let mut similar_tracks: Vec<Track> = Vec::new();
    for t in lib.iter() {
        let same = !norm_artist.is_empty() && normalize_text(&t.artist) == norm_artist;
        if same {
            let alb = t.album.trim();
            if !alb.is_empty() {
                if let Some(a) = artist_albums.iter_mut().find(|a| normalize_text(&a.name) == normalize_text(alb)) {
                    a.count += 1;
                } else {
                    artist_albums.push(AlbumSuggestion { name: alb.to_string(), count: 1 });
                }
            }
            if t.key != track.key && same_artist.len() < 12 {
                same_artist.push(t.clone());
            }
        } else if t.key != track.key && similar_tracks.len() < 12 {
            let t_artist = normalize_text(&t.artist);
            let by_artist = !t_artist.is_empty() && similar_artist_norm.iter().any(|a| *a == t_artist);
            let by_genre = !related_ids.is_empty() && map.genres_for_track(t).iter().any(|g| related_ids.contains(g));
            if by_artist || by_genre {
                similar_tracks.push(t.clone());
            }
        }
    }
    artist_albums.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.name.cmp(&b.name)));
    artist_albums.truncate(12);

    TrackInsights { genres, related, similar_artists, artist_albums, same_artist, similar_tracks }
}

// ---------------- lyrics ----------------

fn http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .user_agent("MusicMapPlayer/0.1 (https://musicmap.info)")
        .build()
        .unwrap_or_default()
}

#[tauri::command]
pub async fn get_lyrics(app: AppHandle, track: Track) -> Result<Lyrics, String> {
    {
        let st = app.state::<AppState>();
        let cached = st.store.lock().unwrap().get_lyrics(&track.key);
        if let Some(cached) = cached {
            return Ok(cached);
        }
    }
    let mut result: Option<Lyrics> = None;
    if !track.is_youtube() && !track.path.is_empty() {
        let path = PathBuf::from(&track.path);
        let embedded = tauri::async_runtime::spawn_blocking(move || crate::library::embedded_lyrics(&path))
            .await
            .ok()
            .flatten();
        if let Some(text) = embedded {
            let l = lyrics_from_lrc(&text, "embedded");
            if !l.plain.is_empty() {
                result = Some(l);
            }
        }
    }
    let client = http_client();
    if result.is_none() && !track.title.is_empty() {
        let mut req = client.get("https://lrclib.net/api/search").query(&[("track_name", track.title.as_str())]);
        if !track.artist.is_empty() {
            req = req.query(&[("artist_name", track.artist.as_str())]);
        }
        if !track.album.is_empty() {
            req = req.query(&[("album_name", track.album.as_str())]);
        }
        if let Ok(resp) = req.send().await {
            if resp.status().is_success() {
                if let Ok(items) = resp.json::<Vec<serde_json::Value>>().await {
                    let best = items
                        .iter()
                        .find(|it| it.get("syncedLyrics").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false))
                        .or_else(|| items.first());
                    if let Some(item) = best {
                        let synced = item.get("syncedLyrics").and_then(|v| v.as_str()).filter(|s| !s.is_empty());
                        let plain = item.get("plainLyrics").and_then(|v| v.as_str()).filter(|s| !s.is_empty());
                        if let Some(text) = synced.or(plain) {
                            result = Some(lyrics_from_lrc(text, "lrclib"));
                        }
                    }
                }
            }
        }
    }
    if result.is_none() && !track.artist.is_empty() && !track.title.is_empty() {
        use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
        let artist = utf8_percent_encode(&track.artist, NON_ALPHANUMERIC).to_string();
        let title = utf8_percent_encode(&track.title, NON_ALPHANUMERIC).to_string();
        let url = format!("https://api.lyrics.ovh/v1/{}/{}", artist, title);
        if let Ok(resp) = client.get(&url).send().await {
            if resp.status().is_success() {
                if let Ok(json) = resp.json::<serde_json::Value>().await {
                    if let Some(text) = json.get("lyrics").and_then(|v| v.as_str()).map(|s| s.trim()).filter(|s| !s.is_empty()) {
                        result = Some(lyrics_from_lrc(text, "lyrics.ovh"));
                    }
                }
            }
        }
    }
    match result {
        Some(l) => {
            let st = app.state::<AppState>();
            let _ = st.store.lock().unwrap().put_lyrics(&track.key, &l);
            Ok(l)
        }
        None => Ok(Lyrics { plain: String::new(), source: "none".into(), ..Default::default() }),
    }
}

// ---------------- last.fm ----------------

fn md5_hex(input: &str) -> String {
    use md5::{Digest, Md5};
    let mut h = Md5::new();
    h.update(input.as_bytes());
    h.finalize().iter().map(|b| format!("{:02x}", b)).collect()
}

fn sign_params(params: &[(String, String)], secret: &str) -> String {
    let mut sorted: Vec<&(String, String)> = params.iter().collect();
    sorted.sort_by(|a, b| a.0.cmp(&b.0));
    let mut base = String::new();
    for (k, v) in sorted {
        base.push_str(k);
        base.push_str(v);
    }
    base.push_str(secret);
    md5_hex(&base)
}

fn lastfm_creds(app: &AppHandle) -> Option<(String, String, String)> {
    let cfg = app.state::<AppState>().config.lock().unwrap().clone();
    if cfg.features_lastfm && !cfg.lastfm_api_key.is_empty() && !cfg.lastfm_api_secret.is_empty() && !cfg.lastfm_session_key.is_empty() {
        Some((cfg.lastfm_api_key, cfg.lastfm_api_secret, cfg.lastfm_session_key))
    } else {
        None
    }
}

async fn lastfm_post(client: &reqwest::Client, mut params: Vec<(String, String)>, secret: &str) -> bool {
    let api_sig = sign_params(&params, secret);
    params.push(("api_sig".into(), api_sig));
    params.push(("format".into(), "json".into()));
    match client.post("https://ws.audioscrobbler.com/2.0/").form(&params).send().await {
        Ok(resp) => resp.status().is_success(),
        Err(_) => false,
    }
}

#[tauri::command]
pub async fn lastfm_now_playing(app: AppHandle, track: Track) -> bool {
    let Some((key, secret, session)) = lastfm_creds(&app) else { return false };
    if track.artist.is_empty() || track.title.is_empty() {
        return false;
    }
    let mut params = vec![
        ("method".into(), "track.updateNowPlaying".into()),
        ("api_key".into(), key),
        ("sk".into(), session),
        ("artist".into(), track.artist),
        ("track".into(), track.title),
    ];
    if !track.album.is_empty() {
        params.push(("album".into(), track.album));
    }
    lastfm_post(&http_client(), params, &secret).await
}

#[tauri::command]
pub fn lastfm_scrobble(app: AppHandle, track: Track, played_at: i64) -> Result<(), String> {
    if track.artist.is_empty() || track.title.is_empty() {
        return Ok(());
    }
    app.state::<AppState>()
        .store
        .lock()
        .unwrap()
        .enqueue_scrobble(&track.artist, &track.title, &track.album, track.duration, played_at)
}

#[tauri::command]
pub async fn lastfm_flush(app: AppHandle) -> usize {
    let Some((key, secret, session)) = lastfm_creds(&app) else { return 0 };
    let pending = app.state::<AppState>().store.lock().unwrap().pending_scrobbles(20);
    let client = http_client();
    let mut sent = 0;
    for (id, artist, title, album, _duration, played_at, _attempts) in pending {
        let mut params = vec![
            ("method".into(), "track.scrobble".into()),
            ("api_key".into(), key.clone()),
            ("sk".into(), session.clone()),
            ("artist".into(), artist),
            ("track".into(), title),
            ("timestamp".into(), played_at.to_string()),
        ];
        if !album.is_empty() {
            params.push(("album".into(), album));
        }
        let ok = lastfm_post(&client, params, &secret).await;
        let st = app.state::<AppState>();
        let store = st.store.lock().unwrap();
        if ok {
            let _ = store.delete_scrobble(id);
            sent += 1;
        } else {
            let _ = store.bump_scrobble_attempt(id);
        }
    }
    sent
}

// ---------------- YouTube / downloads ----------------

#[tauri::command]
pub fn youtube_status(app: AppHandle) -> ToolsStatus {
    app.state::<AppState>().tools_status()
}

#[tauri::command]
pub async fn install_ytdlp(app: AppHandle) -> Result<ToolsStatus, String> {
    let bin_dir = app.state::<AppState>().paths.bin_dir();
    let app2 = app.clone();
    let path = tauri::async_runtime::spawn_blocking(move || crate::youtube::install_ytdlp(&bin_dir))
        .await
        .map_err(|e| e.to_string())??;
    {
        let st = app2.state::<AppState>();
        *st.ytdlp.lock().unwrap() = Some(path.clone());
        st.player.send(Cmd::SetYtdlp(Some(path)));
    }
    Ok(app.state::<AppState>().tools_status())
}

#[tauri::command]
pub async fn youtube_search(app: AppHandle, query: String, offset: Option<usize>, limit: Option<usize>) -> Result<SearchPage, String> {
    let ytdlp = app
        .state::<AppState>()
        .ytdlp
        .lock()
        .unwrap()
        .clone()
        .ok_or("yt-dlp no está instalado. Puedes instalarlo en Ajustes.")?;
    let offset = offset.unwrap_or(0);
    let limit = limit.unwrap_or(20).clamp(1, 40);
    tauri::async_runtime::spawn_blocking(move || crate::youtube::search(&ytdlp, &query, offset, limit))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn start_download(
    app: AppHandle,
    video_id: String,
    title: String,
    format: Option<String>,
    dest_dir: Option<String>,
) -> Result<DownloadJob, String> {
    let st = app.state::<AppState>();
    let ytdlp = st.ytdlp.lock().unwrap().clone().ok_or("yt-dlp no está instalado. Puedes instalarlo en Ajustes.")?;
    let cfg = st.config.lock().unwrap().clone();
    let format = format.unwrap_or(cfg.download_format).to_lowercase();
    let dest = dest_dir
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| if cfg.download_dir.trim().is_empty() { st.paths.audio_cache_dir() } else { PathBuf::from(&cfg.download_dir) });
    let id = uuid::Uuid::new_v4().to_string();
    let slot: Arc<Mutex<Option<std::process::Child>>> = Arc::new(Mutex::new(None));
    st.downloads.lock().unwrap().insert(id.clone(), slot.clone());
    let job = DownloadJob {
        id: id.clone(),
        video_id: video_id.clone(),
        title: title.clone(),
        format: format.clone(),
        status: "downloading".into(),
        percent: 0.0,
        path: String::new(),
        error: String::new(),
    };
    let job_clone = job.clone();
    let app2 = app.clone();
    let id2 = id.clone();
    std::thread::spawn(move || {
        let req = DownloadRequest { id: id2.clone(), video_id, format, dest_dir: dest };
        let mut last_emit: Option<Instant> = None;
        let result = crate::youtube::download_audio(&ytdlp, &req, slot, |pct| {
            if last_emit.map(|t| t.elapsed().as_millis() >= 120).unwrap_or(true) {
                last_emit = Some(Instant::now());
                let _ = app2.emit("download://progress", serde_json::json!({"id": id2, "percent": pct}));
            }
        });
        let _ = app2.state::<AppState>().downloads.lock().unwrap().remove(&job_clone.id);
        let mut done = job_clone;
        match result {
            Ok(outcome) => {
                done.status = "done".into();
                done.percent = 100.0;
                done.path = outcome.path.to_string_lossy().to_string();
            }
            Err(e) => {
                done.status = "error".into();
                done.error = e;
            }
        }
        let _ = app2.emit("download://done", &done);
    });
    Ok(job)
}

#[tauri::command]
pub fn cancel_download(app: AppHandle, id: String) -> bool {
    let st = app.state::<AppState>();
    let slot = st.downloads.lock().unwrap().get(&id).cloned();
    if let Some(slot) = slot {
        if let Ok(mut guard) = slot.lock() {
            if let Some(child) = guard.as_mut() {
                let _ = child.kill();
                return true;
            }
        }
    }
    false
}

fn simple_key(text: &str) -> String {
    use sha1::Digest;
    let mut h = sha1::Sha1::new();
    h.update(text.as_bytes());
    h.finalize().iter().take(8).map(|b| format!("{:02x}", b)).collect()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VersionInfo {
    pub version: String,
    pub core_version: String,
    pub library_count: usize,
    pub genres: usize,
}

#[tauri::command]
pub fn app_info(app: AppHandle) -> VersionInfo {
    let st = app.state::<AppState>();
    let library_count = st.library.read().unwrap().len();
    let genres = st.genres.len();
    VersionInfo {
        version: env!("CARGO_PKG_VERSION").into(),
        core_version: "0.1.0".into(),
        library_count,
        genres,
    }
}

// ---------------- mini player window ----------------

#[tauri::command]
pub async fn open_mini(app: AppHandle) -> Result<(), String> {
    // Must stay async: building a webview window from a sync command blocks the
    // main thread on Windows and deadlocks every IPC call.
    if let Some(win) = app.get_webview_window("mini") {
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(());
    }
    let win = tauri::WebviewWindowBuilder::new(
        &app,
        "mini",
        tauri::WebviewUrl::App("index.html?mini=1".into()),
    )
    .title("MusicMap Player")
    .inner_size(380.0, 148.0)
    .min_inner_size(340.0, 138.0)
    .resizable(false)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .build()
    .map_err(|e| e.to_string())?;
    // Mirrors the main window: closing the mini player only hides it.
    let _ = win.show();
    Ok(())
}

#[tauri::command]
pub fn close_mini(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("mini") {
        win.destroy().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn show_main_window(app: AppHandle) {
    crate::show_main(&app);
}

#[tauri::command]
pub fn set_last_view(app: AppHandle, view: String) {
    let st = app.state::<AppState>();
    let mut cfg = st.config.lock().unwrap();
    if cfg.last_view != view && matches!(view.as_str(), "discover" | "library" | "search" | "favorites" | "history" | "playlists" | "downloads" | "settings") {
        cfg.last_view = view;
        let _ = save_config(&st.paths.root, &cfg);
    }
}
