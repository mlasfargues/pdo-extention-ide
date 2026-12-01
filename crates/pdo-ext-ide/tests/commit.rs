//! The git state and the Commit IDE at the HTTP seam, on a real git
//! repository (ADR-0002): the markers of the changed files; a commit of the
//! checked paths alone, the others left changed and marked; the author (the
//! Utilisateur), the committer (the daemon); the index of the agents intact;
//! the write refused to a Reader; a locked repository refused, nothing
//! committed, then tried again.

mod common;

use std::fs;
use std::path::Path;
use std::process::Command;

use common::{client, repository, user, write, Role, PROJECT, RUN};
use pdo_extension_api::axum::http::StatusCode;
use pdo_extension_api::serde_json::{json, Value};
use pdo_extension_api::{Operation, ResourceKind, Verb};

/// The git identity the tests give the repository (the daemon's, unless its
/// environment says otherwise: see [`daemon`]).
const DAEMON: (&str, &str) = ("PDO daemon", "daemon@pdo.test");

/// The daemon's git identity, as git sees it in `repo`: `Name <email>`.
fn daemon(repo: &Path) -> String {
    let ident = git(repo, &["var", "GIT_COMMITTER_IDENT"]);
    ident[..ident.find('>').unwrap() + 1].to_string()
}

fn git(repo: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap().trim().to_string()
}

/// The repository of the tests, its first commit made, the daemon's
/// identity set.
fn committed_repository(root: &Path) -> std::path::PathBuf {
    let repo = repository(root);
    git(&repo, &["config", "user.name", DAEMON.0]);
    git(&repo, &["config", "user.email", DAEMON.1]);
    git(&repo, &["add", "-A"]);
    git(&repo, &["commit", "-q", "-m", "initial"]);
    repo
}

fn status_path() -> String {
    format!("/ext/ide/v1/runs/{RUN}/status")
}

fn commit_path() -> String {
    format!("/ext/ide/v1/runs/{RUN}/commit")
}

/// The markers, by path.
fn markers(status: &Value) -> Vec<(String, String)> {
    status["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|file| {
            (
                file["path"].as_str().unwrap().to_string(),
                file["status"].as_str().unwrap().to_string(),
            )
        })
        .collect()
}

fn pairs(list: &[(&str, &str)]) -> Vec<(String, String)> {
    list.iter()
        .map(|(a, b)| (a.to_string(), b.to_string()))
        .collect()
}

#[tokio::test]
async fn the_changed_files_carry_their_marker() {
    let folder = tempfile::tempdir().unwrap();
    let repo = committed_repository(folder.path());
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));

    let (status, body) = api.get(&status_path()).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(markers(&body).is_empty(), "a clean worktree: {body}");

    write(&repo, "src/lib.rs", "pub fn answer() -> u32 {\n    43\n}\n");
    write(&repo, "notes/todo.md", "- relire\n");
    fs::remove_file(repo.join("src/main.rs")).unwrap();
    write(&repo, "src/staged.rs", "// staged\n");
    git(&repo, &["add", "src/staged.rs"]);
    // An ignored file is never a change.
    write(&repo, "debug.log", "noise\n");
    // Nor are PDO's own files in a Run's worktree.
    write(&repo, ".pdo/prompts/node.md", "prompt\n");
    write(&repo, ".pdo/artifacts/node/out/output.md", "out\n");

    let (_, body) = api.get(&status_path()).await;
    assert_eq!(
        markers(&body),
        pairs(&[
            ("notes/todo.md", "U"),
            ("src/lib.rs", "M"),
            ("src/main.rs", "D"),
            ("src/staged.rs", "A"),
        ])
    );
}

#[tokio::test]
async fn a_commit_holds_the_checked_paths_alone() {
    let folder = tempfile::tempdir().unwrap();
    let repo = committed_repository(folder.path());
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));
    let before = git(&repo, &["rev-parse", "HEAD"]);

    write(&repo, "src/lib.rs", "pub fn answer() -> u32 {\n    43\n}\n");
    write(&repo, "src/main.rs", "fn main() { println!(\"hi\"); }\n");
    // What an agent staged meanwhile, and the file it is writing.
    write(&repo, "src/agent.rs", "// agent\n");
    git(&repo, &["add", "src/agent.rs"]);

    let (status, body) = api
        .send(
            "POST",
            &commit_path(),
            json!({ "paths": ["src/lib.rs"], "message": "Corrige la réponse" }),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    let sha = git(&repo, &["rev-parse", "HEAD"]);
    assert_eq!(body["sha"], sha.as_str());
    assert_eq!(body["short"], &sha[..7]);
    assert_eq!(body["files"], json!(["src/lib.rs"]));
    assert_eq!(body["branch"], git(&repo, &["branch", "--show-current"]));
    assert_eq!(git(&repo, &["rev-parse", "HEAD~1"]), before);

    // The commit holds that file alone, as on disk.
    assert_eq!(
        git(&repo, &["show", "--name-status", "--format=", "HEAD"]),
        "M\tsrc/lib.rs"
    );
    assert_eq!(
        git(&repo, &["log", "-1", "--format=%s"]),
        "Corrige la réponse"
    );
    assert!(git(&repo, &["show", "HEAD:src/lib.rs"]).contains("43"));

    // The other file is still changed and marked; the agent's index intact.
    let (_, status) = api.get(&status_path()).await;
    assert_eq!(
        markers(&status),
        pairs(&[("src/agent.rs", "A"), ("src/main.rs", "M")])
    );
    assert_eq!(
        git(&repo, &["diff", "--cached", "--name-only"]),
        "src/agent.rs",
        "what the agent staged is still staged, nothing else"
    );
    assert!(
        !repo.join(".git/index.lock").exists(),
        "the index is released"
    );
}

#[tokio::test]
async fn the_author_is_the_user_the_committer_the_daemon() {
    let folder = tempfile::tempdir().unwrap();
    let repo = committed_repository(folder.path());
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));
    let alice = user("alice");
    host.member(&alice, PROJECT, Role::Developer);
    host.name(&alice, "Alice Martin");
    let api = api.as_actor(alice);

    let (status, run) = api.get(&format!("/ext/ide/v1/runs/{RUN}")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        run["author"],
        json!({ "name": "Alice Martin", "email": "alice@iam.invalid" })
    );

    write(&repo, "src/lib.rs", "// edited\n");
    let (status, body) = api
        .send(
            "POST",
            &commit_path(),
            json!({ "paths": ["src/lib.rs"], "message": "Édition" }),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    assert_eq!(
        git(&repo, &["log", "-1", "--format=%an <%ae>|%cn <%ce>"]),
        format!("Alice Martin <alice@iam.invalid>|{}", daemon(&repo))
    );
    assert_eq!(body["author"]["name"], "Alice Martin");

    // The commit was asked as a write, aimed at the Run, in its Projet.
    let wanted = Operation::new(
        ResourceKind::extension("ide", "worktree"),
        Verb::Action("write".into()),
    )
    .on(RUN)
    .in_projects([PROJECT]);
    assert!(host.asked().iter().any(|(_, op)| *op == wanted));
}

#[tokio::test]
async fn the_local_operator_signs_with_the_daemons_identity() {
    let folder = tempfile::tempdir().unwrap();
    let repo = committed_repository(folder.path());
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));

    let (_, run) = api.get(&format!("/ext/ide/v1/runs/{RUN}")).await;
    let author = format!(
        "{} <{}>",
        run["author"]["name"].as_str().unwrap(),
        run["author"]["email"].as_str().unwrap()
    );
    assert_eq!(author, daemon(&repo));

    write(&repo, "src/lib.rs", "// edited\n");
    let (status, _) = api
        .send(
            "POST",
            &commit_path(),
            json!({ "paths": ["src/lib.rs"], "message": "m" }),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(
        git(&repo, &["log", "-1", "--format=%an <%ae>|%cn <%ce>"]),
        format!("{author}|{author}"),
        "author and committer: the same person"
    );
}

#[tokio::test]
async fn a_new_file_and_a_deleted_one_are_committed_too() {
    let folder = tempfile::tempdir().unwrap();
    let repo = committed_repository(folder.path());
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));

    write(&repo, "docs/new.md", "# new\n");
    fs::remove_file(repo.join("src/main.rs")).unwrap();
    let (status, body) = api
        .send(
            "POST",
            &commit_path(),
            json!({ "paths": ["docs/new.md", "src/main.rs"], "message": "Ajoute et supprime" }),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    assert_eq!(
        git(&repo, &["show", "--name-status", "--format=", "HEAD"]),
        "A\tdocs/new.md\nD\tsrc/main.rs"
    );
    let (_, status) = api.get(&status_path()).await;
    assert!(markers(&status).is_empty(), "{status}");
}

#[tokio::test]
async fn the_first_commit_of_a_repository() {
    let folder = tempfile::tempdir().unwrap();
    let repo = repository(folder.path());
    git(&repo, &["config", "user.name", DAEMON.0]);
    git(&repo, &["config", "user.email", DAEMON.1]);
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));

    let (status, body) = api
        .send(
            "POST",
            &commit_path(),
            json!({ "paths": ["Cargo.toml"], "message": "Premier" }),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    assert_eq!(
        git(&repo, &["ls-tree", "--name-only", "HEAD"]),
        "Cargo.toml"
    );
    let (_, status) = api.get(&status_path()).await;
    let paths: Vec<String> = markers(&status).into_iter().map(|(p, _)| p).collect();
    assert!(!paths.contains(&"Cargo.toml".to_string()), "{status}");
    assert!(paths.contains(&"src/lib.rs".to_string()), "{status}");
}

#[tokio::test]
async fn a_reader_does_not_commit() {
    let folder = tempfile::tempdir().unwrap();
    let repo = committed_repository(folder.path());
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));
    let reader = user("rita");
    host.member(&reader, PROJECT, Role::Reader);
    host.withhold_write(&reader);
    let api = api.as_actor(reader);
    let before = git(&repo, &["rev-parse", "HEAD"]);

    write(&repo, "src/lib.rs", "// edited\n");
    // The state is a read: a Reader sees the markers.
    let (status, _) = api.get(&status_path()).await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) = api
        .send(
            "POST",
            &commit_path(),
            json!({ "paths": ["src/lib.rs"], "message": "m" }),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(body["error"], "operation_refused");
    assert_eq!(git(&repo, &["rev-parse", "HEAD"]), before);
}

#[tokio::test]
async fn a_locked_repository_commits_nothing_and_can_be_tried_again() {
    let folder = tempfile::tempdir().unwrap();
    let repo = committed_repository(folder.path());
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));
    let before = git(&repo, &["rev-parse", "HEAD"]);
    write(&repo, "src/lib.rs", "// edited\n");

    // An agent is writing in the repository: git holds its index.
    let lock = repo.join(".git/index.lock");
    fs::write(&lock, "").unwrap();
    let commit = json!({ "paths": ["src/lib.rs"], "message": "m" });
    let (status, body) = api.send("POST", &commit_path(), commit.clone()).await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["error"], "locked");
    assert_eq!(
        git(&repo, &["rev-parse", "HEAD"]),
        before,
        "nothing committed"
    );
    assert!(lock.exists(), "the agent's lock is left alone");

    fs::remove_file(&lock).unwrap();
    let (status, body) = api.send("POST", &commit_path(), commit).await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
}

#[tokio::test]
async fn a_commit_needs_a_message_and_a_changed_file() {
    let folder = tempfile::tempdir().unwrap();
    let repo = committed_repository(folder.path());
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));
    write(&repo, "src/lib.rs", "// edited\n");
    write(&repo, ".pdo/prompts/node.md", "prompt\n");
    let before = git(&repo, &["rev-parse", "HEAD"]);

    for (body, wanted) in [
        (
            json!({ "paths": ["src/lib.rs"], "message": "  " }),
            StatusCode::BAD_REQUEST,
        ),
        (
            json!({ "paths": [], "message": "m" }),
            StatusCode::BAD_REQUEST,
        ),
        (
            json!({ "paths": ["src/main.rs"], "message": "m" }),
            StatusCode::BAD_REQUEST,
        ),
        (
            json!({ "paths": ["build.log"], "message": "m" }),
            StatusCode::BAD_REQUEST,
        ),
        (
            json!({ "paths": [".pdo/prompts/node.md"], "message": "m" }),
            StatusCode::BAD_REQUEST,
        ),
        (
            json!({ "paths": ["../outside"], "message": "m" }),
            StatusCode::FORBIDDEN,
        ),
        (
            json!({ "paths": [".git/config"], "message": "m" }),
            StatusCode::FORBIDDEN,
        ),
    ] {
        let (status, answer) = api.send("POST", &commit_path(), body.clone()).await;
        assert_eq!(status, wanted, "{body} -> {answer}");
    }
    assert_eq!(git(&repo, &["rev-parse", "HEAD"]), before);
    assert!(!repo.join(".git/index.lock").exists());
}

#[tokio::test]
async fn in_a_linked_worktree_as_a_runs() {
    let folder = tempfile::tempdir().unwrap();
    let main = committed_repository(folder.path());
    let linked = folder.path().join("run-worktree");
    git(
        &main,
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            "pdo/run-x",
            linked.to_str().unwrap(),
        ],
    );
    let (api, host) = client(folder.path());
    host.run(RUN, &linked, true, Some(PROJECT));

    write(&linked, "src/lib.rs", "// edited\n");
    write(&linked, "src/main.rs", "// edited too\n");
    let (status, body) = api
        .send(
            "POST",
            &commit_path(),
            json!({ "paths": ["src/lib.rs"], "message": "Dans le worktree du Run" }),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    assert_eq!(body["branch"], "pdo/run-x");
    assert_eq!(
        git(&linked, &["show", "--name-only", "--format=", "pdo/run-x"]),
        "src/lib.rs"
    );
    let (_, status) = api.get(&status_path()).await;
    assert_eq!(markers(&status), pairs(&[("src/main.rs", "M")]));
    // The main checkout's branch did not move.
    assert_eq!(git(&main, &["log", "-1", "--format=%s"]), "initial");
}
