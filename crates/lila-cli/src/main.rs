mod mcp_bridge;

use std::net::SocketAddr;
use std::path::PathBuf;

use anyhow::Result;
use clap::{Parser, Subcommand};
use lila_core::quota::QuotaCollector;
use lila_core::runtime::agy::AgyAcpSession;
use lila_core::runtime::codex::CodexAppServerSession;
use lila_core::runtime::{RuntimeSession, SessionLaunchSpec};
use lila_core::skills::SkillRegistry;
use lila_core::{CoreConfig, CoreService, Store, build_router};
use lila_protocol::{AccessLevel, CreateProjectRequest, CreateTaskRequest, SpawnWorkerRequest};
use tokio::sync::mpsc;
use tracing::info;

#[derive(Parser)]
#[command(name = "lila", about = "lila-code local multi-agent orchestration daemon & CLI")]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Check local agy/codex availability, live quotas, and discovered .agents/skills/
    Doctor {
        #[arg(long)]
        repo: Option<PathBuf>,
    },
    /// Run the lila-core HTTP + WebSocket daemon
    Serve {
        #[arg(long, default_value = "127.0.0.1:47910")]
        bind: SocketAddr,
        #[arg(long)]
        data_dir: Option<PathBuf>,
    },
    /// Stdio MCP server bridging an injected agent session back to lila-core
    McpBridge {
        #[arg(long)]
        core_url: String,
        #[arg(long)]
        task_id: String,
        #[arg(long)]
        worker_id: Option<String>,
        #[arg(long)]
        token: Option<String>,
    },
    /// Verify live native session handshakes against both agy acp and codex app-server
    Smoke {
        #[arg(long, default_value = ".")]
        cwd: PathBuf,
        /// Also start an ephemeral lila-core HTTP server and inject live lila mcp-bridge
        #[arg(long, default_value_t = false)]
        with_mcp: bool,
    },
}

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();

    // Never emit tracing to stdout when running stdio MCP bridge!
    if matches!(cli.command, Commands::McpBridge { .. }) {
        tracing_subscriber::fmt()
            .with_writer(std::io::stderr)
            .with_env_filter(
                tracing_subscriber::EnvFilter::try_from_default_env()
                    .unwrap_or_else(|_| "warn".into()),
            )
            .init();
    } else {
        tracing_subscriber::fmt()
            .with_env_filter(
                tracing_subscriber::EnvFilter::try_from_default_env()
                    .unwrap_or_else(|_| "lila_core=info,lila=info".into()),
            )
            .init();
    }

    let mut cfg = CoreConfig::default();

    match cli.command {
        Commands::McpBridge {
            core_url,
            task_id,
            worker_id,
            token,
        } => {
            let auth_token = token
                .or_else(|| std::env::var("LILA_AUTH_TOKEN").ok())
                .unwrap_or_else(|| cfg.auth_token.clone());
            mcp_bridge::run_mcp_bridge(core_url, auth_token, task_id, worker_id).await?;
        }
        Commands::Doctor { repo } => {
            println!("=== lila-code doctor ===");
            let collector = QuotaCollector::new(cfg.agy_bin.clone(), cfg.codex_bin.clone());
            let snap = collector.collect().await;

            println!(
                "AGY   : available={} plan={:?} error={:?}",
                snap.agy.available, snap.agy.plan_label, snap.agy.error
            );
            for g in &snap.agy.groups {
                for b in &g.buckets {
                    println!(
                        "  - [{}] {} ({}): {:.0}% remaining (resets {:?})",
                        g.name,
                        b.label,
                        b.window,
                        b.remaining_fraction * 100.0,
                        b.reset_time
                    );
                }
            }

            println!(
                "Codex : available={} plan={:?} error={:?}",
                snap.codex.available, snap.codex.plan_label, snap.codex.error
            );
            for g in &snap.codex.groups {
                for b in &g.buckets {
                    println!(
                        "  - [{}] {} ({}): {:.0}% remaining (resets {:?})",
                        g.name,
                        b.label,
                        b.window,
                        b.remaining_fraction * 100.0,
                        b.reset_time
                    );
                }
            }

            let cwd = repo.or_else(|| std::env::current_dir().ok());
            let reg = SkillRegistry::new(cfg.builtin_skills_dir.clone());
            let skills = reg.discover(cwd.as_deref());
            println!("Skills discovered ({}):", skills.len());
            for s in skills {
                println!("  - {} [{:?}] ({})", s.name, s.scope, s.path);
            }
        }
        Commands::Serve { bind, data_dir } => {
            cfg.bind_addr = bind;
            cfg.core_base_url = Some(format!("http://{bind}"));
            if let Some(dir) = data_dir {
                cfg.data_dir = dir;
                cfg.auth_token = lila_core::config::load_or_create_auth_token(&cfg.data_dir);
            }
            let db_path = cfg.data_dir.join("lila-code.db");
            let store = Store::open(&db_path)?;
            let service = CoreService::new(cfg.clone(), store);
            let shutdown_svc = service.clone();
            let app = build_router(service);

            let listener = tokio::net::TcpListener::bind(cfg.bind_addr).await?;
            info!(
                "lila-core listening on http://{} (db: {}, mcp_bridge: {:?})",
                cfg.bind_addr,
                db_path.display(),
                cfg.mcp_bridge_bin
            );
            axum::serve(listener, app)
                .with_graceful_shutdown(async move {
                    shutdown_signal().await;
                    info!("shutdown signal received; terminating active workers...");
                    shutdown_svc.shutdown().await;
                })
                .await?;
        }
        Commands::Smoke { cwd, with_mcp } => {
            let cwd = std::fs::canonicalize(&cwd)?;
            if !with_mcp {
                println!(
                    "=== lila-code M1 live runtime smoke test (cwd: {}) ===",
                    cwd.display()
                );

                let (tx_agy, _rx_agy) = mpsc::unbounded_channel();
                let agy_sess = AgyAcpSession::launch(
                    &cfg.agy_bin,
                    SessionLaunchSpec {
                        cwd: cwd.clone(),
                        model: "gemini-4-neon-high".into(),
                        effort: Some("high".into()),
                        service_tier: None,
                        mode: Some("plan".into()),
                        access_level: AccessLevel::ReadOnly,
                        resume_native_session_id: None,
                        mcp_servers: vec![],
                        developer_instructions: Some("lila-code smoke probe".into()),
                    },
                    tx_agy,
                )
                .await?;
                println!("AGY ACP OK    : session_id={}", agy_sess.native_session_id());
                agy_sess.close().await?;

                let (tx_codex, _rx_codex) = mpsc::unbounded_channel();
                let codex_sess = CodexAppServerSession::launch(
                    &cfg.codex_bin,
                    SessionLaunchSpec {
                        cwd,
                        model: "gpt-6.3-astra".into(),
                        effort: Some("high".into()),
                        service_tier: None,
                        mode: None,
                        access_level: AccessLevel::ReadOnly,
                        resume_native_session_id: None,
                        mcp_servers: vec![],
                        developer_instructions: Some("lila-code smoke probe".into()),
                    },
                    tx_codex,
                )
                .await?;
                println!("Codex App OK  : thread_id={}", codex_sess.native_session_id());
                codex_sess.close().await?;

                println!("M1 dual-runtime handshake smoke test PASSED.");
            } else {
                println!(
                    "=== lila-code M2 live MCP-injected dual-runtime smoke test (cwd: {}) ===",
                    cwd.display()
                );
                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
                let addr = listener.local_addr()?;
                cfg.bind_addr = addr;
                cfg.core_base_url = Some(format!("http://{addr}"));
                let store = Store::open_in_memory()?;
                let service = CoreService::new(cfg.clone(), store);
                let app = build_router(service.clone());
                let server_handle = tokio::spawn(async move {
                    let _ = axum::serve(listener, app).await;
                });

                let proj = service.create_project(CreateProjectRequest {
                    name: Some("smoke-proj".into()),
                    root_path: cwd.to_string_lossy().to_string(),
                    default_lead_profile: None,
                })?;
                let task = service
                    .create_task(CreateTaskRequest {
                        project_id: proj.id,
                        title: "M2 MCP smoke".into(),
                        active_skill: Some("dual-model-arch-flow".into()),
                        goal: Some("Verify dynamic MCP injection into AGY and Codex".into()),
                    })
                    .await?;

                // Spawn both AGY and Codex directly by (runtime, model) with live lila mcp-bridge injected
                let neon = service
                    .spawn_worker(
                        &task.id,
                        SpawnWorkerRequest {
                            profile_id: None,
                            runtime: Some(lila_protocol::RuntimeKind::Agy),
                            provider_id: None,
                            model: Some("gemini-4-neon-high".into()),
                            effort: Some("high".into()),
                            service_tier: None,
                            mode: Some("plan".into()),
                            title: Some("AGY Lead".into()),
                            parent_worker_id: None,
                            access_level: Some(AccessLevel::ReadOnly),
                            resume_native_session_id: None,
                            initial_prompt: None,
                        },
                    )
                    .await?;
                println!(
                    "AGY + Lila MCP OK   : worker_id={} native_session_id={:?}",
                    neon.id, neon.native_session_id
                );

                let astra = service
                    .spawn_worker(
                        &task.id,
                        SpawnWorkerRequest {
                            profile_id: None,
                            runtime: Some(lila_protocol::RuntimeKind::Codex),
                            provider_id: None,
                            model: Some("gpt-6.3-astra".into()),
                            effort: Some("high".into()),
                            service_tier: None,
                            mode: None,
                            title: Some("Codex Reviewer".into()),
                            parent_worker_id: Some(neon.id.clone()),
                            access_level: Some(AccessLevel::ReadOnly),
                            resume_native_session_id: None,
                            initial_prompt: None,
                        },
                    )
                    .await?;
                println!(
                    "Codex + Lila MCP OK : worker_id={} native_session_id={:?}",
                    astra.id, astra.native_session_id
                );

                service.close_worker(&astra.id).await?;
                service.close_worker(&neon.id).await?;
                server_handle.abort();
                println!("M2 MCP-injected dual-runtime smoke test PASSED.");
            }
        }
    }

    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}
