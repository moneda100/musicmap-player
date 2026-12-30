//! User settings persisted as `settings.json`, with one-time import of the old INI.

use std::collections::HashMap;
use std::path::Path;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AppConfig {
    pub theme: String,
    pub accent: String,
    pub volume: u8,
    pub shuffle: bool,
    pub repeat_mode: String,
    pub library_dirs: Vec<String>,
    pub download_dir: String,
    pub download_format: String,
    pub max_cache_mb: u64,
    pub ytdlp_path: String,
    pub lastfm_api_key: String,
    pub lastfm_api_secret: String,
    pub lastfm_username: String,
    pub lastfm_session_key: String,
    pub features_lastfm: bool,
    pub features_tray: bool,
    pub performance_mode: bool,
    pub close_to_tray: bool,
    pub last_view: String,
    pub window_width: f64,
    pub window_height: f64,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            theme: "auto".into(),
            accent: "#7c5cff".into(),
            volume: 70,
            shuffle: false,
            repeat_mode: "none".into(),
            library_dirs: Vec::new(),
            download_dir: String::new(),
            download_format: "mp3".into(),
            max_cache_mb: 512,
            ytdlp_path: String::new(),
            lastfm_api_key: String::new(),
            lastfm_api_secret: String::new(),
            lastfm_username: String::new(),
            lastfm_session_key: String::new(),
            features_lastfm: false,
            features_tray: true,
            performance_mode: false,
            close_to_tray: true,
            last_view: "discover".into(),
            window_width: 1280.0,
            window_height: 820.0,
        }
    }
}

pub fn load_config(root: &Path) -> AppConfig {
    let file = root.join("settings.json");
    if let Ok(text) = std::fs::read_to_string(&file) {
        if let Ok(cfg) = serde_json::from_str::<AppConfig>(&text) {
            return cfg;
        }
    }
    let mut cfg = AppConfig::default();
    // One-time import of the legacy QSettings INI (key = value, [section] headers).
    for candidate in [
        root.join("MusicPlayerPro.ini"),
        root.join(APP_INI_SUBDIR).join("MusicPlayerPro.ini"),
        root.join("MusicPlayerPro").join("MusicPlayerPro.ini"),
    ] {
        if let Ok(text) = std::fs::read_to_string(&candidate) {
            apply_ini(&mut cfg, &text);
            break;
        }
    }
    if cfg.download_dir.is_empty() {
        cfg.download_dir = root.join("cache").join("audio").to_string_lossy().to_string();
    }
    cfg
}

const APP_INI_SUBDIR: &str = "MusicPlayerPro";

pub fn save_config(root: &Path, cfg: &AppConfig) -> Result<(), String> {
    std::fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let text = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    let tmp = root.join("settings.json.tmp");
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, root.join("settings.json")).map_err(|e| e.to_string())
}

pub fn parse_ini(text: &str) -> HashMap<(String, String), String> {
    let mut out = HashMap::new();
    let mut section = String::new();
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with(';') || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            section = line[1..line.len() - 1].trim().to_lowercase();
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            out.insert((section.clone(), k.trim().to_lowercase()), v.trim().to_string());
        }
    }
    out
}

fn apply_ini(cfg: &mut AppConfig, text: &str) {
    let ini = parse_ini(text);
    let get = |s: &str, k: &str| ini.get(&(s.to_string(), k.to_string())).cloned().unwrap_or_default();
    let b = |s: &str, k: &str, d: bool| match get(s, k).to_lowercase().as_str() {
        "true" | "1" | "yes" | "on" => true,
        "false" | "0" | "no" | "off" => false,
        _ => d,
    };
    let theme = get("appearance", "theme");
    if !theme.is_empty() {
        cfg.theme = theme;
    }
    if let Ok(v) = get("playback", "volume").parse::<u8>() {
        cfg.volume = v.min(100);
    }
    cfg.shuffle = b("playback", "shuffle", cfg.shuffle);
    let repeat = get("playback", "repeat_mode");
    if !repeat.is_empty() {
        cfg.repeat_mode = repeat;
    }
    let dir = get("paths", "download_dir");
    if !dir.is_empty() {
        cfg.download_dir = dir;
    }
    let libs = get("paths", "library_dirs");
    if !libs.is_empty() && !libs.contains("@Invalid") {
        // QSettings may store a list as "dir1, dir2" or as multiple entries with indexes.
        let mut dirs: Vec<String> = libs
            .split(',')
            .map(|s| s.trim().trim_matches('"').to_string())
            .filter(|s| !s.is_empty())
            .collect();
        for ((s, k), v) in &ini {
            if s == "paths" && k.starts_with("library_dirs") && k != "library_dirs" && !v.is_empty() {
                dirs.push(v.clone());
            }
        }
        dirs.sort();
        dirs.dedup();
        cfg.library_dirs = dirs;
    }
    let fmt = get("downloads", "format");
    if !fmt.is_empty() {
        cfg.download_format = fmt;
    }
    if let Ok(v) = get("cache", "max_mb").parse::<u64>() {
        cfg.max_cache_mb = v;
    }
    cfg.lastfm_api_key = non_empty(get("lastfm", "api_key"), cfg.lastfm_api_key.clone());
    cfg.lastfm_username = non_empty(get("lastfm", "username"), cfg.lastfm_username.clone());
    cfg.lastfm_session_key = non_empty(get("lastfm", "session_key"), cfg.lastfm_session_key.clone());
    cfg.features_lastfm = b("features", "lastfm", cfg.features_lastfm);
    cfg.features_tray = b("features", "tray", cfg.features_tray);
    let view = get("window", "last_view");
    if !view.is_empty() {
        cfg.last_view = view;
    }
}

fn non_empty(v: String, fallback: String) -> String {
    if v.is_empty() { fallback } else { v }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn imports_legacy_ini() {
        let dir = tempfile::tempdir().unwrap();
        let ini = "[appearance]\ntheme=dark\n[playback]\nvolume=55\nshuffle=true\nrepeat_mode=all\n[paths]\nlibrary_dirs=\"C:/Music, D:/Jazz\"\ndownload_dir=C:/Downloads\n[downloads]\nformat=flac\n[features]\nlastfm=true\ntray=false\n";
        std::fs::write(dir.path().join("MusicPlayerPro.ini"), ini).unwrap();
        let cfg = load_config(dir.path());
        assert_eq!(cfg.theme, "dark");
        assert_eq!(cfg.volume, 55);
        assert!(cfg.shuffle);
        assert_eq!(cfg.repeat_mode, "all");
        assert_eq!(cfg.library_dirs, vec!["C:/Music", "D:/Jazz"]);
        assert_eq!(cfg.download_format, "flac");
        assert!(cfg.features_lastfm);
        assert!(!cfg.features_tray);
    }

    #[test]
    fn save_and_reload_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let mut cfg = AppConfig::default();
        cfg.theme = "nord".into();
        cfg.volume = 33;
        save_config(dir.path(), &cfg).unwrap();
        let loaded = load_config(dir.path());
        assert_eq!(loaded.theme, "nord");
        assert_eq!(loaded.volume, 33);
    }
}
