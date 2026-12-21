use std::sync::Arc;
use std::time::Duration;

use axum::extract::ws::{Message, WebSocket};
use axum::extract::{Path, Query, Request, State, WebSocketUpgrade};
use axum::http::{HeaderValue, Method, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use lila_protocol::{
    CloneSkillRequest, CreateGateRequest, CreateProjectRequest, CreateProviderRequest,
    CreateTaskRequest, McpToolCallRequest, ResolveGateRequest, RuntimePathsRequest,
    SendPromptRequest, SpawnWorkerRequest, UpdateProviderRequest, UpdateTaskRequest,
    UpdateWhiteboardRequest, UpsertProfileRequest, UsageRange, WriteArtifactRequest,
};
use serde::Deserialize;
use serde_json::json;
use tower_http::cors::{AllowOrigin, CorsLayer};

use crate::mcp;
use crate::service::CoreService;

#[derive(Clone)]
struct AppState {
    service: Arc<CoreService>,
}

pub fn build_router(service: Arc<CoreService>) -> Router {
    let state = AppState { service };

    let authed_v1 = Router::new()
        .route("/spaces", get(spaces).post(create_space))
        .route("/spaces/{sid}/search", get(search_public))
        .route("/spaces/{sid}", get(space_snapshot))
        .route("/spaces/{sid}/projects", post(add_space_project))
        .route("/spaces/{sid}/roles", post(save_role))
        .route("/spaces/{sid}/roles/{rid}", delete(delete_role))
        .route(
            "/projects/{pid}/members/{rid}",
            put(join_project).delete(leave_project),
        )
        .route("/profiles", get(list_profiles).post(upsert_profile))
        .route("/profiles/{profile_id}", delete(delete_profile))
        .route("/providers", get(list_providers).post(create_provider))
        .route(
            "/providers/{provider_id}",
            put(update_provider).delete(delete_provider),
        )
        .route("/providers/{provider_id}/test", post(test_provider))
        .route("/local-agents", get(list_local_agents))
        .route(
            "/settings/runtime-paths",
            get(get_runtime_paths).put(update_runtime_paths),
        )
        .route("/usage", get(get_usage))
        .route("/quota", get(get_quota))
        .route("/skills", get(list_skills))
        .route("/skills/{name}", get(read_skill))
        .route("/skills/{name}/clone", post(clone_skill))
        .route("/projects", get(list_projects).post(create_project))
        .route("/projects/{project_id}", delete(delete_project))
        .route("/tasks", get(list_tasks).post(create_task))
        .route(
            "/tasks/{task_id}",
            get(get_task).patch(update_task).delete(delete_task),
        )
        .route(
            "/tasks/{task_id}/chat",
            post(group_message).delete(stop_chat),
        )
        .route("/tasks/{task_id}/transcript", get(get_task_transcript))
        .route("/tasks/{task_id}/whiteboard", put(update_whiteboard))
        .route("/tasks/{task_id}/diff", get(task_git_diff))
        .route(
            "/tasks/{task_id}/workers",
            get(list_workers).post(spawn_worker),
        )
        .route("/workers/{worker_id}/prompt", post(send_worker_prompt))
        .route("/workers/{worker_id}/interrupt", post(interrupt_worker))
        .route("/workers/{worker_id}/close", post(close_worker))
        .route(
            "/tasks/{task_id}/artifacts",
            get(list_artifacts).post(write_artifact),
        )
        .route("/tasks/{task_id}/artifacts/{name}", get(read_artifact))
        .route(
            "/tasks/{task_id}/artifacts/{name}/versions",
            get(list_artifact_versions),
        )
        .route("/tasks/{task_id}/artifacts/{name}/diff", get(diff_artifact))
        .route("/gates", get(list_gates))
        .route("/tasks/{task_id}/gates", post(create_gate))
        .route("/gates/{gate_id}/resolve", post(resolve_gate))
        .route("/mcp/tools", get(list_mcp_tools))
        .route("/mcp/tools/call", post(call_mcp_tool))
        .route("/events", get(list_events))
        .route("/ws", get(ws_events))
        .layer(middleware::from_fn_with_state(state.clone(), bearer_auth));

    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(|origin: &HeaderValue, _| {
            is_allowed_origin(origin)
        }))
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE, header::ACCEPT]);

    Router::new()
        .route("/health", get(health))
        .nest("/v1", authed_v1)
        .layer(cors)
        .with_state(state)
}

fn is_allowed_origin(origin: &HeaderValue) -> bool {
    let Ok(s) = origin.to_str() else {
        return false;
    };
    if s == "null" {
        // Local desktop webviews may send Origin: null
        return true;
    }
    for prefix in [
        "http://127.0.0.1:",
        "http://localhost:",
        "http://[::1]:",
        "https://127.0.0.1:",
        "https://localhost:",
    ] {
        if s.starts_with(prefix) {
            return true;
        }
    }
    if s == "http://127.0.0.1" || s == "http://localhost" {
        return true;
    }
    if let Ok(extra) = std::env::var("LILA_ALLOWED_ORIGINS") {
        return extra.split(',').any(|allowed| allowed.trim() == s);
    }
    false
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

async fn bearer_auth(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Result<Response, StatusCode> {
    let expected = &state.service.config.auth_token;
    if expected.is_empty() {
        return Ok(next.run(req).await);
    }

    let header_ok = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .map(|tok| constant_time_eq(tok.as_bytes(), expected.as_bytes()))
        .unwrap_or(false);

    // Query-string token is only permitted for WebSocket upgrade handshakes
    // (where browser/webview WS APIs cannot always set custom Authorization headers).
    let is_ws_path = req.uri().path().ends_with("/ws");
    let query_ok = is_ws_path
        && req
            .uri()
            .query()
            .map(|q| {
                q.split('&')
                    .filter_map(|pair| pair.strip_prefix("token="))
                    .any(|tok| constant_time_eq(tok.as_bytes(), expected.as_bytes()))
            })
            .unwrap_or(false);

    if header_ok || query_ok {
        Ok(next.run(req).await)
    } else {
        Err(StatusCode::UNAUTHORIZED)
    }
}

fn api_err(status: StatusCode, err: impl ToString) -> (StatusCode, Json<serde_json::Value>) {
    (status, Json(json!({ "error": err.to_string() })))
}

async fn health(State(state): State<AppState>) -> impl IntoResponse {
    match state.service.health().await {
        Ok(h) => (StatusCode::OK, Json(json!(h))),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

fn chat_result<T: serde::Serialize>(result: anyhow::Result<T>) -> Response {
    match result {
        Ok(value) => Json(value).into_response(),
        Err(err) => api_err(StatusCode::BAD_REQUEST, err).into_response(),
    }
}

#[derive(Deserialize)]
struct SpaceSearch {
    q: String,
}

async fn search_public(
    State(s): State<AppState>,
    Path(id): Path<String>,
    Query(query): Query<SpaceSearch>,
) -> Response {
    let result = tokio::task::spawn_blocking(move || s.service.search_public(&id, &query.q)).await;
    chat_result(result.map_err(anyhow::Error::from).and_then(|r| r))
}

async fn group_message(
    State(s): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<lila_protocol::GroupMessage>,
) -> Response {
    chat_result(s.service.group_message(&id, req).await)
}
async fn stop_chat(State(s): State<AppState>, Path(id): Path<String>) -> Response {
    chat_result(s.service.stop_chat(&id).await)
}
async fn spaces(State(s): State<AppState>) -> Response {
    chat_result(s.service.store.spaces())
}

#[derive(Deserialize)]
struct NewSpace {
    name: String,
}

async fn create_space(State(s): State<AppState>, Json(req): Json<NewSpace>) -> Response {
    chat_result(
        s.service
            .space_change(None, s.service.store.create_space(&req.name)),
    )
}
async fn space_snapshot(State(s): State<AppState>, Path(id): Path<String>) -> Response {
    chat_result(s.service.space_snapshot(&id).await)
}
async fn add_space_project(
    State(s): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<lila_protocol::NewProject>,
) -> Response {
    chat_result(
        s.service
            .space_change(Some(&id), s.service.add_space_project(&id, req)),
    )
}
async fn save_role(
    State(s): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<lila_protocol::ChatRole>,
) -> Response {
    chat_result(
        s.service
            .space_change(Some(&id), s.service.store.save_role(&id, req)),
    )
}
async fn delete_role(
    State(s): State<AppState>,
    Path((sid, rid)): Path<(String, String)>,
) -> Response {
    chat_result(
        s.service
            .space_change(Some(&sid), s.service.store.delete_role(&sid, &rid)),
    )
}
async fn join_project(
    State(s): State<AppState>,
    Path((pid, rid)): Path<(String, String)>,
) -> Response {
    chat_result(
        s.service
            .space_change(None, s.service.store.set_member(&pid, &rid, true)),
    )
}
async fn leave_project(
    State(s): State<AppState>,
    Path((pid, rid)): Path<(String, String)>,
) -> Response {
    chat_result(
        s.service
            .space_change(None, s.service.store.set_member(&pid, &rid, false)),
    )
}
async fn list_profiles(State(state): State<AppState>) -> impl IntoResponse {
    Json(state.service.list_profiles().await)
}

async fn upsert_profile(
    State(state): State<AppState>,
    Json(req): Json<UpsertProfileRequest>,
) -> impl IntoResponse {
    match state.service.upsert_profile(req) {
        Ok(p) => (StatusCode::OK, Json(json!(p))),
        Err(e) => api_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn delete_profile(
    State(state): State<AppState>,
    Path(profile_id): Path<String>,
) -> impl IntoResponse {
    match state.service.delete_profile(&profile_id) {
        Ok(()) => (StatusCode::OK, Json(json!({ "deleted": profile_id }))),
        Err(e) => api_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn list_providers(State(state): State<AppState>) -> impl IntoResponse {
    match state.service.list_providers() {
        Ok(list) => (StatusCode::OK, Json(json!(list))),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn create_provider(
    State(state): State<AppState>,
    Json(req): Json<CreateProviderRequest>,
) -> impl IntoResponse {
    match state.service.create_provider(req) {
        Ok(p) => (StatusCode::CREATED, Json(json!(p))),
        Err(e) => api_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn update_provider(
    State(state): State<AppState>,
    Path(provider_id): Path<String>,
    Json(req): Json<UpdateProviderRequest>,
) -> impl IntoResponse {
    match state.service.update_provider(&provider_id, req) {
        Ok(p) => (StatusCode::OK, Json(json!(p))),
        Err(e) => api_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn delete_provider(
    State(state): State<AppState>,
    Path(provider_id): Path<String>,
) -> impl IntoResponse {
    match state.service.delete_provider(&provider_id) {
        Ok(()) => (StatusCode::OK, Json(json!({ "deleted": provider_id }))),
        Err(e) => api_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn test_provider(
    State(state): State<AppState>,
    Path(provider_id): Path<String>,
) -> impl IntoResponse {
    match state.service.test_model_provider(&provider_id).await {
        Ok(res) => (StatusCode::OK, Json(json!(res))),
        Err(e) => api_err(StatusCode::BAD_REQUEST, e),
    }
}

#[derive(Deserialize)]
struct RefreshQuery {
    refresh: Option<bool>,
}

async fn list_local_agents(
    State(state): State<AppState>,
    Query(q): Query<RefreshQuery>,
) -> impl IntoResponse {
    Json(
        state
            .service
            .get_local_agents(q.refresh.unwrap_or(false))
            .await,
    )
}

async fn get_runtime_paths(State(state): State<AppState>) -> impl IntoResponse {
    Json(state.service.get_runtime_paths().await)
}

async fn update_runtime_paths(
    State(state): State<AppState>,
    Json(req): Json<RuntimePathsRequest>,
) -> impl IntoResponse {
    match state.service.update_runtime_paths(req).await {
        Ok(res) => (StatusCode::OK, Json(json!(res))),
        Err(e) => api_err(StatusCode::BAD_REQUEST, e),
    }
}

#[derive(Deserialize)]
struct UsageQuery {
    range: Option<UsageRange>,
}

async fn get_usage(
    State(state): State<AppState>,
    Query(q): Query<UsageQuery>,
) -> impl IntoResponse {
    match state.service.summarize_usage(q.range.unwrap_or_default()) {
        Ok(summary) => (StatusCode::OK, Json(json!(summary))),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize)]
struct QuotaQuery {
    refresh: Option<bool>,
}

async fn get_quota(
    State(state): State<AppState>,
    Query(q): Query<QuotaQuery>,
) -> impl IntoResponse {
    Json(state.service.get_quota(q.refresh.unwrap_or(false)).await)
}

#[derive(Deserialize)]
struct SkillsQuery {
    project_id: Option<String>,
}

async fn list_skills(
    State(state): State<AppState>,
    Query(q): Query<SkillsQuery>,
) -> impl IntoResponse {
    match state.service.list_skills(q.project_id.as_deref()) {
        Ok(list) => (StatusCode::OK, Json(json!(list))),
        Err(e) => api_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn read_skill(
    State(state): State<AppState>,
    Path(name): Path<String>,
    Query(q): Query<SkillsQuery>,
) -> impl IntoResponse {
    match state
        .service
        .read_skill_by_project(q.project_id.as_deref(), &name)
    {
        Ok(Some(res)) => (StatusCode::OK, Json(json!(res))),
        Ok(None) => api_err(StatusCode::NOT_FOUND, "skill not found"),
        Err(e) => api_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn clone_skill(
    State(state): State<AppState>,
    Path(name): Path<String>,
    Json(req): Json<CloneSkillRequest>,
) -> impl IntoResponse {
    match state.service.clone_skill(&name, req) {
        Ok(res) => (StatusCode::OK, Json(json!(res))),
        Err(e) => api_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn list_projects(State(state): State<AppState>) -> impl IntoResponse {
    match state.service.list_projects() {
        Ok(list) => (StatusCode::OK, Json(json!(list))),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn create_project(
    State(state): State<AppState>,
    Json(req): Json<CreateProjectRequest>,
) -> impl IntoResponse {
    match state.service.create_project(req) {
        Ok(proj) => (StatusCode::CREATED, Json(json!(proj))),
        Err(e) => api_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn delete_project(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
) -> impl IntoResponse {
    match state
        .service
        .space_change(None, state.service.delete_project(&project_id).await)
    {
        Ok(()) => (StatusCode::OK, Json(json!({ "deleted": project_id }))),
        Err(e) => api_err(StatusCode::BAD_REQUEST, e),
    }
}

#[derive(Deserialize)]
struct TasksQuery {
    project_id: Option<String>,
}

async fn list_tasks(
    State(state): State<AppState>,
    Query(q): Query<TasksQuery>,
) -> impl IntoResponse {
    match state.service.list_tasks(q.project_id.as_deref()) {
        Ok(list) => (StatusCode::OK, Json(json!(list))),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn create_task(
    State(state): State<AppState>,
    Json(req): Json<CreateTaskRequest>,
) -> impl IntoResponse {
    match state.service.create_task(req).await {
        Ok(task) => (StatusCode::CREATED, Json(json!(task))),
        Err(e) => api_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn get_task(State(state): State<AppState>, Path(task_id): Path<String>) -> impl IntoResponse {
    match state.service.get_task(&task_id) {
        Ok(Some(task)) => (StatusCode::OK, Json(json!(task))),
        Ok(None) => api_err(StatusCode::NOT_FOUND, "task not found"),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn update_task(
    State(state): State<AppState>,
    Path(task_id): Path<String>,
    Json(req): Json<UpdateTaskRequest>,
) -> impl IntoResponse {
    match state.service.update_task(&task_id, req) {
        Ok(task) => (StatusCode::OK, Json(json!(task))),
        Err(e) => api_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn delete_task(
    State(state): State<AppState>,
    Path(task_id): Path<String>,
) -> impl IntoResponse {
    match state
        .service
        .space_change(None, state.service.delete_task(&task_id).await)
    {
        Ok(()) => (StatusCode::OK, Json(json!({ "deleted": task_id }))),
        Err(e) => api_err(StatusCode::BAD_REQUEST, e),
    }
}

#[derive(Deserialize)]
struct TranscriptQuery {
    worker_id: Option<String>,
}

async fn get_task_transcript(
    State(state): State<AppState>,
    Path(task_id): Path<String>,
    Query(q): Query<TranscriptQuery>,
) -> impl IntoResponse {
    match state
        .service
        .list_task_transcript(&task_id, q.worker_id.as_deref())
    {
        Ok(entries) => (StatusCode::OK, Json(json!(entries))),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn update_whiteboard(
    State(state): State<AppState>,
    Path(task_id): Path<String>,
    Json(req): Json<UpdateWhiteboardRequest>,
) -> impl IntoResponse {
    match state.service.update_whiteboard(&task_id, req.whiteboard) {
        Ok(task) => (StatusCode::OK, Json(json!(task))),
        Err(e) => api_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn task_git_diff(
    State(state): State<AppState>,
    Path(task_id): Path<String>,
) -> impl IntoResponse {
    match state.service.task_git_diff(&task_id).await {
        Ok(diff) => (StatusCode::OK, Json(json!(diff))),
        Err(e) => api_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn list_workers(
    State(state): State<AppState>,
    Path(task_id): Path<String>,
) -> impl IntoResponse {
    match state.service.list_workers(&task_id) {
        Ok(list) => (StatusCode::OK, Json(json!(list))),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn spawn_worker(
    State(state): State<AppState>,
    Path(task_id): Path<String>,
    Json(req): Json<SpawnWorkerRequest>,
) -> impl IntoResponse {
    match state.service.spawn_worker(&task_id, req).await {
        Ok(worker) => (StatusCode::CREATED, Json(json!(worker))),
        Err(e) => api_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn send_worker_prompt(
    State(state): State<AppState>,
    Path(worker_id): Path<String>,
    Json(req): Json<SendPromptRequest>,
) -> impl IntoResponse {
    let overrides = crate::runtime::PromptOverrides {
        model: req.model,
        effort: req.effort,
        service_tier: req.service_tier,
    };
    match state
        .service
        .send_worker_prompt_with_overrides(
            &worker_id,
            &req.prompt,
            req.steer.unwrap_or(false),
            overrides,
        )
        .await
    {
        Ok(()) => (StatusCode::ACCEPTED, Json(json!({ "status": "accepted" }))),
        Err(e) => api_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn interrupt_worker(
    State(state): State<AppState>,
    Path(worker_id): Path<String>,
) -> impl IntoResponse {
    match state.service.interrupt_worker(&worker_id).await {
        Ok(()) => (StatusCode::OK, Json(json!({ "status": "interrupted" }))),
        Err(e) => api_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn close_worker(
    State(state): State<AppState>,
    Path(worker_id): Path<String>,
) -> impl IntoResponse {
    match state.service.close_worker(&worker_id).await {
        Ok(()) => (StatusCode::OK, Json(json!({ "status": "closed" }))),
        Err(e) => api_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn list_artifacts(
    State(state): State<AppState>,
    Path(task_id): Path<String>,
) -> impl IntoResponse {
    match state.service.list_artifacts(&task_id) {
        Ok(list) => (StatusCode::OK, Json(json!(list))),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize)]
struct EditQuery {
    base: Option<i64>,
}

async fn write_artifact(
    State(state): State<AppState>,
    Path(task_id): Path<String>,
    Query(query): Query<EditQuery>,
    Json(req): Json<WriteArtifactRequest>,
) -> impl IntoResponse {
    match state.service.write_artifact_from(&task_id, req, query.base) {
        Ok((summary, version)) => (
            StatusCode::CREATED,
            Json(json!({ "summary": summary, "version": version })),
        ),
        Err(e) => api_err(StatusCode::BAD_REQUEST, e),
    }
}

#[derive(Deserialize)]
struct ArtifactVersionQuery {
    version: Option<i64>,
}

async fn read_artifact(
    State(state): State<AppState>,
    Path((task_id, name)): Path<(String, String)>,
    Query(q): Query<ArtifactVersionQuery>,
) -> impl IntoResponse {
    match state.service.read_artifact(&task_id, &name, q.version) {
        Ok(Some(v)) => (StatusCode::OK, Json(json!(v))),
        Ok(None) => api_err(StatusCode::NOT_FOUND, "artifact not found"),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn list_artifact_versions(
    State(state): State<AppState>,
    Path((task_id, name)): Path<(String, String)>,
) -> impl IntoResponse {
    match state.service.list_artifact_versions(&task_id, &name) {
        Ok(list) => (StatusCode::OK, Json(json!(list))),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize)]
struct ArtifactDiffQuery {
    from: i64,
    to: i64,
}

async fn diff_artifact(
    State(state): State<AppState>,
    Path((task_id, name)): Path<(String, String)>,
    Query(q): Query<ArtifactDiffQuery>,
) -> impl IntoResponse {
    match state.service.diff_artifact(&task_id, &name, q.from, q.to) {
        Ok(diff) => (StatusCode::OK, Json(json!(diff))),
        Err(e) => api_err(StatusCode::BAD_REQUEST, e),
    }
}

#[derive(Deserialize)]
struct GatesQuery {
    task_id: Option<String>,
    pending_only: Option<bool>,
}

async fn list_gates(
    State(state): State<AppState>,
    Query(q): Query<GatesQuery>,
) -> impl IntoResponse {
    match state
        .service
        .list_gates(q.task_id.as_deref(), q.pending_only.unwrap_or(false))
    {
        Ok(list) => (StatusCode::OK, Json(json!(list))),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn create_gate(
    State(state): State<AppState>,
    Path(task_id): Path<String>,
    Json(req): Json<CreateGateRequest>,
) -> impl IntoResponse {
    match state.service.create_human_gate(&task_id, req) {
        Ok(gate) => (StatusCode::CREATED, Json(json!(gate))),
        Err(e) => api_err(StatusCode::BAD_REQUEST, e),
    }
}

async fn resolve_gate(
    State(state): State<AppState>,
    Path(gate_id): Path<String>,
    Json(req): Json<ResolveGateRequest>,
) -> impl IntoResponse {
    match state.service.resolve_gate(&gate_id, req).await {
        Ok(gate) => (StatusCode::OK, Json(json!(gate))),
        Err(e) => api_err(StatusCode::CONFLICT, e),
    }
}

async fn list_mcp_tools() -> impl IntoResponse {
    Json(json!({ "tools": mcp::list_tool_definitions() }))
}

async fn call_mcp_tool(
    State(state): State<AppState>,
    Json(req): Json<McpToolCallRequest>,
) -> impl IntoResponse {
    let resp = mcp::execute_tool_call(&state.service, req).await;
    (StatusCode::OK, Json(json!(resp)))
}

#[derive(Deserialize)]
struct EventsQuery {
    after_seq: Option<i64>,
    task_id: Option<String>,
    limit: Option<usize>,
}

async fn list_events(
    State(state): State<AppState>,
    Query(q): Query<EventsQuery>,
) -> impl IntoResponse {
    match state.service.list_events_after(
        q.after_seq.unwrap_or(0),
        q.task_id.as_deref(),
        q.limit.unwrap_or(200).min(1000),
    ) {
        Ok(list) => (StatusCode::OK, Json(json!(list))),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize)]
struct WsQuery {
    after_seq: Option<i64>,
    task_id: Option<String>,
}

async fn ws_events(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
    Query(q): Query<WsQuery>,
) -> Response {
    ws.on_upgrade(move |socket| {
        handle_ws(socket, state.service, q.after_seq.unwrap_or(0), q.task_id)
    })
}

async fn replay_persisted_events(
    sink: &mut futures_util::stream::SplitSink<WebSocket, Message>,
    service: &Arc<CoreService>,
    last_sent_seq: &mut i64,
    task_filter: Option<&str>,
) -> bool {
    const BATCH: usize = 500;
    loop {
        let Ok(backlog) = service.list_events_after(*last_sent_seq, task_filter, BATCH) else {
            return true;
        };
        if backlog.is_empty() {
            return true;
        }
        let count = backlog.len();
        for ev in backlog {
            if ev.seq <= *last_sent_seq {
                continue;
            }
            *last_sent_seq = ev.seq;
            if let Ok(text) = serde_json::to_string(&ev) {
                if sink.send(Message::Text(text.into())).await.is_err() {
                    return false;
                }
            }
        }
        if count < BATCH {
            return true;
        }
    }
}

async fn handle_ws(
    socket: WebSocket,
    service: Arc<CoreService>,
    after_seq: i64,
    task_filter: Option<String>,
) {
    let (mut sink, mut stream) = socket.split();
    let mut rx = service.subscribe_events();
    let mut last_sent_seq = after_seq;

    // 1. Paginated catch-up of all missed persisted events (never truncates at 500)
    if !replay_persisted_events(
        &mut sink,
        &service,
        &mut last_sent_seq,
        task_filter.as_deref(),
    )
    .await
    {
        return;
    }

    let mut ping_interval = tokio::time::interval(Duration::from_secs(30));
    ping_interval.tick().await;

    // 2. Stream live events deduplicated by monotonic seq, recovering cleanly on lag
    loop {
        tokio::select! {
            recv = rx.recv() => {
                match recv {
                    Ok(ev) => {
                        if ev.seq <= last_sent_seq {
                            continue;
                        }
                        if let Some(ref tid) = task_filter {
                            if ev.task_id.as_deref() != Some(tid.as_str()) {
                                continue;
                            }
                        }
                        last_sent_seq = ev.seq;
                        if let Ok(text) = serde_json::to_string(&ev) {
                            if sink.send(Message::Text(text.into())).await.is_err() {
                                break;
                            }
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                        if !replay_persisted_events(&mut sink, &service, &mut last_sent_seq, task_filter.as_deref()).await {
                            break;
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
            _ = ping_interval.tick() => {
                if sink.send(Message::Ping(Vec::new().into())).await.is_err() {
                    break;
                }
            }
            inbound = stream.next() => {
                match inbound {
                    Some(Ok(Message::Ping(p))) => {
                        let _ = sink.send(Message::Pong(p)).await;
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    _ => {}
                }
            }
        }
    }
}
