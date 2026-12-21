use std::path::Path;

use anyhow::Result;
use lila_protocol::GitDiffResponse;
use tokio::process::Command;

pub async fn current_branch(repo_path: &Path) -> Option<String> {
    let out = Command::new("git")
        .arg("-C")
        .arg(repo_path)
        .args(["rev-parse", "--abbrev-ref", "HEAD"])
        .output()
        .await
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if s.is_empty() { None } else { Some(s) }
}

pub async fn workspace_diff(repo_path: &Path) -> Result<GitDiffResponse> {
    let branch = current_branch(repo_path).await;

    let status_out = Command::new("git")
        .arg("-C")
        .arg(repo_path)
        .args(["status", "--short", "--untracked-files=all"])
        .output()
        .await?;
    if !status_out.status.success() {
        anyhow::bail!("无法读取 Git 工作区")
    }
    let status_short = String::from_utf8_lossy(&status_out.stdout).to_string();

    let diff_out = Command::new("git")
        .arg("-C")
        .arg(repo_path)
        .args(["diff", "HEAD"])
        .output()
        .await?;
    let unified_diff = if diff_out.status.success() {
        String::from_utf8_lossy(&diff_out.stdout).to_string()
    } else {
        // Fallback for unborn HEAD repositories
        let fallback = Command::new("git")
            .arg("-C")
            .arg(repo_path)
            .args(["diff"])
            .output()
            .await?;
        String::from_utf8_lossy(&fallback.stdout).to_string()
    };

    Ok(GitDiffResponse {
        branch,
        status_short,
        unified_diff,
    })
}
