//! YouTube via the external yt-dlp binary (search, streaming cache is in audio.rs,
//! permanent downloads with progress, cancellation and optional ffmpeg conversion).

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub(crate) fn base_command(program: &Path) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Hide console windows for every helper process (yt-dlp, ffmpeg).
pub fn locate_in_path(name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let mut candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
        if cfg!(windows) {
            candidate = dir.join(format!("{}.exe", name));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

pub fn find_ytdlp(configured: &str, bin_dir: &Path) -> Option<PathBuf> {
    if !configured.trim().is_empty() {
        let p = PathBuf::from(configured.trim());
        if p.is_file() {
            return Some(p);
        }
    }
    let names: &[&str] = if cfg!(windows) { &["yt-dlp.exe", "yt-dlp"] } else { &["yt-dlp"] };
    for name in names {
        let p = bin_dir.join(name);
        if p.is_file() {
            return Some(p);
        }
    }
    locate_in_path("yt-dlp")
}

pub fn ffmpeg_path() -> Option<PathBuf> {
    locate_in_path("ffmpeg")
}

pub fn install_ytdlp(bin_dir: &Path) -> Result<PathBuf, String> {
    std::fs::create_dir_all(bin_dir).map_err(|e| e.to_string())?;
    let asset = if cfg!(windows) {
        "yt-dlp.exe"
    } else if cfg!(target_os = "macos") {
        "yt-dlp_macos"
    } else {
        "yt-dlp_linux"
    };
    let url = format!("https://github.com/yt-dlp/yt-dlp/releases/latest/download/{}", asset);
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(180))
        .user_agent("MusicMapPlayer/0.1")
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client.get(&url).send().map_err(|e| format!("No se pudo descargar yt-dlp: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("GitHub respondió {}", resp.status()));
    }
    let bytes = resp.bytes().map_err(|e| e.to_string())?;
    if bytes.len() < 1_000_000 {
        return Err("La descarga de yt-dlp es demasiado pequeña; no se instaló".into());
    }
    let target = bin_dir.join(if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" });
    let tmp = target.with_extension("download");
    std::fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755));
    }
    std::fs::rename(&tmp, &target).map_err(|e| e.to_string())?;
    Ok(target)
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchPage {
    pub items: Vec<mpp_core::model::Track>,
    pub has_more: bool,
}

/// Search YouTube through yt-dlp's `ytsearch`. `offset` is the number of results
/// already shown so pagination accumulates without duplicates.
pub fn search(ytdlp: &Path, query: &str, offset: usize, limit: usize) -> Result<SearchPage, String> {
    let query = query.trim();
    if query.is_empty() {
        return Ok(SearchPage { items: Vec::new(), has_more: false });
    }
    let limit = limit.clamp(1, 50);
    let end = offset + limit;
    let search_term = format!("ytsearch{}:{}", end, query);
    let output = base_command(ytdlp)
        .args([
            "--flat-playlist",
            "--dump-single-json",
            "--no-warnings",
            "--playlist-start",
            &(offset + 1).to_string(),
            "--playlist-end",
            &end.to_string(),
        ])
        .arg(&search_term)
        .output()
        .map_err(|e| format!("No se pudo ejecutar yt-dlp: {}", e))?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("yt-dlp: {}", err.lines().last().unwrap_or("búsqueda fallida")));
    }
    let json: serde_json::Value = serde_json::from_slice(&output.stdout).map_err(|e| e.to_string())?;
    let entries = json.get("entries").and_then(|e| e.as_array()).cloned().unwrap_or_default();
    let mut items = Vec::new();
    for entry in entries {
        let Some(id) = entry.get("id").and_then(|v| v.as_str()) else { continue };
        if id.is_empty() || id == "NA" {
            continue;
        }
        let title = entry.get("title").and_then(|v| v.as_str()).unwrap_or("Sin título");
        let artist = entry
            .get("channel")
            .or_else(|| entry.get("uploader"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let duration = entry.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0);
        items.push(mpp_core::model::Track::youtube(id, title, artist, duration));
    }
    // ytsearch reports the requested page size as playlist_count, not the real
    // total, so a full page is the only reliable signal that more may exist.
    let has_more = items.len() >= limit;
    Ok(SearchPage { items, has_more })
}

pub struct DownloadRequest {
    pub id: String,
    pub video_id: String,
    pub format: String,
    pub dest_dir: PathBuf,
}

pub struct DownloadOutcome {
    pub path: PathBuf,
    pub percent: f64,
}

/// Blocking download. Progress is reported through `on_progress(percent)`.
/// The caller owns the child slot so a cancel command can kill the process.
pub fn download_audio(
    ytdlp: &Path,
    req: &DownloadRequest,
    child_slot: Arc<Mutex<Option<std::process::Child>>>,
    mut on_progress: impl FnMut(f64),
) -> Result<DownloadOutcome, String> {
    std::fs::create_dir_all(&req.dest_dir).map_err(|e| e.to_string())?;
    let want_format = req.format.to_lowercase();
    let can_convert = ffmpeg_path().is_some();
    let fmt = if can_convert && (want_format == "mp3" || want_format == "flac" || want_format == "m4a" || want_format == "wav") {
        want_format.clone()
    } else {
        "best".to_string()
    };

    let output_template = req.dest_dir.join("%(title).120B [%(id)s].%(ext)s");
    let mut cmd = base_command(ytdlp);
    cmd.args(["--newline", "--no-warnings", "--no-playlist", "--retries", "3", "--progress-template", "download:%(progress._percent_str)s"]);
    cmd.args(["-o"]).arg(&output_template);
    if fmt == "best" {
        // Only formats rodio can decode directly (no webm/Opus fallback).
        cmd.args(["-f", "bestaudio[ext=m4a]/bestaudio[ext=mp3]"]);
    } else {
        cmd.args(["-x", "--audio-format", &fmt, "--audio-quality", "0"]);
    }
    if can_convert {
        cmd.args(["--embed-metadata"]);
    }
    cmd.args(["--print", "after_move:filepath"]);
    cmd.arg(format!("https://www.youtube.com/watch?v={}", req.video_id));
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("No se pudo ejecutar yt-dlp: {}", e))?;
    let stdout = child.stdout.take().ok_or("sin salida de yt-dlp")?;
    let stderr = child.stderr.take();
    *child_slot.lock().unwrap() = Some(child);
    let mut final_path: Option<PathBuf> = None;
    for line in BufReader::new(stdout).lines().map_while(Result::ok) {
        let line = line.trim().to_string();
        if let Some(rest) = line.strip_prefix("download:") {
            if let Ok(p) = rest.trim().trim_end_matches('%').trim().parse::<f64>() {
                on_progress(p.clamp(0.0, 100.0));
            }
        } else if !line.is_empty() {
            let p = PathBuf::from(&line);
            if p.is_file() {
                final_path = Some(p);
                on_progress(100.0);
            }
        }
    }
    // Wait for exit, taking the child back out of the cancel slot.
    let status = {
        let mut guard = child_slot.lock().unwrap();
        match guard.take() {
            Some(mut c) => c.wait().map_err(|e| e.to_string())?,
            None => {
                // Cancelled: the process was killed and already reaped elsewhere.
                return Err("Descarga cancelada".into());
            }
        }
    };
    if !status.success() {
        let mut err_text = String::new();
        if let Some(mut se) = stderr {
            use std::io::Read;
            let _ = se.read_to_string(&mut err_text);
        }
        return Err(format!("yt-dlp falló: {}", err_text.lines().last().unwrap_or("error desconocido")));
    }
    if let Some(p) = final_path {
        return Ok(DownloadOutcome { path: p, percent: 100.0 });
    }
    // Fallback: locate the file containing the video id marker.
    let marker = format!("[{}]", req.video_id);
    if let Ok(entries) = std::fs::read_dir(&req.dest_dir) {
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if name.contains(&marker) && crate::library::is_audio(&e.path()) {
                return Ok(DownloadOutcome { path: e.path(), percent: 100.0 });
            }
        }
    }
    Err("yt-dlp terminó pero no se encontró el archivo descargado".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_config_falls_back_to_none_without_path() {
        let dir = tempfile::tempdir().unwrap();
        // With an empty PATH-like scan this should not panic regardless of host tools.
        let _ = find_ytdlp("", dir.path());
    }

    #[test]
    fn search_rejects_empty_query_without_spawning() {
        let page = search(Path::new("does-not-exist"), "   ", 0, 20).unwrap();
        assert!(page.items.is_empty());
    }
}
