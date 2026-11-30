//! The HTTP API of `ide`, served under `/ext/ide/`: the versioned contract
//! `/ext/ide/v1/…`, the UI bundle and its icon. Every route of a Run takes its
//! id in the path and paths relative to its worktree.
//!
//! - `GET /v1/runs/{run}`: `{run, branch, writable, read_only_reason,
//!   author}`, the write decided as the write routes decide it, `author` the
//!   `{name, email}` a Commit IDE of the caller is signed with;
//! - `GET /v1/runs/{run}/tree?path=<dir>&ignored=<bool>`: the entries of one
//!   folder (the worktree itself without `path`), a [`Listing`](crate::workspace::Listing);
//! - `GET /v1/runs/{run}/file?path=<file>`: a [`FileContent`](crate::workspace::FileContent);
//! - `PUT /v1/runs/{run}/file` `{path, content, fingerprint, force}`: the save,
//!   guarded by the Empreinte read (ADR-0003); the file as now on disk;
//! - `POST /v1/runs/{run}/entries` `{path, kind: "file"|"dir"}`: a creation
//!   (201, the [`Entry`](crate::workspace::Entry));
//! - `POST /v1/runs/{run}/entries/rename` `{from, to}`: the entry renamed;
//! - `DELETE /v1/runs/{run}/entries?path=<path>`: a deletion (204);
//! - `GET /v1/runs/{run}/files?q=<name>`: the files found by name (Ctrl+P), a
//!   [`NameResults`](crate::search::NameResults);
//! - `GET /v1/runs/{run}/search?q=<text>&case=<bool>&regex=<bool>`: the lines
//!   that hold a text, a [`TextResults`](crate::search::TextResults);
//! - `GET /v1/runs/{run}/status`: the changed files and their marker, a
//!   [`Status`](crate::git::Status);
//! - `POST /v1/runs/{run}/commit` `{paths, message}`: a Commit IDE of the
//!   checked paths alone (ADR-0002), a [`Committed`](crate::git::Committed).
//! - `GET /v1/runs/{run}/live?ignored=<bool>` (WebSocket): the page's
//!   presence on the worktree, which keeps its watcher going (`live`); the
//!   page says `{"ignored": <bool>}` when its toggle changes. Nothing comes
//!   down this socket but pings: the changes go out on `/ws`, guarded by the
//!   read of the Run.
//!
//! Every write asks the one decision point [`access::decide_write`] first.
//!
//! Errors: `{"error": <slug>, "message"}` with `invalid` (400), `path_refused`
//! (403: out of the worktree, `.git`), `not_found` (404), `exists` (409),
//! `conflict` (409, with the Empreinte on disk now, `null` when the file is
//! gone), `locked` (409: git busy, an agent writes in the repository; nothing
//! was committed, try again), `not_editable` (422: binary, over 1 Mo,
//! ignored), `internal` (500);
//! a refusal of the Host is the core's, 403 `{"error": "operation_refused",
//! "message", "reason", "sentence"}`, before anything is read.

use std::sync::Arc;

use std::time::Duration;

use pdo_extension_api::axum::extract::rejection::{JsonRejection, QueryRejection};
use pdo_extension_api::axum::extract::ws::rejection::WebSocketUpgradeRejection;
use pdo_extension_api::axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use pdo_extension_api::axum::extract::{Path, Query, State};
use pdo_extension_api::axum::http::StatusCode;
use pdo_extension_api::axum::response::{IntoResponse, Response};
use pdo_extension_api::axum::routing::{get, post};
use pdo_extension_api::axum::{Extension, Json, Router};
use pdo_extension_api::serde_json::json;
use pdo_extension_api::{Actor, Host};
use serde::Deserialize;

use crate::access::{self, Refused};
use crate::git::{self, CommitError};
use crate::live::{Lease, Watchers};
use crate::path_guard::{PathError, SafePath, Worktree};
use crate::search;
use crate::ui;
use crate::workspace::{self, NewKind, ReadError, Save, WriteError};

/// The versions of the API this router serves.
pub const VERSIONS: &[&str] = &["v1"];

/// What the routes share: the core's Host, the watchers of the worktrees.
pub struct Api {
    host: Arc<dyn Host>,
    watchers: Watchers,
}

/// How often the live socket pings the page (a proxy drops a silent socket).
const LIVE_PING: Duration = Duration::from_secs(20);

/// The router of `ide`, to nest under `/ext/ide` (the core does).
pub fn router(host: Arc<dyn Host>) -> Router {
    let watchers = Watchers::new(host.clone());
    router_with(host, watchers)
}

/// The router of `ide`, its worktrees watched by `watchers`.
pub fn router_with(host: Arc<dyn Host>, watchers: Watchers) -> Router {
    Router::new()
        .route("/", get(home))
        .route(ui::FILES_PATH, get(ui::file))
        .route(ui::ICON_PATH, get(ui::icon))
        .route("/v1/runs/{run}", get(run))
        .route("/v1/runs/{run}/tree", get(tree))
        .route("/v1/runs/{run}/file", get(file).put(save))
        .route("/v1/runs/{run}/entries", post(create).delete(delete))
        .route("/v1/runs/{run}/entries/rename", post(rename))
        .route("/v1/runs/{run}/files", get(files))
        .route("/v1/runs/{run}/search", get(search))
        .route("/v1/runs/{run}/status", get(status))
        .route("/v1/runs/{run}/commit", post(commit))
        .route("/v1/runs/{run}/live", get(live))
        .with_state(Arc::new(Api { host, watchers }))
}

/// The Actor of a request, as the core identified it; the local operator
/// when nothing is said (a router called outside the core).
type Caller = Option<Extension<Actor>>;

fn actor(caller: Caller) -> Actor {
    caller.map_or(Actor::LocalOperator, |Extension(actor)| actor)
}

/// An error, as the API answers it.
#[derive(Debug)]
pub enum ApiError {
    Refused(Refused),
    Path(PathError),
    Invalid(String),
    Conflict(Option<String>),
    NotEditable(String),
    Locked(String),
    Internal(String),
}

impl From<CommitError> for ApiError {
    fn from(error: CommitError) -> Self {
        match error {
            CommitError::Invalid(message) => ApiError::Invalid(message),
            CommitError::Path(error) => ApiError::Path(error),
            CommitError::Locked(message) => ApiError::Locked(message),
            CommitError::Git(message) => ApiError::Internal(message),
        }
    }
}

impl From<WriteError> for ApiError {
    fn from(error: WriteError) -> Self {
        match error {
            WriteError::Path(error) => ApiError::Path(error),
            WriteError::WrongKind(message) => ApiError::Invalid(message.to_string()),
            WriteError::Invalid(message) => ApiError::Invalid(message),
            WriteError::Conflict { fingerprint } => ApiError::Conflict(fingerprint),
            WriteError::NotEditable(message) => ApiError::NotEditable(message.to_string()),
            WriteError::Io(error) if error.kind() == std::io::ErrorKind::NotFound => {
                ApiError::Path(PathError::NotFound)
            }
            WriteError::Io(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                ApiError::Path(PathError::Exists)
            }
            WriteError::Io(error) => ApiError::Internal(error.to_string()),
        }
    }
}

impl From<JsonRejection> for ApiError {
    fn from(rejection: JsonRejection) -> Self {
        ApiError::Invalid(rejection.body_text())
    }
}

impl From<Refused> for ApiError {
    fn from(refused: Refused) -> Self {
        ApiError::Refused(refused)
    }
}

impl From<PathError> for ApiError {
    fn from(error: PathError) -> Self {
        ApiError::Path(error)
    }
}

impl From<ReadError> for ApiError {
    fn from(error: ReadError) -> Self {
        match error {
            ReadError::WrongKind(message) => ApiError::Invalid(message.to_string()),
            ReadError::Invalid(message) => ApiError::Invalid(message),
            ReadError::Io(error) if error.kind() == std::io::ErrorKind::NotFound => {
                ApiError::Path(PathError::NotFound)
            }
            ReadError::Io(error) => ApiError::Internal(error.to_string()),
        }
    }
}

impl From<QueryRejection> for ApiError {
    fn from(rejection: QueryRejection) -> Self {
        ApiError::Invalid(rejection.body_text())
    }
}

fn error(status: StatusCode, slug: &str, message: impl Into<String>) -> Response {
    (
        status,
        Json(json!({ "error": slug, "message": message.into() })),
    )
        .into_response()
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        match self {
            ApiError::Refused(Refused::Denied(denied)) => denied.into_response(),
            ApiError::Refused(Refused::UnknownRun) => {
                error(StatusCode::NOT_FOUND, "not_found", "no such Run")
            }
            ApiError::Path(PathError::NotFound) => error(
                StatusCode::NOT_FOUND,
                "not_found",
                "nothing at this path in the worktree",
            ),
            ApiError::Path(PathError::Refused(refusal)) => {
                error(StatusCode::FORBIDDEN, "path_refused", refusal.to_string())
            }
            ApiError::Path(PathError::Exists) => error(
                StatusCode::CONFLICT,
                "exists",
                "something is already at this path in the worktree",
            ),
            ApiError::Path(PathError::NotAFolder) => error(
                StatusCode::BAD_REQUEST,
                "invalid",
                "nothing can be created or removed at this path",
            ),
            ApiError::Invalid(message) => error(StatusCode::BAD_REQUEST, "invalid", message),
            ApiError::Conflict(fingerprint) => (
                StatusCode::CONFLICT,
                Json(json!({
                    "error": "conflict",
                    "message": "the file changed on disk since it was read",
                    "fingerprint": fingerprint,
                })),
            )
                .into_response(),
            ApiError::NotEditable(message) => {
                error(StatusCode::UNPROCESSABLE_ENTITY, "not_editable", message)
            }
            ApiError::Locked(message) => error(StatusCode::CONFLICT, "locked", message),
            ApiError::Internal(message) => {
                error(StatusCode::INTERNAL_SERVER_ERROR, "internal", message)
            }
        }
    }
}

type Answer = Result<Response, ApiError>;

/// `/ext/ide`: which versions of the API are served.
async fn home() -> Response {
    Json(json!({ "id": crate::ID, "versions": VERSIONS })).into_response()
}

/// The worktree of `run`, opened for `caller`, and the path the guard let
/// through, read off the async threads.
async fn guarded<T: Send + 'static>(
    api: &Api,
    caller: Caller,
    run: &str,
    relative: String,
    work: impl FnOnce(&Worktree, &SafePath) -> Result<T, ReadError> + Send + 'static,
) -> Result<T, ApiError> {
    let worktree = access::open_for_read(api.host.as_ref(), &actor(caller), run)?;
    tokio::task::spawn_blocking(move || {
        let worktree = Worktree::open(&worktree.path).map_err(|_| PathError::NotFound)?;
        let path = worktree.resolve(&relative)?;
        Ok(work(&worktree, &path)?)
    })
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?
}

/// The worktree of `run`, opened for writing by `caller` (the decision point
/// asked), and the work done on it off the async threads.
async fn writing<T: Send + 'static>(
    api: &Api,
    caller: Caller,
    run: &str,
    work: impl FnOnce(&Worktree) -> Result<T, WriteError> + Send + 'static,
) -> Result<T, ApiError> {
    let worktree = access::open_for_write(api.host.as_ref(), &actor(caller), run)?;
    tokio::task::spawn_blocking(move || {
        let worktree = Worktree::open(&worktree.path).map_err(|_| PathError::NotFound)?;
        Ok(work(&worktree)?)
    })
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?
}

/// `GET /v1/runs/{run}`: the Run's id and branch, and whether the caller may
/// write (else the sentence the page shows in its read-only banner).
async fn run(State(api): State<Arc<Api>>, caller: Caller, Path(run): Path<String>) -> Answer {
    let actor = actor(caller);
    let worktree = access::open_for_read(api.host.as_ref(), &actor, &run)?;
    let write = access::decide_write(api.host.as_ref(), &actor, &run);
    let author = author(&api, actor, worktree.path.clone()).await?;
    Ok(Json(json!({
        "run": run,
        "branch": worktree.branch,
        "writable": write.is_ok(),
        "read_only_reason": write.err().map(|denied| denied.sentence().to_string()),
        "author": author,
    }))
    .into_response())
}

/// Who a Commit IDE of `actor` is signed by (the daemon's git identity is
/// read off the async threads).
async fn author(
    api: &Api,
    actor: Actor,
    root: std::path::PathBuf,
) -> Result<git::Author, ApiError> {
    let daemon = tokio::task::spawn_blocking(move || git::daemon_identity(&root))
        .await
        .map_err(|e| ApiError::Internal(e.to_string()))?;
    Ok(access::author_of(api.host.as_ref(), &actor, daemon))
}

#[derive(Debug, Deserialize)]
struct TreeQuery {
    #[serde(default)]
    path: String,
    #[serde(default)]
    ignored: bool,
}

/// `GET /v1/runs/{run}/tree`: the entries of a folder.
async fn tree(
    State(api): State<Arc<Api>>,
    caller: Caller,
    Path(run): Path<String>,
    query: Result<Query<TreeQuery>, QueryRejection>,
) -> Answer {
    let Query(query) = query?;
    let show_ignored = query.ignored;
    let listing = guarded(&api, caller, &run, query.path, move |worktree, dir| {
        workspace::list(worktree, dir, show_ignored)
    })
    .await?;
    Ok(Json(listing).into_response())
}

#[derive(Debug, Deserialize)]
struct FileQuery {
    path: String,
}

/// `GET /v1/runs/{run}/file`: a file, its Empreinte and its flags.
async fn file(
    State(api): State<Arc<Api>>,
    caller: Caller,
    Path(run): Path<String>,
    query: Result<Query<FileQuery>, QueryRejection>,
) -> Answer {
    let Query(query) = query?;
    let content = guarded(&api, caller, &run, query.path, workspace::read).await?;
    Ok(Json(content).into_response())
}

#[derive(Debug, Deserialize)]
struct SaveBody {
    path: String,
    content: String,
    /// The Empreinte read when the file was opened.
    #[serde(default)]
    fingerprint: Option<String>,
    /// « Écraser avec ma version ».
    #[serde(default)]
    force: bool,
}

/// `PUT /v1/runs/{run}/file`: the save, refused with `conflict` when the file
/// changed on disk since its Empreinte was read, unless `force`.
async fn save(
    State(api): State<Arc<Api>>,
    caller: Caller,
    Path(run): Path<String>,
    body: Result<Json<SaveBody>, JsonRejection>,
) -> Answer {
    let Json(body) = body?;
    if body.fingerprint.is_none() && !body.force {
        return Err(ApiError::Invalid(
            "a save names the Empreinte it was read with, or forces".into(),
        ));
    }
    let content = writing(&api, caller, &run, move |worktree| {
        let save = Save {
            content: body.content,
            expected: body.fingerprint,
            force: body.force,
        };
        workspace::save(worktree, &body.path, save)
    })
    .await?;
    Ok(Json(content).into_response())
}

#[derive(Debug, Deserialize)]
struct CreateBody {
    path: String,
    kind: NewKind,
}

/// `POST /v1/runs/{run}/entries`: an empty file or a folder.
async fn create(
    State(api): State<Arc<Api>>,
    caller: Caller,
    Path(run): Path<String>,
    body: Result<Json<CreateBody>, JsonRejection>,
) -> Answer {
    let Json(body) = body?;
    let entry = writing(&api, caller, &run, move |worktree| {
        workspace::create(worktree, &body.path, body.kind)
    })
    .await?;
    Ok((StatusCode::CREATED, Json(entry)).into_response())
}

#[derive(Debug, Deserialize)]
struct RenameBody {
    from: String,
    to: String,
}

/// `POST /v1/runs/{run}/entries/rename`: a file or a folder renamed or moved.
async fn rename(
    State(api): State<Arc<Api>>,
    caller: Caller,
    Path(run): Path<String>,
    body: Result<Json<RenameBody>, JsonRejection>,
) -> Answer {
    let Json(body) = body?;
    let entry = writing(&api, caller, &run, move |worktree| {
        workspace::rename(worktree, &body.from, &body.to)
    })
    .await?;
    Ok(Json(entry).into_response())
}

/// `DELETE /v1/runs/{run}/entries?path=`: a file, or a folder and all it holds.
async fn delete(
    State(api): State<Arc<Api>>,
    caller: Caller,
    Path(run): Path<String>,
    query: Result<Query<FileQuery>, QueryRejection>,
) -> Answer {
    let Query(query) = query?;
    writing(&api, caller, &run, move |worktree| {
        workspace::delete(worktree, &query.path)
    })
    .await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

#[derive(Debug, Deserialize)]
struct FilesQuery {
    #[serde(default)]
    q: String,
}

/// `GET /v1/runs/{run}/files`: the files whose path matches `q`, the best
/// first; the changed ones without `q`.
async fn files(
    State(api): State<Arc<Api>>,
    caller: Caller,
    Path(run): Path<String>,
    query: Result<Query<FilesQuery>, QueryRejection>,
) -> Answer {
    let Query(query) = query?;
    let found = guarded(&api, caller, &run, String::new(), move |worktree, _| {
        search::by_name(worktree, &query.q)
    })
    .await?;
    Ok(Json(found).into_response())
}

#[derive(Debug, Deserialize)]
struct SearchQuery {
    q: String,
    #[serde(default)]
    case: bool,
    #[serde(default)]
    regex: bool,
}

/// `GET /v1/runs/{run}/search`: the lines that hold `q`.
async fn search(
    State(api): State<Arc<Api>>,
    caller: Caller,
    Path(run): Path<String>,
    query: Result<Query<SearchQuery>, QueryRejection>,
) -> Answer {
    let Query(query) = query?;
    let found = guarded(&api, caller, &run, String::new(), move |worktree, _| {
        search::by_text(worktree, &query.q, query.case, query.regex)
    })
    .await?;
    Ok(Json(found).into_response())
}

/// `GET /v1/runs/{run}/status`: the changed files and their marker.
async fn status(State(api): State<Arc<Api>>, caller: Caller, Path(run): Path<String>) -> Answer {
    let found = guarded(&api, caller, &run, String::new(), |worktree, _| {
        Ok(git::status(worktree.root()))
    })
    .await?;
    Ok(Json(found).into_response())
}

#[derive(Debug, Deserialize)]
struct CommitBody {
    /// The checked paths: nothing else enters the commit.
    paths: Vec<String>,
    message: String,
}

/// `POST /v1/runs/{run}/commit`: a Commit IDE of the checked paths alone,
/// signed by the caller; a write, asked to the one decision point.
async fn commit(
    State(api): State<Arc<Api>>,
    caller: Caller,
    Path(run): Path<String>,
    body: Result<Json<CommitBody>, JsonRejection>,
) -> Answer {
    let Json(body) = body?;
    let actor = actor(caller);
    let worktree = access::open_for_write(api.host.as_ref(), &actor, &run)?;
    let author = author(&api, actor, worktree.path.clone()).await?;
    let committed = tokio::task::spawn_blocking(move || {
        let worktree = Worktree::open(&worktree.path).map_err(|_| PathError::NotFound)?;
        // One write of the IDE at a time: no save between the paths read and
        // the commit made.
        let _one_at_a_time = workspace::writing();
        Ok::<_, ApiError>(git::commit(&worktree, &body.paths, &body.message, &author)?)
    })
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))??;
    Ok((StatusCode::CREATED, Json(committed)).into_response())
}

#[derive(Debug, Deserialize)]
struct LiveQuery {
    #[serde(default)]
    ignored: bool,
}

/// What the page says on its live socket: its toggle of the Fichiers ignorés.
#[derive(Debug, Deserialize)]
struct LiveSay {
    ignored: bool,
}

/// `GET /v1/runs/{run}/live` (WebSocket): the page's presence on the
/// worktree. Refused as the reads are, before the upgrade; then the page
/// holds the watcher of its Run until the socket ends.
async fn live(
    State(api): State<Arc<Api>>,
    caller: Caller,
    Path(run): Path<String>,
    query: Result<Query<LiveQuery>, QueryRejection>,
    upgrade: Result<WebSocketUpgrade, WebSocketUpgradeRejection>,
) -> Answer {
    let Query(query) = query?;
    let worktree = access::open_for_read(api.host.as_ref(), &actor(caller), &run)?;
    let upgrade = match upgrade {
        Ok(upgrade) => upgrade,
        Err(rejection) => return Ok(rejection.into_response()),
    };
    let watchers = api.watchers.clone();
    let lease =
        tokio::task::spawn_blocking(move || watchers.acquire(&run, &worktree.path, query.ignored))
            .await
            .map_err(|e| ApiError::Internal(e.to_string()))?
            .map_err(|error| ApiError::Internal(error.to_string()))?;
    Ok(upgrade.on_upgrade(move |socket| hold(socket, lease)))
}

/// Keep `lease` while the page's socket lives; its end is the page's
/// departure.
async fn hold(mut socket: WebSocket, mut lease: Lease) {
    let mut ping = tokio::time::interval(LIVE_PING);
    ping.tick().await;
    loop {
        tokio::select! {
            _ = ping.tick() => {
                if socket.send(Message::Ping(Default::default())).await.is_err() {
                    break;
                }
            }
            incoming = socket.recv() => match incoming {
                Some(Ok(Message::Text(text))) => {
                    if let Ok(say) = pdo_extension_api::serde_json::from_str::<LiveSay>(text.as_str()) {
                        lease.show_ignored(say.ignored);
                    }
                }
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                Some(Ok(_)) => {}
            }
        }
    }
    drop(lease);
}
