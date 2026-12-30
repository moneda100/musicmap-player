//! Shared data types (serialized to the UI and persisted in SQLite/JSON).

use serde::{Deserialize, Serialize};

use crate::trackkey;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Track {
    /// YouTube video id or local file path.
    pub id: String,
    /// Stable identity: `yt:<id>` or `local:<sha1>`.
    pub key: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub genre: String,
    pub path: String,
    pub duration: f64,
    /// `local` or `youtube`.
    pub source: String,
    pub cover_url: Option<String>,
}

impl Default for Track {
    fn default() -> Self {
        Self {
            id: String::new(),
            key: String::new(),
            title: String::new(),
            artist: String::new(),
            album: String::new(),
            genre: String::new(),
            path: String::new(),
            duration: 0.0,
            source: "local".into(),
            cover_url: None,
        }
    }
}

impl Track {
    pub fn local(path: String, title: String, artist: String, album: String, genre: String, duration: f64) -> Self {
        let key = trackkey::local_track_key(&title, &artist, duration);
        Self {
            id: path.clone(),
            key,
            title,
            artist,
            album,
            genre,
            path,
            duration,
            source: "local".into(),
            cover_url: None,
        }
    }

    pub fn youtube(video_id: &str, title: &str, artist: &str, duration: f64) -> Self {
        let id = video_id.trim_start_matches("yt:").to_string();
        let key = trackkey::youtube_track_key(&id).unwrap_or_default();
        Self {
            id: id.clone(),
            key,
            title: title.to_string(),
            artist: artist.to_string(),
            album: String::new(),
            genre: String::new(),
            path: String::new(),
            duration,
            source: "youtube".into(),
            cover_url: Some(format!("https://i.ytimg.com/vi/{}/mqdefault.jpg", id)),
        }
    }

    pub fn is_youtube(&self) -> bool {
        self.source == "youtube"
    }

    /// Recompute `key` if it is missing or stale.
    pub fn ensure_key(mut self) -> Self {
        if self.key.is_empty() {
            self.key = trackkey::track_key_for(&self.source, &self.id, &self.title, &self.artist, self.duration);
        }
        self
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    /// Row id in the `history` table (the track keeps its own `id` when flattened).
    pub history_id: i64,
    pub played_at: f64,
    #[serde(flatten)]
    pub track: Track,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaylistMeta {
    pub id: String,
    pub name: String,
    pub created_at: f64,
    pub updated_at: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LyricLine {
    pub timestamp_ms: i64,
    pub text: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Lyrics {
    pub lines: Vec<LyricLine>,
    pub plain: String,
    pub synced: bool,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadJob {
    pub id: String,
    pub video_id: String,
    pub title: String,
    pub format: String,
    pub status: String,
    pub percent: f64,
    pub path: String,
    pub error: String,
}
