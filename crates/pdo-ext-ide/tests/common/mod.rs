//! The harness of the tests at the HTTP seam of `ide`: the router as the core
//! nests it (`/ext/ide`), a real git repository in a temporary folder as the
//! Worktree du Run, and a fake core Host that knows the Runs (their worktree,
//! their Projet) and plays an extension of rights: an Actor given a Rôle in a
//! Projet reads its Runs (Reader, Developer), one given none is refused, and
//! the read of `ide/worktree` can be withheld from an Actor alone, and so can
//! its write (`ide/worktree` × `write`, the decision point of every write).
//! As in the core, the Host also asks the extension's own `authorize`.
#![allow(dead_code)]

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex, OnceLock};

use pdo_ext_ide::Ide;
use pdo_extension_api::axum::body::{to_bytes, Body};
use pdo_extension_api::axum::http::{Request, StatusCode};
use pdo_extension_api::axum::Router;
use pdo_extension_api::serde_json::{self, Value};
use pdo_extension_api::{
    Actor, ActorDisplay, Attributes, Authorization, EntityRef, Extension, ExtensionContext,
    ExtensionEvent, Host, Operation, OperationApplied, ResourceKind, RunWorktree, Verb,
};
use tower::ServiceExt;

/// The Rôle of an Actor in a Projet.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Reader,
    Developer,
}

/// The Projet the test Runs are in.
pub const PROJECT: &str = "prj-1";

/// The run of the tests.
pub const RUN: &str = "20261130-100000-abcdef0";

#[derive(Default)]
pub struct FakeHost {
    runs: Mutex<HashMap<String, (RunWorktree, Option<String>)>>,
    roles: Mutex<HashMap<String, (String, Role)>>,
    without_ide_read: Mutex<HashSet<String>>,
    without_write: Mutex<HashSet<String>>,
    /// The names an identity extension gives, by Actor.
    names: Mutex<HashMap<String, String>>,
    asked: Mutex<Vec<(Actor, Operation)>>,
    /// What the extension published, in order.
    published: Mutex<Vec<ExtensionEvent>>,
    /// The extension, asked as the core asks every extension.
    extension: OnceLock<Arc<Ide>>,
}

fn key(actor: &Actor) -> String {
    serde_json::to_string(actor).unwrap()
}

impl FakeHost {
    /// The core knows `run`, its worktree at `path`, in `project`.
    pub fn run(&self, run: &str, path: &Path, present: bool, project: Option<&str>) {
        self.runs.lock().unwrap().insert(
            run.to_string(),
            (
                RunWorktree::new(path, format!("pdo/run-{run}"), present),
                project.map(str::to_string),
            ),
        );
    }

    /// `actor` has `role` in `project`; an Actor with a Rôle nowhere else is
    /// refused there.
    pub fn member(&self, actor: &Actor, project: &str, role: Role) {
        self.roles
            .lock()
            .unwrap()
            .insert(key(actor), (project.to_string(), role));
    }

    /// `actor` may read the Run, not `ide/worktree`.
    pub fn withhold_ide_read(&self, actor: &Actor) {
        self.without_ide_read.lock().unwrap().insert(key(actor));
    }

    /// `actor` may read the files, not write them (what a Reader gets from
    /// an extension of rights).
    pub fn withhold_write(&self, actor: &Actor) {
        self.without_write.lock().unwrap().insert(key(actor));
    }

    /// An identity extension shows `actor` as `name`.
    pub fn name(&self, actor: &Actor, name: &str) {
        self.names
            .lock()
            .unwrap()
            .insert(key(actor), name.to_string());
    }

    /// The events published so far.
    pub fn published(&self) -> Vec<ExtensionEvent> {
        self.published.lock().unwrap().clone()
    }

    pub fn asked(&self) -> Vec<(Actor, Operation)> {
        self.asked.lock().unwrap().clone()
    }

    fn rights(&self, actor: &Actor, operation: &Operation) -> Authorization {
        if operation.resource == ResourceKind::extension("ide", "worktree")
            && operation.verb == Verb::Action("write".into())
            && self.without_write.lock().unwrap().contains(&key(actor))
        {
            return Authorization::deny("no write on ide/worktree")
                .saying("Lecture seule : vous pouvez lire ce Run, pas le modifier.");
        }
        let roles = self.roles.lock().unwrap();
        let Some((project, _role)) = roles.get(&key(actor)) else {
            // An Actor nobody gave a Rôle: the local operator, everything.
            return Authorization::Allow;
        };
        if !operation.projects.iter().any(|p| p == project) {
            return Authorization::deny(format!("not a member of {:?}", operation.projects));
        }
        if operation.resource == ResourceKind::extension("ide", "worktree")
            && self.without_ide_read.lock().unwrap().contains(&key(actor))
        {
            return Authorization::deny("no right on ide/worktree")
                .saying("Vous ne pouvez pas ouvrir l'IDE lite de ce Projet.");
        }
        Authorization::Allow
    }
}

impl Host for FakeHost {
    fn authorize(&self, actor: &Actor, operation: &Operation) -> Authorization {
        self.asked
            .lock()
            .unwrap()
            .push((actor.clone(), operation.clone()));
        match self.rights(actor, operation) {
            Authorization::Allow => match self.extension.get() {
                Some(ide) => ide.authorize(actor, operation),
                None => Authorization::Allow,
            },
            denied => denied,
        }
    }

    fn publish(&self, event: ExtensionEvent) {
        self.published.lock().unwrap().push(event);
    }

    fn applied(&self, _applied: OperationApplied) {}

    fn on_create(&self, _actor: &Actor, _entity: &EntityRef) -> Attributes {
        Attributes::new()
    }

    fn display_name(&self, actor: &Actor) -> Option<ActorDisplay> {
        let names = self.names.lock().unwrap();
        names.get(&key(actor)).map(ActorDisplay::new)
    }

    fn run_project(&self, run_id: &str) -> Option<String> {
        self.runs.lock().unwrap().get(run_id)?.1.clone()
    }

    fn run_worktree(&self, run_id: &str) -> Option<RunWorktree> {
        Some(self.runs.lock().unwrap().get(run_id)?.0.clone())
    }
}

/// A person, as an identity extension names them.
pub fn user(id: &str) -> Actor {
    Actor::Identified {
        namespace: "iam".into(),
        id: id.into(),
    }
}

/// The router of `ide` nested under `/ext/ide`, as the core serves it.
pub struct Api {
    router: Router,
    actor: Option<Actor>,
}

impl Api {
    /// The same API, called by `actor`.
    pub fn as_actor(&self, actor: Actor) -> Api {
        Api {
            router: self.router.clone(),
            actor: Some(actor),
        }
    }

    /// `GET path`: the status and the JSON body (`Null` when there is none).
    pub async fn get(&self, path: &str) -> (StatusCode, Value) {
        let mut request = Request::get(path).body(Body::empty()).unwrap();
        if let Some(actor) = &self.actor {
            request.extensions_mut().insert(actor.clone());
        }
        let response = self.router.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    /// `method path` with the JSON `body` (none when `Null`): the status and
    /// the JSON body (`Null` when there is none).
    pub async fn send(&self, method: &str, path: &str, body: Value) -> (StatusCode, Value) {
        let builder = Request::builder().method(method).uri(path);
        let mut request = if body.is_null() {
            builder.body(Body::empty()).unwrap()
        } else {
            builder
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .unwrap()
        };
        if let Some(actor) = &self.actor {
            request.extensions_mut().insert(actor.clone());
        }
        let response = self.router.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    /// `PUT /file`: save `content` at `path`, read with `fingerprint`.
    pub async fn save(
        &self,
        path: &str,
        content: &str,
        fingerprint: Option<&str>,
        force: bool,
    ) -> (StatusCode, Value) {
        let body = serde_json::json!({
            "path": path, "content": content, "fingerprint": fingerprint, "force": force,
        });
        self.send("PUT", &format!("/ext/ide/v1/runs/{RUN}/file"), body)
            .await
    }

    /// `POST /entries`: create a `kind` (`file`, `dir`) at `path`.
    pub async fn create(&self, path: &str, kind: &str) -> (StatusCode, Value) {
        let body = serde_json::json!({ "path": path, "kind": kind });
        self.send("POST", &format!("/ext/ide/v1/runs/{RUN}/entries"), body)
            .await
    }

    /// `POST /entries/rename`.
    pub async fn rename(&self, from: &str, to: &str) -> (StatusCode, Value) {
        let body = serde_json::json!({ "from": from, "to": to });
        self.send(
            "POST",
            &format!("/ext/ide/v1/runs/{RUN}/entries/rename"),
            body,
        )
        .await
    }

    /// `DELETE /entries?path=`.
    pub async fn delete(&self, path: &str) -> (StatusCode, Value) {
        self.send(
            "DELETE",
            &format!("/ext/ide/v1/runs/{RUN}/entries?path={}", encode(path)),
            Value::Null,
        )
        .await
    }

    /// The entries of the folder `path` of the Run (`?ignored=1` with
    /// `ignored`): their names, as listed.
    pub async fn names(&self, path: &str, ignored: bool) -> Vec<String> {
        let (status, listing) = self.get(&tree(path, ignored)).await;
        assert_eq!(status, StatusCode::OK, "{listing}");
        listing["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["name"].as_str().unwrap().to_string())
            .collect()
    }
}

/// `/ext/ide/v1/runs/<RUN>/tree?path=…`.
pub fn tree(path: &str, ignored: bool) -> String {
    format!(
        "/ext/ide/v1/runs/{RUN}/tree?path={}{}",
        encode(path),
        if ignored { "&ignored=true" } else { "" }
    )
}

/// `/ext/ide/v1/runs/<RUN>/file?path=…`.
pub fn file(path: &str) -> String {
    format!("/ext/ide/v1/runs/{RUN}/file?path={}", encode(path))
}

/// A query value, percent-encoded.
pub fn encode(value: &str) -> String {
    value
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// The extension started on `host`, its router nested under `/ext/ide`.
pub fn client(data: &Path) -> (Api, Arc<FakeHost>) {
    let host = Arc::new(FakeHost::default());
    let ide = Arc::new(Ide::new());
    let _ = host.extension.set(ide.clone());
    ide.start(&ExtensionContext::new(data).with_host(host.clone()));
    let router = Router::new().nest("/ext/ide", ide.routes().unwrap());
    (
        Api {
            router,
            actor: None,
        },
        host,
    )
}

/// A git repository in `root`, as a Run's worktree holds one: sources,
/// ignored folders (`node_modules/`, `target/`), a `.gitignore`.
pub fn repository(root: &Path) -> PathBuf {
    let repo = root.join("worktree");
    std::fs::create_dir_all(&repo).unwrap();
    let status = Command::new("git")
        .args(["init", "-q"])
        .current_dir(&repo)
        .status()
        .unwrap();
    assert!(status.success());
    write(&repo, ".gitignore", "node_modules/\ntarget\n*.log\n");
    write(&repo, "Cargo.toml", "[package]\nname = \"demo\"\n");
    write(&repo, "src/lib.rs", "pub fn answer() -> u32 {\n    42\n}\n");
    write(&repo, "src/main.rs", "fn main() {}\n");
    write(&repo, "ui/src/App.tsx", "export const App = () => null;\n");
    write(
        &repo,
        "node_modules/left-pad/index.js",
        "module.exports = 1;\n",
    );
    write(&repo, "target/debug/demo", "binary\n");
    write(&repo, "build.log", "ok\n");
    repo
}

/// Write `content` at `relative` in `root`, its folders created.
pub fn write(root: &Path, relative: &str, content: impl AsRef<[u8]>) {
    let path = root.join(relative);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, content).unwrap();
}

/// `/ext/ide/v1/runs/<RUN>/files?q=…`: the files found by name.
pub fn files(query: &str) -> String {
    format!("/ext/ide/v1/runs/{RUN}/files?q={}", encode(query))
}

/// `/ext/ide/v1/runs/<RUN>/search?q=…`, with `&case=true` and `&regex=true`.
pub fn search(query: &str, case: bool, regex: bool) -> String {
    format!(
        "/ext/ide/v1/runs/{RUN}/search?q={}{}{}",
        encode(query),
        if case { "&case=true" } else { "" },
        if regex { "&regex=true" } else { "" }
    )
}
