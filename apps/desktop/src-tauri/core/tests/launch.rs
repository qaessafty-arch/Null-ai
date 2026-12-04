//! Launches the real NULL server bundle the way the desktop app does.
//! Runs when NULL_SERVER_BUNDLE points at apps/server/dist/server.mjs
//! (`pnpm --filter @null/server build`); otherwise it is skipped with a note.

use null_desktop_core::*;
use std::time::Duration;

#[test]
fn launches_real_server_and_stops_it() {
    let Ok(script) = std::env::var("NULL_SERVER_BUNDLE") else {
        eprintln!("skipped: set NULL_SERVER_BUNDLE to the built server bundle to run this test");
        return;
    };
    let data = std::env::temp_dir().join(format!("null-desktop-test-{}", random_hex(4).unwrap()));
    let launch = ServerLaunch {
        node: find_node(std::env::var("NULL_NODE").ok().as_deref()).expect("node 22+"),
        script: script.into(),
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
