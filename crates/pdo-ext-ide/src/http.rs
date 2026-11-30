//! The HTTP API of `ide`, served under `/ext/ide/`: the versioned contract
//! `/ext/ide/v1/…`, the UI bundle and its icon. Every route of a Run takes its
//! id in the path and paths relative to its worktree.
//!
//! - `GET /v1/runs/{run}`: `{run, branch}`;
//! - `GET /v1/runs/{run}/tree?path=<dir>&ignored=<bool>`: the entries of one
//!   folder (the worktree itself without `path`), a [`Listing`](crate::workspace::Listing);
//! - `GET /v1/runs/{run}/file?path=<file>`: a [`FileContent`](crate::workspace::FileContent);
//! - `GET /v1/runs/{run}/files?q=<name>`: the files found by name (Ctrl+P), a
//!   [`NameResults`](crate::search::NameResults);
//! - `GET /v1/runs/{run}/search?q=<text>&case=<bool>&regex=<bool>`: the lines
//!   that hold a text, a [`TextResults`](crate::search::TextResults).
//!
//! Errors: `{"error": <slug>, "message"}` with `invalid` (400), `path_refused`
//! (403: out of the worktree, `.git`), `not_found` (404), `internal` (500); a
//! refusal of the Host is the core's, 403 `{"error": "operation_refused",
//! "message", "reason", "sentence"}`, before anything is read.

use std::sync::Arc;

use pdo_extension_api::axum::extract::rejection::QueryRejection;
use pdo_extension_api::axum::extract::{Path, Query, State};
use pdo_extension_api::axum::http::StatusCode;
use pdo_extension_api::axum::response::{IntoResponse, Response};
use pdo_extension_api::axum::routing::get;
use pdo_extension_api::axum::{Extension, Json, Router};
use pdo_extension_api::serde_json::json;
use pdo_extension_api::{Actor, Host};
use serde::Deserialize;

use crate::access::{self, Refused};
use crate::path_guard::{PathError, SafePath, Worktree};
use crate::search;
use crate::ui;
use crate::workspace::{self, ReadError};

/// The versions of the API this router serves.
pub const VERSIONS: &[&str] = &["v1"];

/// What the routes share: the core's Host.
pub struct Api {
    host: Arc<dyn Host>,
}

/// The router of `ide`, to nest under `/ext/ide` (the core does).
pub fn router(host: Arc<dyn Host>) -> Router {
    Router::new()
        .route("/", get(home))
        .route(ui::FILES_PATH, get(ui::file))
        .route(ui::ICON_PATH, get(ui::icon))
        .route("/v1/runs/{run}", get(run))
        .route("/v1/runs/{run}/tree", get(tree))
        .route("/v1/runs/{run}/file", get(file))
        .route("/v1/runs/{run}/files", get(files))
        .route("/v1/runs/{run}/search", get(search))
        .with_state(Arc::new(Api { host }))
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
    Internal(String),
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
            ApiError::Invalid(message) => error(StatusCode::BAD_REQUEST, "invalid", message),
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

/// `GET /v1/runs/{run}`: the Run's id and branch.
async fn run(State(api): State<Arc<Api>>, caller: Caller, Path(run): Path<String>) -> Answer {
    let worktree = access::open_for_read(api.host.as_ref(), &actor(caller), &run)?;
    Ok(Json(json!({ "run": run, "branch": worktree.branch })).into_response())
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
