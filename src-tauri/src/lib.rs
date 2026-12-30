pub mod api;
pub mod artists;
pub mod audio;
pub mod library;
pub mod state;
pub mod youtube;

use std::sync::atomic::AtomicBool;
use std::sync::{Mutex, RwLock};
use std::time::Duration;

use mpp_core::config::load_config;
use mpp_core::genres::GenreMap;
use mpp_core::paths::AppPaths;
use mpp_core::playlist::Queue;
use mpp_core::store::Store;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

use crate::audio::Cmd;
use crate::state::AppState;

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let paths = AppPaths::resolve();
            let cfg = load_config(&paths.root);
            let store = Store::open(paths.state_db()).map_err(|e| {
                std::io::Error::new(std::io::ErrorKind::Other, format!("state.db: {}", e))
            })?;
            let library = store.all_library_tracks();
            let search_index = crate::state::build_search_index(&library);
            let genres = GenreMap::load();
            let ytdlp = youtube::find_ytdlp(&cfg.ytdlp_path, &paths.bin_dir());
            let http = reqwest::Client::builder().timeout(Duration::from_secs(10)).build()?;
            let player = audio::spawn(
                app.handle().clone(),
                paths.audio_cache_dir(),
                cfg.volume,
                ytdlp.clone(),
            );
            let allow_tray = cfg.features_tray;
            let state = AppState {
                paths,
                config: Mutex::new(cfg),
                store: Mutex::new(store),
                library: RwLock::new(library),
                search_index: RwLock::new(search_index),
                genres,
                player,
                ytdlp: Mutex::new(ytdlp),
                downloads: Mutex::new(std::collections::HashMap::new()),
                scanning: AtomicBool::new(false),
                http,
            };
            app.manage(state);
            restore_queue(app.handle());
            if allow_tray {
                if let Err(e) = setup_tray(app.handle()) {
                    eprintln!("No se pudo crear la bandeja: {}", e);
                }
            }
            if let Some(win) = app.get_webview_window("main") {
                apply_glass(&win);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    let app = window.app_handle();
                    let should_hide = {
                        let st = app.state::<AppState>();
                        let cfg = st.config.lock().unwrap();
                        cfg.features_tray && cfg.close_to_tray
                    };
                    if should_hide {
                        api.prevent_close();
                        // Destroy instead of hiding so WebView2 memory is released.
                        let _ = window.destroy();
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            api::bootstrap,
            api::save_settings,
            api::pick_folder,
            api::pick_files,
            api::pick_m3u,
            api::get_library,
            api::add_local_file,
            api::scan_library,
            api::search_local,
            api::get_cover,
            api::update_tags,
            api::remove_library_tracks,
            api::delete_library_files,
            api::set_library_order,
            api::prune_cache,
            api::track_insights,
            api::toggle_favorite,
            api::get_favorites,
            api::get_history,
            api::remove_history,
            api::clear_history,
            api::create_playlist,
            api::rename_playlist,
            api::delete_playlist,
            api::get_playlists,
            api::get_playlist_tracks,
            api::add_to_playlist,
            api::remove_from_playlist,
            api::reorder_playlist,
            api::save_queue_as_playlist,
            api::export_playlist,
            api::import_m3u,
            api::open_mini,
            api::close_mini,
            api::show_main_window,
            api::set_last_view,
            api::player_state,
            api::player_set_queue,
            api::player_enqueue,
            api::player_play_at,
            api::player_toggle,
            api::player_next,
            api::player_prev,
            api::player_stop,
            api::player_seek,
            api::player_set_volume,
            api::player_set_shuffle,
            api::player_set_repeat,
            api::player_remove_at,
            api::player_move,
            api::player_clear,
            api::genre_map,
            api::genre_neighbors,
            api::genre_tracks,
            api::genre_artists,
            api::discover_recommendations,
            api::discover_gems,
            api::library_artists,
            api::artist_explore,
            api::artist_suggestions,
            api::identify_youtube_genres,
            api::get_lyrics,
            api::lastfm_now_playing,
            api::lastfm_scrobble,
            api::lastfm_flush,
            api::youtube_status,
            api::install_ytdlp,
            api::youtube_search,
            api::start_download,
            api::cancel_download,
            api::app_info
        ])
        .build(tauri::generate_context!())
        .expect("error al construir la aplicación")
        .run(|app, event| {
            if let RunEvent::ExitRequested { api, code, .. } = event {
                let Some(st) = app.try_state::<AppState>() else { return };
                if code.is_none() && st.config.lock().unwrap().features_tray {
                    api.prevent_exit();
                    return;
                }
                // Persist live player state (volume, shuffle, repeat, last view) and
                // the exact playback position so the next start can resume.
                let cfg = st.config.lock().unwrap().clone();
                let _ = mpp_core::config::save_config(&st.paths.root, &cfg);
                let snap = st.player.snapshot();
                if let Some(t) = snap.index.and_then(|i| snap.tracks.get(i)) {
                    if let Ok(store) = st.store.lock() {
                        let _ = store.set_session("last_track", &t.key);
                        let _ = store.set_session("position", &format!("{:.2}", snap.position.max(0.0)));
                    }
                }
            }
        });
}

fn restore_queue(app: &AppHandle) {
    let st = app.state::<AppState>();
    let (saved, last_track, pos) = {
        let store = st.store.lock().unwrap();
        (
            store.get_session("queue"),
            store.get_session("last_track"),
            store.get_session("position").and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0),
        )
    };
    let Some(json) = saved else { return };
    let Ok(q) = serde_json::from_str::<Queue>(&json) else { return };
    if q.tracks.is_empty() {
        return;
    }
    let start = q.index.unwrap_or(0).min(q.tracks.len() - 1);
    let current_key = q.tracks.get(start).map(|t| t.key.clone());
    st.player.send(Cmd::SetQueue { tracks: q.tracks, start, autoplay: false });
    st.player.send(Cmd::SetShuffle(q.shuffle));
    st.player.send(Cmd::SetRepeat(q.repeat));
    if pos > 0.5 && current_key.is_some() && current_key == last_track {
        st.player.send(Cmd::RestorePosition(pos));
    }
}

pub fn show_main(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        return;
    }
    let (w, h) = {
        let st = app.state::<AppState>();
        let cfg = st.config.lock().unwrap();
        (cfg.window_width.clamp(960.0, 3840.0), cfg.window_height.clamp(640.0, 2160.0))
    };
    match WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("MusicMap Player")
        .inner_size(w, h)
        .min_inner_size(960.0, 640.0)
        .decorations(false)
        .transparent(true)
        .center()
        .build()
    {
        Ok(win) => apply_glass(&win),
        Err(e) => eprintln!("No se pudo abrir la ventana principal: {}", e),
    }
}

fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "Mostrar", true, None::<&str>)?;
    let toggle = MenuItem::with_id(app, "toggle", "Reproducir / Pausar", true, None::<&str>)?;
    let next = MenuItem::with_id(app, "next", "Siguiente", true, None::<&str>)?;
    let prev = MenuItem::with_id(app, "prev", "Anterior", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "Salir", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &toggle, &next, &prev, &sep, &quit])?;
    let mut builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .tooltip("MusicMap Player")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main(app),
            "toggle" => {
                app.state::<AppState>().player.send(Cmd::Toggle);
            }
            "next" => {
                app.state::<AppState>().player.send(Cmd::Next);
            }
            "prev" => {
                app.state::<AppState>().player.send(Cmd::Prev);
            }
            "quit" => {
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }
    builder.build(app)?;
    Ok(())
}

#[cfg(target_os = "windows")]
fn apply_glass(window: &WebviewWindow) {
    use window_vibrancy::{apply_acrylic, apply_mica};
    if apply_mica(window, Some(true)).is_err() {
        let _ = apply_acrylic(window, Some((14, 12, 22, 140)));
    }
}

#[cfg(not(target_os = "windows"))]
fn apply_glass(_window: &WebviewWindow) {}
