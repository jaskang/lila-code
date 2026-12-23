use std::path::Path;

use anyhow::Result;
use lila_protocol::{GitDiffResponse, RepoFileEntry};
use tokio::process::Command;

pub async fn is_git_repo(repo_path: &Path) -> bool {
    if !repo_path.is_dir() {
        return false;
    }
    if repo_path.join(".git").exists() {
        return true;
    }
    Command::new("git")
        .arg("-C")
        .arg(repo_path)
        .args(["rev-parse", "--is-inside-work-tree"])
        .output()
        .await
        .ok()
        .is_some_and(|o| o.status.success() && String::from_utf8_lossy(&o.stdout).trim() == "true")
}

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

/// Fast bounded file discovery for `@` file references in the Composer.
/// Uses `git ls-files` inside Git repos, or a bounded directory walk otherwise.
pub async fn list_workspace_files(
    root: &Path,
    query: &str,
    limit: usize,
) -> Vec<RepoFileEntry> {
    let q = query.trim().to_lowercase();
    let max_items = limit.clamp(1, 200);
    let mut raw_paths: Vec<String> = Vec::new();

    if is_git_repo(root).await {
        if let Ok(out) = Command::new("git")
            .arg("-C")
            .arg(root)
            .args(["ls-files", "--cached", "--others", "--exclude-standard"])
            .output()
            .await
        {
            if out.status.success() {
                for line in String::from_utf8_lossy(&out.stdout).lines() {
                    let p = line.trim();
                    if !p.is_empty() {
                        raw_paths.push(p.to_string());
                    }
                }
            }
        }
    }

    if raw_paths.is_empty() && root.is_dir() {
        walk_bounded(root, root, &mut raw_paths, 2000, 0);
    }

    raw_paths
        .into_iter()
        .filter(|p| q.is_empty() || p.to_lowercase().contains(&q))
        .take(max_items)
        .map(|path| {
            let (dir, name) = match path.rsplit_once('/') {
                Some((d, n)) => (d.to_string(), n.to_string()),
                None => (String::new(), path.clone()),
            };
            RepoFileEntry { path, name, dir }
        })
        .collect()
}

fn walk_bounded(base: &Path, dir: &Path, out: &mut Vec<String>, cap: usize, depth: usize) {
    if depth > 6 || out.len() >= cap {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in rd.flatten() {
        if out.len() >= cap {
            break;
        }
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if matches!(
            name_str.as_ref(),
            ".git" | "target" | "node_modules" | "dist" | ".DS_Store"
        ) {
            continue;
        }
        let path = entry.path();
        if path.is_dir() {
            walk_bounded(base, &path, out, cap, depth + 1);
        } else if let Ok(rel) = path.strip_prefix(base) {
            out.push(rel.to_string_lossy().replace('\\', "/"));
        }
    }
}
