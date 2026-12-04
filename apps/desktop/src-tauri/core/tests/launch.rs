//! Launches the real NULL server bundle the way the desktop app does.
//! Uses apps/server/dist/server.mjs (or NULL_SERVER_BUNDLE). `pnpm test:desktop` builds it first.

use null_desktop_core::*;
use std::time::Duration;

#[test]
fn launches_real_server_and_stops_it() {
    // Default: the bundle `pnpm --filter @null/server build` writes, relative to this crate.
    let default = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../server/dist/server.mjs");
    let script = std::env::var("NULL_SERVER_BUNDLE").map(std::path::PathBuf::from).unwrap_or(default);
    if !script.exists() {
        // Required in CI (NULL_REQUIRE_SERVER_BUNDLE=1) so a missing build can't pass silently.
        assert!(std::env::var("NULL_REQUIRE_SERVER_BUNDLE").is_err(), "server bundle not found at {}", script.display());
        eprintln!("SKIPPED: server bundle not found at {}. Run `pnpm --filter @null/server build` first.", script.display());
        return;
    }
    let data = std::env::temp_dir().join(format!("null-desktop-test-{}", random_hex(4).unwrap()));
    let launch = ServerLaunch {
        node: find_node(std::env::var("NULL_NODE").ok().as_deref()).expect("node 22+"),
        script,
        data_dir: data.clone(),
        port: free_port().unwrap(),
        token: random_hex(32).unwrap(),
        master_key: random_hex(32).unwrap(),
        ollama_url: Some("http://127.0.0.1:9".into()), // nothing there: server must report it offline, not fake it
    };
    let mut child = launch.command().spawn().expect("spawn server");
    let result = (|| {
        wait_healthy(launch.port, Duration::from_secs(20))?;
        let (status, _) = http_request(launch.port, "GET", "/api/info", None, Duration::from_secs(2))?;
        assert_eq!(status, 401, "API must require the per-launch token");
        let (status, body) = http_request(launch.port, "GET", "/api/info", Some(&launch.token), Duration::from_secs(2))?;
        assert_eq!(status, 200);
        assert!(body.contains("\"NULL\""));
        emergency_stop(launch.port, &launch.token)?;
        let (_, body) = http_request(launch.port, "GET", "/api/info", Some(&launch.token), Duration::from_secs(2))?;
        assert!(body.contains("\"halted\":true"), "info after stop: {body}");
        Ok::<_, DesktopError>(())
    })();
    child.kill().ok();
    child.wait().ok();
    std::fs::remove_dir_all(&data).ok();
    result.unwrap();
}
