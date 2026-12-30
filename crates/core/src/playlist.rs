//! Play queue, repeat/shuffle state, M3U and JSON playlist import/export.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::model::Track;

pub const MAX_HISTORY: usize = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RepeatMode {
    None,
    All,
    One,
}

impl RepeatMode {
    pub fn parse(s: &str) -> Self {
        match s.to_lowercase().as_str() {
            "all" => Self::All,
            "one" => Self::One,
            _ => Self::None,
        }
    }
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::None => "none",
            Self::All => "all",
            Self::One => "one",
        }
    }
}

/// Pure queue model shared by the audio thread and tests (no I/O).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Queue {
    pub tracks: Vec<Track>,
    /// Index into `tracks`; `None` when nothing is loaded.
    pub index: Option<usize>,
    pub shuffle: bool,
    pub repeat: RepeatMode,
    /// Positions previously played, used by `prev` and to avoid immediate shuffle repeats.
    pub history: Vec<usize>,
}

impl Default for RepeatMode {
    fn default() -> Self {
        Self::None
    }
}

impl Queue {
    pub fn current(&self) -> Option<&Track> {
        self.index.and_then(|i| self.tracks.get(i))
    }

    pub fn set_tracks(&mut self, tracks: Vec<Track>, start: usize) {
        self.tracks = tracks;
        self.history.clear();
        self.index = if self.tracks.is_empty() { None } else { Some(start.min(self.tracks.len() - 1)) };
        if let Some(i) = self.index {
            self.push_history(i);
        }
    }

    pub fn append(&mut self, tracks: Vec<Track>) -> usize {
        let start = self.tracks.len();
        self.tracks.extend(tracks);
        start
    }

    pub fn remove(&mut self, at: usize) {
        if at >= self.tracks.len() {
            return;
        }
        self.tracks.remove(at);
        self.history = self.history.iter().filter_map(|&i| {
            if i == at { None } else if i > at { Some(i - 1) } else { Some(i) }
        }).take(MAX_HISTORY).collect();
        self.index = match self.index {
            None => None,
            Some(_) if self.tracks.is_empty() => None,
            Some(i) if i == at => Some(at.min(self.tracks.len() - 1)),
            Some(i) if i > at => Some(i - 1),
            Some(i) => Some(i),
        };
    }

    pub fn move_item(&mut self, from: usize, to: usize) -> bool {
        if from >= self.tracks.len() || to >= self.tracks.len() || from == to {
            return false;
        }
        let t = self.tracks.remove(from);
        self.tracks.insert(to, t);
        // Keep the current track selected after a reorder.
        let cur = self.index;
        self.index = cur.map(|i| {
            if i == from { to }
            else if from < i && i <= to { i - 1 }
            else if to <= i && i < from { i + 1 }
            else { i }
        });
        self.history.clear();
        if let Some(i) = self.index {
            self.push_history(i);
        }
        true
    }

    pub fn clear(&mut self) {
        self.tracks.clear();
        self.index = None;
        self.history.clear();
    }

    fn push_history(&mut self, i: usize) {
        if self.history.last() != Some(&i) {
            self.history.push(i);
            if self.history.len() > MAX_HISTORY {
                let overflow = self.history.len() - MAX_HISTORY;
                self.history.drain(0..overflow);
            }
        }
    }

    pub fn play_at(&mut self, i: usize) -> Option<Track> {
        if i >= self.tracks.len() {
            return None;
        }
        self.index = Some(i);
        self.push_history(i);
        self.current().cloned()
    }

    /// Advance from the current track. `auto` = the track ended on its own.
    pub fn next(&mut self, auto: bool) -> Option<Track> {
        let len = self.tracks.len();
        if len == 0 {
            return None;
        }
        if auto && self.repeat == RepeatMode::One {
            return self.current().cloned();
        }
        let cur = self.index.unwrap_or(0);
        let next = if self.shuffle && len > 1 {
            // Vary the step so consecutive skips do not bounce between two tracks.
            let step = 1 + ((nanos() as usize) % (len - 1));
            (cur + step) % len
        } else if cur + 1 < len {
            cur + 1
        } else if self.repeat == RepeatMode::All {
            0
        } else if auto {
            return None;
        } else {
            0
        };
        self.index = Some(next);
        self.push_history(next);
        self.current().cloned()
    }

    pub fn prev(&mut self) -> Option<Track> {
        if self.tracks.is_empty() {
            return None;
        }
        let cur = self.index.unwrap_or(0);
        let prev = if self.history.len() >= 2 {
            let p = self.history[self.history.len() - 2];
            self.history.pop();
            p
        } else if cur > 0 {
            cur - 1
        } else if self.repeat == RepeatMode::All {
            self.tracks.len() - 1
        } else {
            0
        };
        self.index = Some(prev.min(self.tracks.len() - 1));
        self.current().cloned()
    }
}

fn nanos() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}

pub fn repeat_cycle(mode: RepeatMode) -> RepeatMode {
    match mode {
        RepeatMode::None => RepeatMode::All,
        RepeatMode::All => RepeatMode::One,
        RepeatMode::One => RepeatMode::None,
    }
}

// ---------- M3U / JSON ----------

pub fn to_m3u(tracks: &[Track]) -> String {
    let mut out = String::from("#EXTM3U\n");
    for t in tracks {
        out.push_str(&format!(
            "#EXTINF:{},{} - {}\n{}\n",
            t.duration.round() as i64,
            t.artist,
            t.title,
            if t.path.is_empty() { &t.id } else { &t.path }
        ));
    }
    out
}

pub fn parse_m3u(content: &str, base_dir: Option<&Path>) -> Vec<Track> {
    let mut tracks = Vec::new();
    let mut pending: Option<(String, f64)> = None;
    for raw in content.lines() {
        let line = raw.trim();
        if line.is_empty() || line == "#EXTM3U" {
            continue;
        }
        if let Some(rest) = line.strip_prefix("#EXTINF:") {
            let (dur, title) = rest.split_once(',').unwrap_or(("0", rest));
            pending = Some((title.trim().to_string(), dur.trim().parse::<f64>().unwrap_or(0.0)));
            continue;
        }
        if line.starts_with('#') {
            continue;
        }
        let path = if line.starts_with("http://") || line.starts_with("https://") {
            line.to_string()
        } else {
            let p = Path::new(line);
            if p.is_absolute() {
                line.replace('\\', "/")
            } else if let Some(base) = base_dir {
                base.join(p).to_string_lossy().replace('\\', "/")
            } else {
                line.replace('\\', "/")
            }
        };
        let (title, dur) = pending.take().unwrap_or_else(|| {
            let name = Path::new(&path).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
            (name, 0.0)
        });
        let (artist, title) = split_artist_title(&title);
        let t = if path.starts_with("http") && path.contains("youtu") {
            Track::default()
        } else {
            Track::local(path, title, artist, String::new(), String::new(), dur)
        };
        tracks.push(t);
    }
    tracks
}

fn split_artist_title(s: &str) -> (String, String) {
    if let Some((a, t)) = s.split_once(" - ") {
        (a.trim().to_string(), t.trim().to_string())
    } else {
        (String::new(), s.trim().to_string())
    }
}

pub fn to_json(tracks: &[Track]) -> String {
    serde_json::to_string_pretty(tracks).unwrap_or_else(|_| "[]".into())
}

pub fn from_json(content: &str) -> Result<Vec<Track>, String> {
    let tracks: Vec<Track> = serde_json::from_str(content).map_err(|e| e.to_string())?;
    Ok(tracks.into_iter().map(|t| t.ensure_key()).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(title: &str, artist: &str, dur: f64) -> Track {
        Track::local(format!("/m/{}.mp3", title), title.into(), artist.into(), "Alb".into(), "Rock".into(), dur)
    }

    #[test]
    fn m3u_roundtrip() {
        let tracks = vec![t("Uno", "A", 180.0), t("Dos", "B", 95.5)];
        let m3u = to_m3u(&tracks);
        let back = parse_m3u(&m3u, None);
        assert_eq!(back.len(), 2);
        assert_eq!(back[0].title, "Uno");
        assert_eq!(back[0].artist, "A");
        assert_eq!(back[0].duration, 180.0);
        assert_eq!(back[1].key, tracks[1].key);
    }

    #[test]
    fn json_roundtrip() {
        let tracks = vec![t("Uno", "A", 180.0)];
        let back = from_json(&to_json(&tracks)).unwrap();
        assert_eq!(back, tracks);
    }

    #[test]
    fn queue_next_respects_repeat_and_last_item() {
        let mut q = Queue::default();
        q.set_tracks(vec![t("a", "x", 1.0), t("b", "x", 1.0)], 0);
        assert_eq!(q.next(false).unwrap().title, "b");
        // Last item, repeat none, manual skip wraps to the start.
        assert_eq!(q.next(false).unwrap().title, "a");
        // Last item, repeat none, automatic end stops.
        q.play_at(1);
        assert!(q.next(true).is_none());
        q.repeat = RepeatMode::All;
        assert_eq!(q.next(true).unwrap().title, "a");
        q.repeat = RepeatMode::One;
        q.play_at(1);
        assert_eq!(q.next(true).unwrap().title, "b");
    }

    #[test]
    fn queue_prev_uses_history() {
        let mut q = Queue::default();
        q.set_tracks(vec![t("a", "x", 1.0), t("b", "x", 1.0), t("c", "x", 1.0)], 0);
        q.next(false);
        q.next(false);
        assert_eq!(q.current().unwrap().title, "c");
        assert_eq!(q.prev().unwrap().title, "b");
        assert_eq!(q.prev().unwrap().title, "a");
    }

    #[test]
    fn queue_shuffle_never_repeats_current_immediately() {
        let mut q = Queue::default();
        let tracks: Vec<Track> = (0..10).map(|i| t(&format!("t{}", i), "x", 1.0)).collect();
        q.set_tracks(tracks, 0);
        q.shuffle = true;
        let mut cur = q.current().unwrap().key.clone();
        for _ in 0..50 {
            let n = q.next(false).unwrap();
            assert_ne!(n.key, cur);
            cur = n.key;
        }
    }

    #[test]
    fn queue_history_is_bounded() {
        let mut q = Queue::default();
        let tracks: Vec<Track> = (0..300).map(|i| t(&format!("t{}", i), "x", 1.0)).collect();
        q.set_tracks(tracks, 0);
        q.repeat = RepeatMode::All;
        for _ in 0..400 {
            q.next(false);
        }
        assert!(q.history.len() <= MAX_HISTORY);
    }

    #[test]
    fn moving_current_track_keeps_selection() {
        let mut q = Queue::default();
        q.set_tracks(vec![t("a", "x", 1.0), t("b", "x", 1.0), t("c", "x", 1.0)], 0);
        assert!(q.move_item(0, 2));
        assert_eq!(q.current().unwrap().title, "a");
        assert_eq!(q.tracks[2].title, "a");
    }
}
