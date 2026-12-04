//! Desktop-side logic for NULL that does not need a window.
//!
//! The desktop app runs the same NULL server as the web setup, bound to
//! 127.0.0.1 on a free port, with a fresh random API token per launch and the
//! vault master key taken from the OS keychain. The webview gets URL + token
//! over Tauri IPC, so the token never appears in a URL, a file or the bundle.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// Origins the bundled webview uses (macOS/Linux and Windows).
pub const DESKTOP_ORIGINS: &str = "tauri://localhost,http://tauri.localhost,https://tauri.localhost";

/// Minimum Node.js major version: the server uses the built-in `node:sqlite`.
pub const MIN_NODE_MAJOR: u32 = 22;

#[derive(Debug)]
pub enum DesktopError {
    Io(std::io::Error),
    Random(String),
    NodeMissing(String),
    NodeTooOld(String),
    Http(String),
    Timeout(&'static str),
}

impl std::fmt::Display for DesktopError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DesktopError::Io(e) => write!(f, "I/O error: {e}"),
            DesktopError::Random(e) => write!(f, "could not generate a random secret: {e}"),
            DesktopError::NodeMissing(e) => write!(f, "Node.js {MIN_NODE_MAJOR}+ is required to run the NULL server and was not found ({e}). Install it from nodejs.org or set NULL_NODE to its path."),
            DesktopError::NodeTooOld(v) => write!(f, "Node.js {MIN_NODE_MAJOR}+ is required to run the NULL server; found {v}."),
            DesktopError::Http(e) => write!(f, "local server request failed: {e}"),
            DesktopError::Timeout(what) => write!(f, "timed out waiting for {what}"),
        }
    }
}
impl std::error::Error for DesktopError {}
impl From<std::io::Error> for DesktopError {
    fn from(e: std::io::Error) -> Self {
        DesktopError::Io(e)
    }
}

/// `bytes` random bytes from the OS CSPRNG, hex encoded.
pub fn random_hex(bytes: usize) -> Result<String, DesktopError> {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).map_err(|e| DesktopError::Random(e.to_string()))?;
    Ok(buf.iter().map(|b| format!("{b:02x}")).collect())
}

/// A free TCP port on loopback. (There is a small race until the server binds it;
/// `wait_healthy` reports a clear error if another process takes it first.)
pub fn free_port() -> Result<u16, DesktopError> {
    Ok(TcpListener::bind(("127.0.0.1", 0))?.local_addr()?.port())
}

/// Parses `node --version` output such as `v22.23.0` into its major version.
pub fn parse_node_major(version: &str) -> Option<u32> {
    version.trim().trim_start_matches('v').split('.').next()?.parse().ok()
}

/// Finds a usable Node.js: `NULL_NODE` if set, otherwise `node` on PATH.
pub fn find_node(override_path: Option<&str>) -> Result<PathBuf, DesktopError> {
    let candidate = PathBuf::from(override_path.filter(|s| !s.is_empty()).unwrap_or("node"));
    let out = Command::new(&candidate)
        .arg("--version")
        .stdin(Stdio::null())
        .output()
        .map_err(|e| DesktopError::NodeMissing(e.to_string()))?;
    let v = String::from_utf8_lossy(&out.stdout).to_string();
    match parse_node_major(&v) {
        Some(m) if m >= MIN_NODE_MAJOR => Ok(candidate),
        Some(_) => Err(DesktopError::NodeTooOld(v.trim().to_string())),
        None => Err(DesktopError::NodeMissing(format!("unexpected version output {v:?}"))),
    }
}

/// Everything needed to start the local NULL server.
#[derive(Debug, Clone)]
pub struct ServerLaunch {
    pub node: PathBuf,
    pub script: PathBuf,
    pub data_dir: PathBuf,
    pub port: u16,
    pub token: String,
    pub master_key: String,
    pub ollama_url: Option<String>,
}

impl ServerLaunch {
    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    /// Environment for the server process. Built explicitly: any `NULL_*` values in
    /// the parent environment are dropped so a stray variable can't widen access
    /// (e.g. add allowed origins) or change where data is written.
    pub fn env(&self) -> HashMap<String, String> {
        let mut env: HashMap<String, String> = std::env::vars().filter(|(k, _)| !k.starts_with("NULL_")).collect();
        env.insert("NULL_HOST".into(), "127.0.0.1".into());
        env.insert("NULL_PORT".into(), self.port.to_string());
        env.insert("NULL_DATA_DIR".into(), self.data_dir.display().to_string());
        env.insert("NULL_API_TOKEN".into(), self.token.clone());
        env.insert("NULL_MASTER_KEY".into(), self.master_key.clone());
        env.insert("NULL_ALLOWED_ORIGINS".into(), DESKTOP_ORIGINS.into());
        env.insert("NULL_MODE".into(), "desktop".into());
        if let Some(u) = &self.ollama_url {
            env.insert("OLLAMA_URL".into(), u.clone());
        }
        env
    }

    pub fn command(&self) -> Command {
        let mut cmd = Command::new(&self.node);
        cmd.arg("--disable-warning=ExperimentalWarning")
            .arg(&self.script)
            .env_clear()
            .envs(self.env())
            .stdin(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        cmd
    }
}

/// Minimal HTTP/1.1 client for the loopback server (no TLS, no redirects).
/// Returns status code and body.
pub fn http_request(port: u16, method: &str, path: &str, token: Option<&str>, timeout: Duration) -> Result<(u16, String), DesktopError> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, timeout)?;
    stream.set_read_timeout(Some(timeout))?;
    stream.set_write_timeout(Some(timeout))?;
    let auth = token.map(|t| format!("authorization: Bearer {t}\r\n")).unwrap_or_default();
    let body = if method == "POST" { "{}" } else { "" };
    let ctype = if body.is_empty() { String::new() } else { "content-type: application/json\r\n".to_string() };
    write!(stream, "{method} {path} HTTP/1.1\r\nhost: 127.0.0.1:{port}\r\n{auth}{ctype}content-length: {}\r\nconnection: close\r\n\r\n{body}", body.len())?;
    let mut raw = Vec::new();
    stream.read_to_end(&mut raw)?;
    let text = String::from_utf8_lossy(&raw);
    let (head, rest) = text.split_once("\r\n\r\n").ok_or_else(|| DesktopError::Http("malformed response".into()))?;
    let status = head
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| DesktopError::Http("missing status".into()))?;
    let chunked = head.lines().any(|l| l.to_ascii_lowercase().starts_with("transfer-encoding:") && l.to_ascii_lowercase().contains("chunked"));
    Ok((status, if chunked { dechunk(rest) } else { rest.to_string() }))
}

fn dechunk(s: &str) -> String {
    let mut out = String::new();
    let mut rest = s;
    while let Some((size, after)) = rest.split_once("\r\n") {
        let Ok(n) = usize::from_str_radix(size.trim(), 16) else { break };
        if n == 0 || after.len() < n {
            break;
        }
        out.push_str(&after[..n]);
        rest = after[n..].trim_start_matches("\r\n");
    }
    out
}

/// Polls `/api/health` until the server answers 200 or `timeout` passes.
pub fn wait_healthy(port: u16, timeout: Duration) -> Result<(), DesktopError> {
    let start = Instant::now();
    while start.elapsed() < timeout {
        if let Ok((200, _)) = http_request(port, "GET", "/api/health", None, Duration::from_millis(500)) {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    Err(DesktopError::Timeout("the local NULL server to start"))
}

/// Triggers the server's emergency stop. Used by the tray / global shortcut so it
/// works even when the webview is unresponsive.
pub fn emergency_stop(port: u16, token: &str) -> Result<(), DesktopError> {
    match http_request(port, "POST", "/api/system/emergency-stop", Some(token), Duration::from_secs(3))? {
        (200, _) => Ok(()),
        (s, b) => Err(DesktopError::Http(format!("emergency stop returned {s}: {b}"))),
    }
}

/// Where the server bundle lives next to the app resources.
pub fn server_script(resource_dir: &Path) -> PathBuf {
    resource_dir.join("server").join("server.mjs")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[test]
    fn tokens_are_random_and_long() {
        let a = random_hex(32).unwrap();
        let b = random_hex(32).unwrap();
        assert_eq!(a.len(), 64);
        assert_ne!(a, b);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn free_port_returns_an_ephemeral_port() {
        // Rebinding the returned port here would race with the parallel tests that also
        // ask the OS for ephemeral ports, so only check what the OS handed out.
        let p = free_port().unwrap();
        assert!(p >= 1024, "ephemeral ports are unprivileged, got {p}");
    }

    #[test]
    fn parses_node_versions() {
        assert_eq!(parse_node_major("v22.23.0\n"), Some(22));
        assert_eq!(parse_node_major("v18.0.0"), Some(18));
        assert_eq!(parse_node_major("garbage"), None);
    }

    #[test]
    fn missing_node_is_reported_clearly() {
        let e = find_node(Some("/definitely/not/node")).unwrap_err();
        assert!(e.to_string().contains("Node.js 22+ is required"));
    }

    fn launch() -> ServerLaunch {
        ServerLaunch {
            node: "node".into(),
            script: "server.mjs".into(),
            data_dir: "/tmp/null".into(),
            port: 4321,
            token: "tok".into(),
            master_key: "mk".into(),
            ollama_url: None,
        }
    }

    #[test]
    fn server_env_is_locked_down() {
        std::env::set_var("NULL_ALLOWED_ORIGINS", "https://evil.example");
        std::env::set_var("NULL_HOST", "0.0.0.0");
        let env = launch().env();
        assert_eq!(env["NULL_ALLOWED_ORIGINS"], DESKTOP_ORIGINS);
        assert_eq!(env["NULL_HOST"], "127.0.0.1");
        assert_eq!(env["NULL_API_TOKEN"], "tok");
        assert_eq!(env["NULL_PORT"], "4321");
        assert!(!env.contains_key("OLLAMA_URL"));
        assert_eq!(launch().url(), "http://127.0.0.1:4321");
    }

    /// Serves one canned response per connection and reports each request it saw.
    fn fake_server(responses: Vec<&'static str>) -> (u16, mpsc::Receiver<String>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            for resp in responses {
                let (mut s, _) = listener.accept().unwrap();
                // Read the whole request (headers + content-length body) before replying;
                // closing with unread bytes makes the OS send RST instead of our response.
                let mut req = Vec::new();
                let mut buf = [0u8; 1024];
                loop {
                    let n = s.read(&mut buf).unwrap();
                    req.extend_from_slice(&buf[..n]);
                    let text = String::from_utf8_lossy(&req).to_string();
                    if let Some((head, body)) = text.split_once("\r\n\r\n") {
                        let len = head
                            .lines()
                            .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap_or(0)))
                            .unwrap_or(0);
                        if body.len() >= len {
                            break;
                        }
                    }
                    if n == 0 {
                        break;
                    }
                }
                tx.send(String::from_utf8_lossy(&req).to_string()).ok();
                s.write_all(resp.as_bytes()).unwrap();
            }
        });
        (port, rx)
    }

    #[test]
    fn http_client_sends_token_and_reads_chunked_bodies() {
        let (port, rx) = fake_server(vec!["HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n"]);
        let (status, body) = http_request(port, "GET", "/x", Some("secret"), Duration::from_secs(2)).unwrap();
        assert_eq!((status, body.as_str()), (200, "hello world"));
        assert!(rx.recv().unwrap().contains("authorization: Bearer secret"));
    }

    #[test]
    fn emergency_stop_posts_with_token_and_surfaces_errors() {
        let (port, rx) = fake_server(vec![
            "HTTP/1.1 200 OK\r\ncontent-length: 15\r\n\r\n{\"halted\":true}",
            "HTTP/1.1 401 Unauthorized\r\ncontent-length: 2\r\n\r\nno",
        ]);
        emergency_stop(port, "tok").unwrap();
        let req = rx.recv().unwrap();
        assert!(req.starts_with("POST /api/system/emergency-stop HTTP/1.1"));
        assert!(req.contains("authorization: Bearer tok"));
        assert!(emergency_stop(port, "bad").unwrap_err().to_string().contains("401"));
    }

    #[test]
    fn wait_healthy_times_out_when_nothing_listens() {
        let port = free_port().unwrap();
        let e = wait_healthy(port, Duration::from_millis(400)).unwrap_err();
        assert!(e.to_string().contains("timed out"));
    }

    #[test]
    fn wait_healthy_succeeds_when_server_answers() {
        let (port, _rx) = fake_server(vec!["HTTP/1.1 200 OK\r\ncontent-length: 11\r\n\r\n{\"ok\":true}"]);
        wait_healthy(port, Duration::from_secs(2)).unwrap();
    }
}
