//! Audio playback thread. Owns the rodio device/sink so playback survives the
//! webview being closed to the tray. Commands come in over a channel; state
//! snapshots and throttled position events go out through Tauri events.

use std::fs::File;
use std::path::PathBuf;
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use mpp_core::model::Track;
use mpp_core::playlist::{Queue, RepeatMode};
use mpp_core::store::{now_ts, Store};
use rodio::{Decoder, DeviceSinkBuilder, MixerDeviceSink, Player, Source};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

/// yt-dlp serves fresh media URLs on every extraction and randomly rejects some
/// with 403, so a failed download is retried from scratch a few times.
const YTDLP_PLAY_ATTEMPTS: usize = 4;
/// Only formats rodio can decode (m4a/AAC or mp3); the generic `bestaudio`
/// fallback can pick webm/Opus, which Symphonia does not decode.
const YTDLP_PLAY_FORMAT: &str = "bestaudio[ext=m4a]/bestaudio[ext=mp3]";
/// Consecutive failed tracks skipped automatically before surfacing the error.
const MAX_AUTO_SKIPS: u32 = 2;

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PlayerSnapshot {
    /// Omitted from lightweight `player://state` events (the queue travels in `player://queue`).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tracks: Vec<Track>,
    pub index: Option<usize>,
    pub state: String,
    pub position: f64,
    pub duration: f64,
    pub volume: u8,
    pub shuffle: bool,
    pub repeat: String,
    pub error: Option<String>,
}

pub enum Cmd {
    SetQueue { tracks: Vec<Track>, start: usize, autoplay: bool },
    PlayAt(usize),
    Enqueue(Vec<Track>),
    Toggle,
    Play,
    Pause,
    Next,
    Prev,
    Stop,
    Seek(f64),
    SetVolume(u8),
    SetShuffle(bool),
    SetRepeat(RepeatMode),
    RemoveAt(usize),
    MoveItem { from: usize, to: usize },
    Clear,
    SetYtdlp(Option<PathBuf>),
    /// Restores a paused position for the queue loaded without autoplay.
    RestorePosition(f64),
}

#[derive(Clone)]
pub struct PlayerHandle {
    tx: Sender<Cmd>,
    pub snapshot: Arc<Mutex<PlayerSnapshot>>,
}

impl PlayerHandle {
    pub fn send(&self, cmd: Cmd) {
        let _ = self.tx.send(cmd);
    }
    pub fn snapshot(&self) -> PlayerSnapshot {
        self.snapshot.lock().map(|s| s.clone()).unwrap_or_default()
    }
}

pub fn spawn(app: AppHandle, cache_dir: PathBuf, initial_volume: u8, initial_ytdlp: Option<PathBuf>) -> PlayerHandle {
    let (tx, rx) = channel::<Cmd>();
    let snapshot = Arc::new(Mutex::new(PlayerSnapshot {
        state: "stopped".into(),
        volume: initial_volume,
        repeat: "none".into(),
        ..Default::default()
    }));
    let snap = snapshot.clone();
    std::thread::Builder::new()
        .name("mpp-audio".into())
        .spawn(move || {
            let output: Result<MixerDeviceSink, String> =
                DeviceSinkBuilder::open_default_sink().map_err(|e| e.to_string());
            let mut engine = Engine {
                app,
                cache_dir,
                ytdlp: initial_ytdlp,
                output,
                sink: None,
                queue: Queue::default(),
                snap,
                state: "stopped".into(),
                duration: 0.0,
                loaded: false,
                last_tick: Instant::now(),
                last_emit: Instant::now() - Duration::from_secs(1),
                last_save: Instant::now(),
                resume_at: 0.0,
                error: None,
                failed_streak: 0,
            };
            engine.run(rx);
        })
        .expect("spawn audio thread");
    PlayerHandle { tx, snapshot }
}

struct Engine {
    app: AppHandle,
    cache_dir: PathBuf,
    ytdlp: Option<PathBuf>,
    output: Result<MixerDeviceSink, String>,
    sink: Option<Player>,
    queue: Queue,
    snap: Arc<Mutex<PlayerSnapshot>>,
    state: String,
    duration: f64,
    loaded: bool,
    last_tick: Instant,
    last_emit: Instant,
    last_save: Instant,
    /// Position to resume from when the queue was restored paused (no sink yet).
    resume_at: f64,
    error: Option<String>,
    /// Failed tracks in a row; reset after a successful load or user action.
    failed_streak: u32,
}

impl Engine {
    fn run(&mut self, rx: std::sync::mpsc::Receiver<Cmd>) {
        loop {
            match rx.recv_timeout(Duration::from_millis(180)) {
                Ok(cmd) => {
                    // A decoder or backend panic must never kill the audio thread.
                    let handled = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.handle(cmd)));
                    if handled.is_err() {
                        self.fail("Error interno del reproductor de audio");
                    }
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
            }
            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.tick()));
        }
    }

    fn handle(&mut self, cmd: Cmd) {
        match cmd {
            Cmd::SetQueue { tracks, start, autoplay } => {
                self.resume_at = 0.0;
                self.failed_streak = 0;
                self.queue.set_tracks(tracks, start);
                self.error = None;
                self.push_queue();
                if autoplay {
                    if let Some(t) = self.queue.current().cloned() {
                        self.load_and_play(&t);
                    } else {
                        self.stop_playback();
                    }
                } else {
                    self.push_state();
                }
            }
            Cmd::PlayAt(i) => {
                self.resume_at = 0.0;
                self.failed_streak = 0;
                if let Some(t) = self.queue.play_at(i) {
                    self.load_and_play(&t);
                }
            }
            Cmd::Enqueue(tracks) => {
                self.queue.append(tracks);
                self.push_queue();
            }
            Cmd::Toggle => {
                self.failed_streak = 0;
                if self.state == "playing" {
                    if let Some(s) = &self.sink {
                        s.pause();
                    }
                    self.state = "paused".into();
                    self.save_position(self.position());
                    self.last_save = Instant::now();
                } else if self.state == "paused" {
                    if let Some(s) = &self.sink {
                        s.play();
                        self.state = "playing".into();
                    } else if let Some(t) = self.queue.current().cloned() {
                        let pos = self.resume_at;
                        self.load_and_play_at(&t, pos);
                    }
                } else if let Some(t) = self.queue.current().cloned() {
                    self.load_and_play(&t);
                } else if let Some(t) = self.queue.play_at(0) {
                    self.load_and_play(&t);
                }
                self.push_state();
            }
            Cmd::Play => {
                self.failed_streak = 0;
                if self.state == "paused" {
                    if let Some(s) = &self.sink {
                        s.play();
                        self.state = "playing".into();
                    } else if let Some(t) = self.queue.current().cloned() {
                        let pos = self.resume_at;
                        self.load_and_play_at(&t, pos);
                    }
                } else if self.state != "playing" {
                    if let Some(t) = self.queue.current().cloned().or_else(|| self.queue.play_at(0)) {
                        self.load_and_play(&t);
                    }
                }
                self.push_state();
            }
            Cmd::Pause => {
                if self.state == "playing" {
                    if let Some(s) = &self.sink {
                        s.pause();
                    }
                    self.state = "paused".into();
                    self.save_position(self.position());
                    self.last_save = Instant::now();
                    self.push_state();
                }
            }
            Cmd::Next => {
                self.resume_at = 0.0;
                self.failed_streak = 0;
                if let Some(t) = self.queue.next(false) {
                    self.load_and_play(&t);
                }
            }
            Cmd::Prev => {
                // Like most players: restart the track if we are past 3 seconds.
                self.resume_at = 0.0;
                self.failed_streak = 0;
                if self.position() > 3.0 && self.state == "playing" {
                    self.seek(0.0);
                } else if let Some(t) = self.queue.prev() {
                    self.load_and_play(&t);
                }
            }
            Cmd::Stop => {
                self.resume_at = 0.0;
                self.failed_streak = 0;
                self.stop_playback();
                self.queue.index = None;
                self.push_state();
                self.push_queue();
            }
            Cmd::Seek(pos) => self.seek(pos),
            Cmd::SetVolume(v) => {
                if let Some(s) = &self.sink {
                    s.set_volume(v as f32 / 100.0);
                }
                self.snap.lock().unwrap().volume = v;
                self.push_state();
            }
            Cmd::SetShuffle(v) => {
                self.queue.shuffle = v;
                self.push_queue();
                self.push_state();
            }
            Cmd::SetRepeat(mode) => {
                self.queue.repeat = mode;
                self.push_queue();
                self.push_state();
            }
            Cmd::RemoveAt(i) => {
                let was_current = self.queue.index == Some(i);
                self.queue.remove(i);
                if self.queue.tracks.is_empty() {
                    self.stop_playback();
                } else if was_current {
                    if let Some(t) = self.queue.current().cloned() {
                        if self.state == "playing" {
                            self.load_and_play(&t);
                        }
                    }
                }
                self.push_queue();
                self.push_state();
            }
            Cmd::MoveItem { from, to } => {
                if self.queue.move_item(from, to) {
                    self.push_queue();
                    self.push_state();
                }
            }
            Cmd::Clear => {
                self.queue.clear();
                self.resume_at = 0.0;
                self.failed_streak = 0;
                self.stop_playback();
                self.push_queue();
                self.push_state();
            }
            Cmd::SetYtdlp(path) => {
                self.ytdlp = path;
            }
            Cmd::RestorePosition(pos) => {
                let dur = self.queue.current().map(|t| t.duration.max(0.0)).unwrap_or(0.0);
                if self.queue.current().is_some() {
                    let max = if dur > 2.0 { dur - 1.0 } else { pos };
                    let p = pos.clamp(0.0, max.max(0.0));
                    if p > 0.5 {
                        self.duration = dur;
                        self.resume_at = p;
                        self.state = "paused".into();
                        self.snap.lock().unwrap().position = p;
                        self.push_state();
                    }
                }
            }
        }
    }

    fn stop_playback(&mut self) {
        if let Some(s) = self.sink.take() {
            s.stop();
        }
        self.state = "stopped".into();
        self.loaded = false;
        self.duration = 0.0;
        self.resume_at = 0.0;
        self.snap.lock().unwrap().position = 0.0;
        self.save_position(0.0);
    }

    fn save_position(&self, pos: f64) {
        if let Some(state) = self.app.try_state::<crate::AppState>() {
            if let Ok(store) = state.store.lock() {
                let _ = store.set_session("position", &format!("{:.2}", pos.max(0.0)));
            }
        }
    }

    fn position(&self) -> f64 {
        self.sink.as_ref().map(|s| s.get_pos().as_secs_f64()).unwrap_or(0.0)
    }

    fn seek(&mut self, pos: f64) {
        let clamped = if self.duration > 0.0 {
            pos.max(0.0).min((self.duration - 0.2).max(0.0))
        } else {
            pos.max(0.0)
        };
        if let Some(s) = &self.sink {
            let _ = s.try_seek(Duration::from_secs_f64(clamped));
        } else if self.state == "paused" {
            self.resume_at = clamped;
        }
        self.snap.lock().unwrap().position = clamped;
        self.last_save = Instant::now();
        self.save_position(clamped);
        let _ = self.app.emit("player://position", (clamped, self.duration));
    }

    fn load_and_play(&mut self, track: &Track) {
        self.load_and_play_at(track, 0.0);
    }

    fn load_and_play_at(&mut self, track: &Track, start: f64) {
        self.resume_at = 0.0;
        self.error = None;
        if self.sink.is_some() {
            if let Some(s) = self.sink.take() {
                s.stop();
            }
        }
        self.state = "loading".into();
        self.duration = track.duration.max(0.0);
        self.push_state();

        let path = match self.resolve_media(track) {
            Ok(p) => p,
            Err(e) => {
                self.fail_or_skip(&e);
                return;
            }
        };
        let mixer = match &self.output {
            Ok(o) => o.mixer().clone(),
            Err(e) => {
                self.fail(&format!("Sin dispositivo de audio: {}", e));
                return;
            }
        };
        let file = match File::open(&path) {
            Ok(f) => f,
            Err(e) => {
                self.fail_or_skip(&format!("No se pudo abrir {}: {}", path.display(), e));
                return;
            }
        };
        // `TryFrom<File>` passes the byte length so Symphonia can probe MP4/M4A
        // without seeking to the end (rodio #846). Catch panics from bad files.
        let decoded = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| Decoder::try_from(file)));
        let decoder = match decoded {
            Ok(Ok(d)) => d,
            Ok(Err(e)) => {
                self.fail_or_skip(&format!("Formato no soportado o archivo dañado: {}", e));
                return;
            }
            Err(_) => {
                self.fail_or_skip("Formato no soportado o archivo dañado");
                return;
            }
        };
        if self.duration <= 0.0 {
            self.duration = decoder.total_duration().map(|d| d.as_secs_f64()).unwrap_or(0.0);
        }
        let sink = Player::connect_new(&mixer);
        let vol = self.snap.lock().unwrap().volume;
        sink.set_volume(vol as f32 / 100.0);
        sink.append(decoder);
        sink.play();
        // Resume from a restored position (paused queue from a previous session).
        let mut start_pos = 0.0;
        if start > 0.0 {
            let target = if self.duration > 2.0 { start.min(self.duration - 1.0) } else { start };
            if sink.try_seek(Duration::from_secs_f64(target)).is_ok() {
                start_pos = target;
            }
        }
        self.sink = Some(sink);
        self.loaded = true;
        self.failed_streak = 0;
        self.state = "playing".into();
        self.last_tick = Instant::now();
        self.last_save = Instant::now();
        self.snap.lock().unwrap().position = start_pos;

        // Persist play history, "already heard" marker and resume position.
        if let Ok(track_key) = std::panic::catch_unwind(|| track.clone()) {
            if let Some(state) = self.app.try_state::<crate::AppState>() {
                let store: &Mutex<Store> = &state.store;
                if let Ok(store) = store.lock() {
                    let now = now_ts();
                    let _ = store.add_history(&track_key, now);
                    let _ = store.mark_played(&track_key.key, now);
                    let _ = store.set_session("last_track", &track_key.key);
                    let _ = store.set_session("position", &format!("{:.2}", start_pos));
                    if track_key.is_youtube() {
                        let _ = store.set_session("last_youtube", &track_key.id);
                    }
                }
            }
        }
        self.push_state();
        self.push_queue();
        let _ = self.app.emit("player://track-started", track);
    }

    fn fail(&mut self, message: &str) {
        self.error = Some(message.to_string());
        self.state = "error".into();
        self.sink = None;
        self.loaded = false;
        let _ = self.app.emit("player://error", message.to_string());
        self.push_state();
    }

    /// A track that cannot load should not stop the whole queue: move to the
    /// next distinct track a bounded number of times, then report the error.
    fn fail_or_skip(&mut self, message: &str) {
        if self.output.is_ok() && self.failed_streak < MAX_AUTO_SKIPS {
            let failed_key = self.queue.current().map(|t| t.key.clone());
            if let Some(next) = self.queue.next(false) {
                if Some(&next.key) != failed_key.as_ref() {
                    self.failed_streak += 1;
                    let _ = self.app.emit("player://error", format!("{} · saltando a la siguiente pista", message));
                    self.load_and_play(&next);
                    return;
                }
            }
        }
        self.fail(message);
    }

    fn resolve_media(&self, track: &Track) -> Result<PathBuf, String> {
        if !track.is_youtube() {
            let p = PathBuf::from(&track.path);
            if p.is_file() {
                return Ok(p);
            }
            // Fall back to the local binding (track moved between devices).
            if let Some(state) = self.app.try_state::<crate::AppState>() {
                if let Ok(store) = state.store.lock() {
                    if let Some(bound) = store.get_binding(&track.key) {
                        let bp = PathBuf::from(bound);
                        if bp.is_file() {
                            return Ok(bp);
                        }
                    }
                }
            }
            return Err(format!("Archivo no encontrado: {}", track.path));
        }
        let id = track.id.trim_start_matches("yt:");
        if let Some(p) = cached_play_file(&self.cache_dir, id) {
            return Ok(p);
        }
        let ytdlp = self.ytdlp.clone().ok_or_else(|| "yt-dlp no está instalado. Instálalo en Ajustes.".to_string())?;
        let output_tpl = self.cache_dir.join(format!("play-{}.%(ext)s", id));
        let url = format!("https://www.youtube.com/watch?v={}", id);
        let mut last_err = String::from("yt-dlp no generó ningún archivo de audio");
        for attempt in 1..=YTDLP_PLAY_ATTEMPTS {
            // `base_command` sets CREATE_NO_WINDOW on Windows so no console flashes.
            let out = crate::youtube::base_command(&ytdlp)
                .args(["--no-playlist", "--no-warnings", "--retries", "3", "-f", YTDLP_PLAY_FORMAT, "-o"])
                .arg(&output_tpl)
                .arg(&url)
                .output()
                .map_err(|e| format!("No se pudo ejecutar yt-dlp: {}", e))?;
            if out.status.success() {
                if let Some(p) = cached_play_file(&self.cache_dir, id) {
                    return Ok(p);
                }
            } else {
                let err = String::from_utf8_lossy(&out.stderr);
                let line = err.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("error desconocido").trim();
                last_err = format!("yt-dlp falló: {}", line);
            }
            if attempt < YTDLP_PLAY_ATTEMPTS {
                std::thread::sleep(Duration::from_millis(250));
            }
        }
        if let Some(p) = cached_play_file(&self.cache_dir, id) {
            return Ok(p);
        }
        Err(last_err)
    }

    fn tick(&mut self) {
        if self.state != "playing" {
            return;
        }
        let ended = self.sink.as_ref().map(|s| s.empty()).unwrap_or(false);
        if ended && self.loaded {
            self.loaded = false;
            match self.queue.next(true) {
                Some(t) => self.load_and_play(&t),
                None => {
                    self.stop_playback();
                    self.push_state();
                }
            }
            return;
        }
        if self.last_tick.elapsed() >= Duration::from_millis(250) {
            self.last_tick = Instant::now();
            let pos = self.position();
            let dur = self.duration;
            {
                let mut snap = self.snap.lock().unwrap();
                snap.position = pos;
                snap.duration = dur.max(snap.duration);
            }
            if self.last_emit.elapsed() >= Duration::from_millis(400) {
                self.last_emit = Instant::now();
                let _ = self.app.emit("player://position", (pos, dur));
            }
            if self.last_save.elapsed() >= Duration::from_secs(3) {
                self.last_save = Instant::now();
                self.save_position(pos);
            }
        }
    }

    fn push_state(&mut self) {
        let q = &self.queue;
        // Build a lightweight event snapshot (no queue tracks) while keeping the
        // shared snapshot's tracks in sync for bootstrap / player_state.
        let ev = {
            let mut snap = self.snap.lock().unwrap();
            snap.index = q.index;
            snap.state = self.state.clone();
            snap.duration = self.duration;
            snap.shuffle = q.shuffle;
            snap.repeat = q.repeat.as_str().to_string();
            snap.error = self.error.clone();
            if self.state != "playing" && self.state != "paused" {
                snap.position = 0.0;
            }
            PlayerSnapshot {
                tracks: Vec::new(),
                index: snap.index,
                state: snap.state.clone(),
                position: snap.position,
                duration: snap.duration,
                volume: snap.volume,
                shuffle: snap.shuffle,
                repeat: snap.repeat.clone(),
                error: snap.error.clone(),
            }
        };
        let _ = self.app.emit("player://state", ev);
    }

    fn push_queue(&self) {
        if let Ok(mut snap) = self.snap.lock() {
            snap.tracks = self.queue.tracks.clone();
            snap.index = self.queue.index;
            snap.shuffle = self.queue.shuffle;
            snap.repeat = self.queue.repeat.as_str().to_string();
        }
        if let Some(state) = self.app.try_state::<crate::AppState>() {
            if let Ok(store) = state.store.lock() {
                if let Ok(json) = serde_json::to_string(&self.queue) {
                    let _ = store.set_session("queue", &json);
                }
            }
        }
        let _ = self.app.emit("player://queue", self.queue.clone());
    }

    fn snapshot(&self) -> PlayerSnapshot {
        self.snap.lock().map(|s| s.clone()).unwrap_or_default()
    }
}

fn cached_play_file(cache_dir: &std::path::Path, id: &str) -> Option<PathBuf> {
    for ext in ["m4a", "mp3", "webm", "opus", "ogg", "wav"] {
        let candidate = cache_dir.join(format!("play-{}.{}", id, ext));
        if candidate.is_file() && candidate.metadata().map(|m| m.len() > 1024).unwrap_or(false) {
            return Some(candidate);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn playback_format_stays_within_decodable_codecs() {
        assert!(YTDLP_PLAY_FORMAT.contains("bestaudio[ext=m4a]"));
        assert!(YTDLP_PLAY_FORMAT.contains("bestaudio[ext=mp3]"));
        assert!(!YTDLP_PLAY_FORMAT.ends_with("/bestaudio"));
    }

    #[test]
    fn cached_play_file_ignores_missing_or_truncated_files() {
        let dir = tempfile::tempdir().unwrap();
        assert!(cached_play_file(dir.path(), "abc").is_none());
        std::fs::write(dir.path().join("play-abc.m4a"), b"tiny").unwrap();
        assert!(cached_play_file(dir.path(), "abc").is_none());
        std::fs::write(dir.path().join("play-abc.m4a"), vec![0u8; 2048]).unwrap();
        assert_eq!(cached_play_file(dir.path(), "abc"), Some(dir.path().join("play-abc.m4a")));
    }
}
