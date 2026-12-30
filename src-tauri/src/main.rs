#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use mpp_core::config::load_config;
use mpp_core::genres::GenreMap;
use mpp_core::paths::AppPaths;
use mpp_core::store::Store;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--verify-startup") {
        let paths = AppPaths::resolve();
        let ok = Store::open(paths.state_db()).is_ok();
        if ok {
            let _ = std::fs::write(paths.root.join("update-ok.txt"), "ok");
            std::process::exit(0);
        }
        std::process::exit(1);
    }
    if args.iter().any(|a| a == "--smoke-test") {
        let paths = AppPaths::resolve();
        let cfg = load_config(&paths.root);
        let store = match Store::open(paths.state_db()) {
            Ok(s) => s,
            Err(e) => {
                eprintln!("smoke: store error: {}", e);
                std::process::exit(1);
            }
        };
        let genres = GenreMap::load();
        println!(
            "smoke ok: root={} schema={} library={} tracks genres={} genres theme={}",
            paths.root.display(),
            store.schema_version,
            store.query_i64("SELECT COUNT(*) FROM library_tracks"),
            genres.len(),
            cfg.theme
        );
        return;
    }
    musicmap_player_lib::run();
}
