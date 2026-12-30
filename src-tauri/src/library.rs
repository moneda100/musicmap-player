//! Library scanning, metadata, embedded covers, tag editing and cache pruning.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use base64::Engine as _;
use lofty::config::WriteOptions;
use lofty::prelude::*;
use lofty::probe::Probe;
use lofty::tag::ItemKey;
use mpp_core::model::Track;
use serde::Serialize;
use walkdir::WalkDir;

pub const AUDIO_EXTS: &[&str] = &["mp3", "flac", "wav", "m4a", "aac", "ogg", "opus", "wma", "aiff", "ape"];

pub fn is_audio(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| AUDIO_EXTS.contains(&e.to_lowercase().as_str()))
        .unwrap_or(false)
}

pub fn mtime_secs(meta: &std::fs::Metadata) -> f64 {
    meta.modified()
        .ok()
        .and_then(|m| m.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ScanSummary {
    pub added: usize,
    pub updated: usize,
    pub removed: usize,
    pub total: usize,
    pub files_seen: usize,
}

pub fn read_track_metadata(path: &Path) -> Option<Track> {
    let filename_title = path.file_stem().and_then(|s| s.to_str()).unwrap_or("Sin título").to_string();
    let mut title = filename_title;
    let mut artist = String::new();
    let mut album = String::new();
    let mut genre = String::new();
    let mut duration = 0.0;

    if let Ok(tagged) = Probe::open(path).and_then(|p| p.read()) {
        let props = tagged.properties();
        duration = props.duration().as_secs_f64();
        if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
            if let Some(v) = tag.title() {
                if !v.trim().is_empty() {
                    title = v.trim().to_string();
                }
            }
            if let Some(v) = tag.artist() {
                artist = v.trim().to_string();
            }
            if let Some(v) = tag.album() {
                album = v.trim().to_string();
            }
            if let Some(v) = tag.genre() {
                genre = v.trim().to_string();
            }
        }
    }
    let path_str = path.to_string_lossy().replace('\\', "/");
    Some(Track::local(path_str, title, artist, album, genre, duration))
}

/// Normalized comparison key for file paths (case-insensitive on Windows).
pub fn path_key(p: &str) -> String {
    let s = p.replace('\\', "/");
    let s = s.trim_end_matches('/');
    if cfg!(windows) {
        s.to_lowercase()
    } else {
        s.to_string()
    }
}

/// Walk `dirs`, skip unchanged files, insert new/changed metadata, delete vanished paths.
pub fn scan_dirs(
    dirs: &[String],
    existing: &HashMap<String, (f64, u64)>,
    mut on_file: impl FnMut(usize, Option<&Track>),
) -> (Vec<(Track, f64, u64)>, Vec<String>, ScanSummary) {
    let mut upserts: Vec<(Track, f64, u64)> = Vec::new();
    let mut upsert_pos: HashMap<String, usize> = HashMap::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut summary = ScanSummary::default();
    let existing_norm: HashMap<String, (&String, f64, u64)> = existing
        .iter()
        .map(|(p, (m, s))| (path_key(p), (p, *m, *s)))
        .collect();

    for dir in dirs {
        let root = Path::new(dir);
        if !root.is_dir() {
            continue;
        }
        for entry in WalkDir::new(root)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| !is_ignored(e.path(), root))
            .filter_map(|e| e.ok())
        {
            if !entry.file_type().is_file() || !is_audio(entry.path()) {
                continue;
            }
            let path = entry.path();
            let path_str = path.to_string_lossy().replace('\\', "/");
            let norm = path_key(&path_str);
            seen.insert(norm.clone());
            summary.files_seen += 1;
            let Ok(meta) = entry.metadata() else { continue };
            let mtime = mtime_secs(&meta);
            let size = meta.len();
            if let Some((_, old_mtime, old_size)) = existing_norm.get(&norm) {
                if (*old_mtime - mtime).abs() < 0.001 && *old_size == size {
                    continue;
                }
            }
            if let Some(track) = read_track_metadata(path) {
                let is_new = !existing_norm.contains_key(&norm);
                on_file(summary.files_seen, Some(&track));
                // Two files with the same identity (copied song) collapse into one entry.
                if let Some(&pos) = upsert_pos.get(&track.key) {
                    upserts[pos] = (track, mtime, size);
                } else {
                    upsert_pos.insert(track.key.clone(), upserts.len());
                    upserts.push((track, mtime, size));
                    if is_new {
                        summary.added += 1;
                    } else {
                        summary.updated += 1;
                    }
                }
            } else {
                on_file(summary.files_seen, None);
            }
        }
    }

    // Only paths inside the scanned folders can be considered "vanished"; a
    // partial scan (one folder) must not delete tracks from other library roots.
    let roots: Vec<&Path> = dirs.iter().map(Path::new).filter(|p| p.is_dir()).collect();
    let mut removed = Vec::new();
    for (norm, (orig, _, _)) in &existing_norm {
        if !seen.contains(norm) && roots.iter().any(|root| Path::new(orig.as_str()).starts_with(root)) {
            removed.push((*orig).clone());
        }
    }
    summary.removed = removed.len();
    summary.total = existing.len() + summary.added;
    (upserts, removed, summary)
}

fn is_ignored(path: &Path, root: &Path) -> bool {
    if path == root {
        return false;
    }
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    name.starts_with('.') && name != "." && name != ".."
}

/// Extract a cover (embedded picture or folder image), resize to <= 320 px and
/// return it as a cache-busted data URL. Results are cached on disk by path+mtime.
pub fn local_cover_data_url(path: &Path, covers_dir: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    let cache_key = simple_hash(&format!("{}|{}|{}", path.to_string_lossy(), meta.len(), mtime_secs(&meta)));
    let cache_file = covers_dir.join(format!("{}.jpg", cache_key));
    if cache_file.is_file() {
        if let Ok(bytes) = std::fs::read(&cache_file) {
            return Some(to_data_url(&bytes));
        }
    }
    let image_bytes = embedded_picture(path).or_else(|| folder_cover(path))?;
    let data_url = process_and_cache(&image_bytes, &cache_file)?;
    Some(data_url)
}

pub fn process_and_cache(image_bytes: &[u8], cache_file: &Path) -> Option<String> {
    let img = image::load_from_memory(image_bytes).ok()?;
    let thumb = img.thumbnail(320, 320).to_rgb8();
    let mut buf = Vec::new();
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 78);
    enc.encode_image(&thumb).ok()?;
    if let Some(parent) = cache_file.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let tmp = cache_file.with_extension("jpg.tmp");
    std::fs::write(&tmp, &buf).ok()?;
    let _ = std::fs::rename(&tmp, cache_file);
    Some(to_data_url(&buf))
}

pub fn to_data_url(bytes: &[u8]) -> String {
    format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))
}

pub fn embedded_picture(path: &Path) -> Option<Vec<u8>> {
    let tagged = Probe::open(path).ok()?.read().ok()?;
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag())?;
    let pics = tag.pictures();
    let pic = pics.iter().find(|p| p.pic_type() == lofty::picture::PictureType::CoverFront).or_else(|| pics.first())?;
    Some(pic.data().to_vec())
}

fn folder_cover(path: &Path) -> Option<Vec<u8>> {
    let dir = path.parent()?;
    for name in ["cover.jpg", "cover.jpeg", "cover.png", "folder.jpg", "folder.png", "front.jpg", "album.jpg"] {
        let p = dir.join(name);
        if p.is_file() {
            return std::fs::read(p).ok();
        }
    }
    None
}

pub fn embedded_lyrics(path: &Path) -> Option<String> {
    let tagged = Probe::open(path).ok()?.read().ok()?;
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag())?;
    tag.get_string(&ItemKey::Lyrics).map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TagPatch {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub genre: Option<String>,
}

/// Apply a tag patch to each audio file. Returns (updated_count, errors).
pub fn write_tags(paths: &[String], patch: &TagPatch) -> (usize, Vec<String>) {
    let mut updated = 0;
    let mut errors = Vec::new();
    for path_str in paths {
        let path = Path::new(path_str);
        let result = (|| -> Result<(), String> {
            let mut tagged = Probe::open(path).map_err(|e| e.to_string())?.read().map_err(|e| e.to_string())?;
            let tag_type = tagged.primary_tag_type();
            if tagged.primary_tag_mut().is_none() {
                tagged.insert_tag(lofty::tag::Tag::new(tag_type));
            }
            let tag = tagged.primary_tag_mut().ok_or("sin etiqueta")?;
            if let Some(v) = &patch.title {
                if !v.is_empty() { tag.set_title(v.clone()); }
            }
            if let Some(v) = &patch.artist {
                if !v.is_empty() { tag.set_artist(v.clone()); }
            }
            if let Some(v) = &patch.album {
                if !v.is_empty() { tag.set_album(v.clone()); }
            }
            if let Some(v) = &patch.genre {
                if !v.is_empty() { tag.set_genre(v.clone()); }
            }
            tag.save_to_path(path, WriteOptions::default()).map_err(|e| e.to_string())?;
            Ok(())
        })();
        match result {
            Ok(_) => updated += 1,
            Err(e) => errors.push(format!("{}: {}", path_str, e)),
        }
    }
    (updated, errors)
}

pub fn prune_cache(cache_dir: &Path, max_mb: u64) -> u64 {
    let max_bytes = max_mb.saturating_mul(1024 * 1024);
    let mut files: Vec<(PathBuf, u64, std::time::SystemTime)> = Vec::new();
    let mut total = 0u64;
    for entry in WalkDir::new(cache_dir).into_iter().filter_map(|e| e.ok()) {
        if entry.file_type().is_file() {
            if let Ok(meta) = entry.metadata() {
                total += meta.len();
                files.push((entry.path().to_path_buf(), meta.len(), meta.modified().unwrap_or(UNIX_EPOCH)));
            }
        }
    }
    if total <= max_bytes {
        return 0;
    }
    files.sort_by_key(|f| f.2);
    let mut freed = 0u64;
    for (path, size, _) in files {
        if total <= max_bytes {
            break;
        }
        if std::fs::remove_file(&path).is_ok() {
            total -= size;
            freed += size;
        }
    }
    freed
}

fn simple_hash(text: &str) -> String {
    use sha1::Digest;
    let mut h = sha1::Sha1::new();
    h.update(text.as_bytes());
    h.finalize().iter().map(|b| format!("{:02x}", b)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_prune_removes_oldest_files_until_under_limit() {
        let dir = tempfile::tempdir().unwrap();
        let f1 = dir.path().join("old.bin");
        let f2 = dir.path().join("new.bin");
        std::fs::write(&f1, vec![0u8; 600 * 1024]).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(&f2, vec![0u8; 600 * 1024]).unwrap();
        let freed = prune_cache(dir.path(), 1);
        assert!(freed >= 600 * 1024);
        assert!(!f1.exists());
        assert!(f2.exists());
    }

    #[test]
    fn non_audio_files_are_skipped() {
        assert!(is_audio(Path::new("a.MP3")));
        assert!(is_audio(Path::new("a.flac")));
        assert!(!is_audio(Path::new("cover.jpg")));
    }

    #[test]
    fn path_key_normalizes_separators_and_trailing_slashes() {
        assert_eq!(path_key(r"C:\Music\Rock\"), path_key("C:/Music/Rock"));
        #[cfg(windows)]
        assert_eq!(path_key(r"C:\Music\Song.MP3"), path_key("c:/music/song.mp3"));
    }
}
