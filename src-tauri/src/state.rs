use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Child;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, RwLock};

use mpp_core::config::AppConfig;
use mpp_core::genres::GenreMap;
use mpp_core::model::Track;
use mpp_core::paths::AppPaths;
use mpp_core::store::Store;
use mpp_core::trackkey::normalize_text;
use serde::Serialize;

use crate::audio::PlayerHandle;

pub struct AppState {
    pub paths: AppPaths,
    pub config: Mutex<AppConfig>,
    pub store: Mutex<Store>,
    pub library: RwLock<Vec<Track>>,
    /// Normalized title/artist/album per library track, kept in sync with `library`.
    pub search_index: RwLock<Vec<SearchText>>,
    pub genres: GenreMap,
    pub player: PlayerHandle,
    pub ytdlp: Mutex<Option<PathBuf>>,
    pub downloads: Mutex<HashMap<String, Arc<Mutex<Option<Child>>>>>,
    pub scanning: AtomicBool,
    pub http: reqwest::Client,
}

#[derive(Debug, Clone, Default)]
pub struct SearchText {
    pub title: String,
    pub artist: String,
    pub album: String,
}

pub fn build_search_index(tracks: &[Track]) -> Vec<SearchText> {
    tracks
        .iter()
        .map(|t| SearchText {
            title: normalize_text(&t.title),
            artist: normalize_text(&t.artist),
            album: normalize_text(&t.album),
        })
        .collect()
}

impl AppState {
    pub fn tools_status(&self) -> ToolsStatus {
        let ytdlp = self.ytdlp.lock().ok().and_then(|g| g.clone());
        ToolsStatus {
            ytdlp: ytdlp.map(|p| p.to_string_lossy().to_string()),
            ffmpeg: crate::youtube::ffmpeg_path().is_some(),
        }
    }

    /// Replace the in-memory library and its normalized search index atomically
    /// with respect to `search_local` (same lock order: library, then index).
    pub fn set_library(&self, tracks: Vec<Track>) {
        let mut lib = self.library.write().unwrap();
        let index = build_search_index(&tracks);
        let mut idx = self.search_index.write().unwrap();
        *idx = index;
        *lib = tracks;
    }
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ToolsStatus {
    pub ytdlp: Option<String>,
    pub ffmpeg: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap {
    pub version: String,
    pub config: AppConfig,
    pub genres: mpp_core::genres::GenreMapDto,
    pub favorites: Vec<Track>,
    pub history: Vec<mpp_core::model::HistoryEntry>,
    pub played: Vec<String>,
    pub playlists: Vec<mpp_core::model::PlaylistMeta>,
    pub player: crate::audio::PlayerSnapshot,
    pub library_count: usize,
    pub library_order: Vec<String>,
    pub tools: ToolsStatus,
    pub data_root: String,
    pub attribution: String,
}
