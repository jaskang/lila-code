//! Native host bridge for Lila Code desktop (`lila-code-native`).
//! Responsibilities:
//! 1. Manage the per-machine random auth token (`<data_dir>/auth.token`, mode `0600`).
//! 2. Automatically ensure the local `lila-core` daemon (`lila serve`) is running and healthy.
//! 3. Open native OS folder chooser and IDE/Finder shortcuts.

use std::fs::OpenOptions;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use nsh_core::prelude::*;

#[native_module("lila-code-native")]
fn native(registry: &mut Registry) {
    registry.module::<LilaHost>();
}

/// Host OS helpers exposed to TSX (`import { LilaHost } from "lila-code-native"`).
#[module]
pub struct LilaHost;

#[module]
impl LilaHost {
    /// Returns the per-machine auth token (`LILA_AUTH_TOKEN` or `<data_dir>/auth.token`).
    /// Automatically generates a random 256-bit token with `0600` permissions if absent.
    pub fn get_auth_token() -> String {
        if let Ok(env_tok) = std::env::var("LILA_AUTH_TOKEN") {
            let trimmed = env_tok.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }

        let data_dir = resolve_data_dir();
        let token_path = data_dir.join("auth.token");
        if let Ok(existing) = std::fs::read_to_string(&token_path) {
            let trimmed = existing.trim();
            if trimmed.len() >= 16 {
                return trimmed.to_string();
            }
        }

        let generated = generate_random_token();
        if std::fs::create_dir_all(&data_dir).is_ok() {
            if std::fs::write(&token_path, format!("{generated}\n")).is_ok() {
                restrict_permissions(&token_path);
            }
        }
        generated
    }

    /// Ensures `lila-core` is listening, healthy, and authenticated on `127.0.0.1:<port>`.
    /// If a stale daemon is running with an outdated token, automatically restarts it cleanly.
    pub fn ensure_core(port: u32, token: String) -> String {
        let addr: SocketAddr = format!("127.0.0.1:{port}")
            .parse()
            .unwrap_or_else(|_| SocketAddr::from(([127, 0, 0, 1], 47910)));

        match probe_core_status(addr, &token) {
            CoreProbe::Ready => return "running".to_string(),
            CoreProbe::Stale => {
                // An older `lila serve` process is occupying the port with a stale token or API.
                stop_stale_lila_daemon(port);
                let wait_deadline = Instant::now() + Duration::from_secs(2);
                while Instant::now() < wait_deadline {
                    if matches!(probe_core_status(addr, &token), CoreProbe::Down) {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(100));
                }
            }
            CoreProbe::Down => {}
        }

        let Some(bin) = locate_lila_bin() else {
            return "error:未找到 lila 可执行文件，请在仓库根目录运行 `cargo build -p lila-cli`"
                .to_string();
        };

        let data_dir = resolve_data_dir();
        let _ = std::fs::create_dir_all(&data_dir);
        let log_path = data_dir.join("lila-core.log");

        let (stdout_cfg, stderr_cfg) = match OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
        {
            Ok(file) => {
                restrict_permissions(&log_path);
                let err_file = file
                    .try_clone()
                    .map(Stdio::from)
                    .unwrap_or_else(|_| Stdio::null());
                (Stdio::from(file), err_file)
            }
            Err(_) => (Stdio::null(), Stdio::null()),
        };

        let mut cmd = Command::new(&bin);
        cmd.args(["serve", "--bind", &format!("127.0.0.1:{port}")])
            .env("LILA_AUTH_TOKEN", &token)
            .stdin(Stdio::null())
            .stdout(stdout_cfg)
            .stderr(stderr_cfg);

        if let Some(bundled_skills) = locate_bundled_skills_dir() {
            cmd.env("LILA_SKILLS_DIR", bundled_skills);
        }

        if let Some(repo_root) = locate_repo_root() {
            cmd.current_dir(repo_root);
        }

        if let Err(err) = cmd.spawn() {
            return format!("error:启动 lila-core 失败: {err}");
        }

        let deadline = Instant::now() + Duration::from_secs(6);
        while Instant::now() < deadline {
            if matches!(probe_core_status(addr, &token), CoreProbe::Ready) {
                return "started".to_string();
            }
            std::thread::sleep(Duration::from_millis(120));
        }

        format!(
            "error:lila-core 启动超时（请查看日志 {}）",
            log_path.display()
        )
    }

    /// Opens the native macOS directory picker dialog and returns the selected POSIX path (or empty string if cancelled).
    pub fn pick_folder() -> String {
        #[cfg(target_os = "macos")]
        {
            let out = Command::new("osascript")
                .args([
                    "-e",
                    "POSIX path of (choose folder with prompt \"选择要关联的代码仓库目录\")",
                ])
                .output();
            if let Ok(output) = out {
                if output.status.success() {
                    return String::from_utf8_lossy(&output.stdout)
                        .trim()
                        .trim_end_matches('/')
                        .to_string();
                }
            }
            String::new()
        }
        #[cfg(not(target_os = "macos"))]
        {
            String::new()
        }
    }

    /// Opens the given repository path in the user's preferred IDE (Zed / Cursor / VS Code) or Finder.
    pub fn open_in_ide(path: String) -> String {
        let trimmed = path.trim();
        if trimmed.is_empty() || !Path::new(trimmed).exists() {
            return "error:目录不存在".to_string();
        }
        #[cfg(target_os = "macos")]
        {
            for app in ["Zed", "Cursor", "Visual Studio Code"] {
                if let Ok(status) = Command::new("open").args(["-a", app, trimmed]).status() {
                    if status.success() {
                        return format!("opened:{app}");
                    }
                }
            }
            if let Ok(status) = Command::new("open").arg(trimmed).status() {
                if status.success() {
                    return "opened:Finder".to_string();
                }
            }
            "error:无法打开目录".to_string()
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = trimmed;
            "error:暂仅支持 macOS".to_string()
        }
    }

    /// Returns the detected workspace root or current working directory.
    pub fn default_repo_path() -> String {
        locate_repo_root()
            .or_else(|| std::env::current_dir().ok())
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|| ".".to_string())
    }
}

enum CoreProbe {
    Ready,
    Stale,
    Down,
}

fn probe_core_status(addr: SocketAddr, token: &str) -> CoreProbe {
    let Some(health_code) = http_get_status(addr, "/health", None) else {
        return CoreProbe::Down;
    };
    if health_code != 200 {
        return CoreProbe::Down;
    }
    match http_get_status(addr, "/v1/workspace", Some(token)) {
        Some(200) => CoreProbe::Ready,
        Some(401 | 404) => CoreProbe::Stale,
        _ => CoreProbe::Down,
    }
}

fn http_get_status(addr: SocketAddr, path: &str, bearer_token: Option<&str>) -> Option<u16> {
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(200)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(400)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(200)));
    let auth_header = match bearer_token {
        Some(tok) if !tok.is_empty() => format!("Authorization: Bearer {tok}\r\n"),
        _ => String::new(),
    };
    let req = format!(
        "GET {path} HTTP/1.1\r\nHost: {addr}\r\n{auth_header}Connection: close\r\n\r\n"
    );
    stream.write_all(req.as_bytes()).ok()?;
    let mut buf = [0u8; 256];
    let n = stream.read(&mut buf).ok()?;
    let head = String::from_utf8_lossy(&buf[..n]);
    let status_line = head.lines().next()?;
    status_line.split_whitespace().nth(1)?.parse::<u16>().ok()
}

fn stop_stale_lila_daemon(port: u32) {
    #[cfg(unix)]
    {
        let pattern = format!("lila serve --bind 127.0.0.1:{port}");
        let _ = Command::new("pkill").args(["-TERM", "-f", &pattern]).status();
    }
    #[cfg(not(unix))]
    {
        let _ = port;
    }
}

fn resolve_data_dir() -> PathBuf {
    #[cfg(target_os = "macos")]
    if let Ok(home) = std::env::var("HOME") {
        return PathBuf::from(home)
            .join("Library")
            .join("Application Support")
            .join("lila-code");
    }
    #[cfg(not(target_os = "macos"))]
    if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
        return PathBuf::from(xdg).join("lila-code");
    }
    if let Ok(home) = std::env::var("HOME") {
        return PathBuf::from(home)
            .join(".local")
            .join("share")
            .join("lila-code");
    }
    PathBuf::from(".lila-dev").join("lila-code")
}

fn generate_random_token() -> String {
    let mut bytes = [0u8; 32];
    let mut filled = false;
    #[cfg(unix)]
    if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
        if f.read_exact(&mut bytes).is_ok() {
            filled = true;
        }
    }
    if !filled {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let pid = std::process::id() as u128;
        let seed = nanos ^ (pid << 64);
        for (i, b) in bytes.iter_mut().enumerate() {
            *b = ((seed >> ((i % 16) * 8)) as u8) ^ (i as u8).wrapping_mul(31);
        }
    }
    let mut hex = String::with_capacity(69);
    hex.push_str("lila_");
    for b in bytes {
        hex.push_str(&format!("{b:02x}"));
    }
    hex
}

#[cfg(unix)]
fn restrict_permissions(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
fn restrict_permissions(_path: &Path) {}

fn locate_repo_root() -> Option<PathBuf> {
    let cwd = std::env::current_dir().ok()?;
    for ancestor in cwd.ancestors() {
        if ancestor.join("Cargo.toml").is_file() && ancestor.join("crates").is_dir() {
            return Some(ancestor.to_path_buf());
        }
    }
    None
}

fn locate_bundled_skills_dir() -> Option<PathBuf> {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(macos_dir) = exe.parent() {
            // Packaged macOS bundle: Lila Code.app/Contents/MacOS/<bin> -> ../Resources/skills
            let res_skills = macos_dir
                .parent()
                .map(|contents| contents.join("Resources").join("skills"));
            if let Some(p) = res_skills {
                if p.is_dir() {
                    return Some(p);
                }
            }
            let sibling_skills = macos_dir.join("skills");
            if sibling_skills.is_dir() {
                return Some(sibling_skills);
            }
        }
    }
    None
}

fn locate_lila_bin() -> Option<PathBuf> {
    if let Ok(env_bin) = std::env::var("LILA_BIN") {
        let p = PathBuf::from(env_bin);
        if p.is_file() {
            return Some(p);
        }
    }
    // Check inside packaged macOS .app bundle first (Contents/Resources/lila or sibling)
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            if let Some(contents) = dir.parent() {
                let res_bin = contents.join("Resources").join("lila");
                if res_bin.is_file() {
                    return Some(res_bin);
                }
            }
            let sibling = dir.join("lila");
            if sibling.is_file() {
                return Some(sibling);
            }
        }
    }
    if let Some(root) = locate_repo_root() {
        let mut candidates: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();
        for rel in ["target/release/lila", "target/debug/lila"] {
            let candidate = root.join(rel);
            if candidate.is_file() {
                let mtime = std::fs::metadata(&candidate)
                    .and_then(|m| m.modified())
                    .unwrap_or(std::time::UNIX_EPOCH);
                candidates.push((mtime, candidate));
            }
        }
        candidates.sort_by(|a, b| b.0.cmp(&a.0));
        if let Some((_, newest)) = candidates.into_iter().next() {
            return Some(newest);
        }
    }
    // Fallback to PATH lookup
    let which = Command::new("which").arg("lila").output().ok()?;
    if which.status.success() {
        let s = String::from_utf8_lossy(&which.stdout).trim().to_string();
        if !s.is_empty() {
            return Some(PathBuf::from(s));
        }
    }
    None
}
