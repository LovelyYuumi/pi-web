use std::fs;
use std::path::Path;

fn main() {
    // Ensure resource directories exist so `cargo test` succeeds in fresh checkouts
    // before `scripts/stage-server.mjs` populates the bundled Node/server payload.
    for rel in ["resources/server", "resources/node"] {
        let dir = Path::new(rel);
        if !dir.exists() {
            let _ = fs::create_dir_all(dir);
        }
    }
    tauri_build::build()
}
