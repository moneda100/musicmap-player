//! Data directories. Portable when `portable.txt` sits next to the executable,
//! otherwise the OS app-data folder. `MUSICPLAYERPRO_HOME` overrides both (tests).

use std::path::{Path, PathBuf};

pub const APP_NAME: &str = "MusicPlayerPro";

#[derive(Debug, Clone)]
pub struct AppPaths {
    pub root: PathBuf,
}

impl AppPaths {
    pub fn at(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    pub fn resolve() -> Self {
        if let Ok(home) = std::env::var("MUSICPLAYERPRO_HOME") {
            if !home.trim().is_empty() {
                let p = Self::at(home);
                p.ensure();
                return p;
            }
        }
        if let Some(dir) = portable_base() {
            let p = Self::at(dir);
            p.ensure();
            return p;
        }
        let base = if cfg!(windows) {
            std::env::var("LOCALAPPDATA")
                .map(PathBuf::from)
                .unwrap_or_else(|_| home_dir().join("AppData/Local"))
        } else if cfg!(target_os = "macos") {
            home_dir().join("Library/Application Support")
        } else {
            std::env::var("XDG_DATA_HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|_| home_dir().join(".local/share"))
        };
        let p = Self::at(base.join(APP_NAME));
        p.ensure();
        p
    }

    pub fn ensure(&self) {
        for d in [self.root.clone(), self.logs_dir(), self.cache_dir(), self.covers_dir(), self.audio_cache_dir(), self.playlists_dir()] {
            let _ = std::fs::create_dir_all(d);
        }
    }

    pub fn logs_dir(&self) -> PathBuf { self.root.join("logs") }
    pub fn cache_dir(&self) -> PathBuf { self.root.join("cache") }
    pub fn covers_dir(&self) -> PathBuf { self.root.join("cache").join("covers") }
    pub fn audio_cache_dir(&self) -> PathBuf { self.root.join("cache").join("audio") }
    pub fn playlists_dir(&self) -> PathBuf { self.root.join("playlists") }
    pub fn state_db(&self) -> PathBuf { self.root.join("state.db") }
    pub fn settings_file(&self) -> PathBuf { self.root.join("settings.json") }
    pub fn bin_dir(&self) -> PathBuf { self.root.join("bin") }
}

fn portable_base() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?;
    if dir.join("portable.txt").exists() {
        return Some(dir.join("data"));
    }
    // A pre-existing writable `data` folder beside the exe also selects portable mode.
    let data = dir.join("data");
    if data.is_dir() && is_writable(&data) {
        return Some(data);
    }
    None
}

fn is_writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".write_test_{}", std::process::id()));
    match std::fs::write(&probe, b"ok") {
        Ok(_) => {
            let _ = std::fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

fn home_dir() -> PathBuf {
    std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_all_directories() {
        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths::at(dir.path().join("app"));
        paths.ensure();
        assert!(paths.covers_dir().is_dir());
        assert!(paths.audio_cache_dir().is_dir());
        assert!(paths.playlists_dir().is_dir());
        assert!(paths.logs_dir().is_dir());
    }
}
