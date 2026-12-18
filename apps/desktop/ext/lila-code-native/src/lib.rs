//! Native host bridge for Lila Code desktop (`lila-code-native`).
//! Responsibilities:
//! 1. Automatically ensure the local `lila-core` daemon (`lila serve`) is running so users never need two terminals.
//! 2. Open the native OS folder chooser for adding Git repositories.

use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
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
    /// Ensures `lila-core` is listening on `127.0.0.1:<port>`. If not already up, spawns
    /// `lila serve` cleanly in the background and waits briefly for readiness.
    pub fn ensure_core(port: u32, token: String) -> String {
        let addr: SocketAddr = format!("127.0.0.1:{port}")
            .parse()
            .unwrap_or_else(|_| SocketAddr::from(([127, 0, 0, 1], 47910)));

        if TcpStream::connect_timeout(&addr, Duration::from_millis(180)).is_ok() {
            return "running".to_string();
        }

        let Some(bin) = locate_lila_bin() else {
            return "error:未找到 lila 可执行文件，请在仓库根目录运行 `cargo build -p lila-cli`".to_string();
        };

        let mut cmd = Command::new(&bin);
        cmd.args(["serve", "--bind", &format!("127.0.0.1:{port}")])
            .env("LILA_AUTH_TOKEN", &token)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());

        if let Some(repo_root) = locate_repo_root() {
            cmd.current_dir(repo_root);
        }

        if let Err(err) = cmd.spawn() {
            return format!("error:启动 lila-core 失败: {err}");
        }

        let deadline = Instant::now() + Duration::from_secs(4);
        while Instant::now() < deadline {
            if TcpStream::connect_timeout(&addr, Duration::from_millis(150)).is_ok() {
                return "started".to_string();
            }
            std::thread::sleep(Duration::from_millis(120));
        }

        "error:lila-core 启动超时".to_string()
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

    /// Returns the detected workspace root or current working directory.
    pub fn default_repo_path() -> String {
        locate_repo_root()
            .or_else(|| std::env::current_dir().ok())
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|| ".".to_string())
    }
}

fn locate_repo_root() -> Option<PathBuf> {
    let cwd = std::env::current_dir().ok()?;
    for ancestor in cwd.ancestors() {
        if ancestor.join("Cargo.toml").is_file() && ancestor.join("crates").is_dir() {
            return Some(ancestor.to_path_buf());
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
    if let Some(root) = locate_repo_root() {
        for rel in ["target/release/lila", "target/debug/lila"] {
            let candidate = root.join(rel);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    // Check beside current executable
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sibling = dir.join("lila");
            if sibling.is_file() {
                return Some(sibling);
            }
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
