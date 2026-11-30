//! The live view of the Écritures d'agent (IIP-5): one watcher per worktree
//! open in a page, its lifecycle (no leak), its batches published on `/ws`
//! guarded by the read of the Run, the Fichiers ignorés relayed only while a
//! page shows them, and the live socket refused as the reads are.

mod common;

use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use common::{client, repository, user, write, FakeHost, Role, PROJECT, RUN};
use pdo_ext_ide::live::{Watchers, EVENT};
use pdo_extension_api::axum::http::StatusCode;
use pdo_extension_api::{Host, Operation, ResourceKind, Verb};

const WINDOW: Duration = Duration::from_millis(100);

/// Long enough on a loaded machine.
const PATIENCE: Duration = Duration::from_secs(10);

fn setup() -> (
    tempfile::TempDir,
    std::path::PathBuf,
    Arc<FakeHost>,
    Watchers,
) {
    let dir = tempfile::tempdir().unwrap();
    let repo = repository(dir.path());
    let host = Arc::new(FakeHost::default());
    host.run(RUN, &repo, true, Some(PROJECT));
    let watchers = Watchers::with_window(host.clone() as Arc<dyn Host>, WINDOW);
    (dir, repo, host, watchers)
}

/// Every change published so far, in order: `(path, change, ignored)`.
fn changes(host: &FakeHost) -> Vec<(String, String, bool)> {
    host.published()
        .iter()
        .filter(|event| event.name == EVENT)
        .flat_map(|event| {
            event.payload["changes"]
                .as_array()
                .cloned()
                .unwrap_or_default()
        })
        .map(|change| {
            (
                change["path"].as_str().unwrap().to_string(),
                change["change"].as_str().unwrap().to_string(),
                change["ignored"].as_bool().unwrap(),
            )
        })
        .collect()
}

/// Wait until `path` was published with `change`.
fn wait_for(host: &FakeHost, path: &str, change: &str) {
    let start = Instant::now();
    while start.elapsed() < PATIENCE {
        if changes(host)
            .iter()
            .any(|(p, c, _)| p == path && c == change)
        {
            return;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    panic!("no {change} of {path} published: {:?}", changes(host));
}

/// The watcher's first walk is done once a write in the worktree comes out.
fn settled(host: &FakeHost, repo: &Path) {
    write(repo, "ready.txt", "ready\n");
    wait_for(host, "ready.txt", "created");
}

#[test]
fn one_watcher_per_worktree_open_started_by_the_first_page_stopped_by_the_last() {
    let (_dir, repo, _host, watchers) = setup();
    assert_eq!(watchers.watched(), 0);

    let first = watchers.acquire(RUN, &repo, false).unwrap();
    let second = watchers.acquire(RUN, &repo, true).unwrap();
    assert_eq!(watchers.watched(), 1, "one watcher for two pages");
    assert_eq!(watchers.pages(RUN), 2);
    assert_eq!(watchers.threads(), 1);

    let other = tempfile::tempdir().unwrap();
    let other_repo = repository(other.path());
    let third = watchers.acquire("other-run", &other_repo, false).unwrap();
    assert_eq!(watchers.watched(), 2, "one per worktree");

    drop(first);
    assert_eq!(watchers.watched(), 2, "a page still holds it");
    assert_eq!(watchers.pages(RUN), 1);
    drop(second);
    drop(third);
    assert_eq!(watchers.watched(), 0, "stopped by the last page");

    let start = Instant::now();
    while watchers.threads() > 0 && start.elapsed() < PATIENCE {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(watchers.threads(), 0, "no thread left behind");

    // Open again: a new watcher.
    let again = watchers.acquire(RUN, &repo, false).unwrap();
    assert_eq!(watchers.watched(), 1);
    drop(again);
    assert_eq!(watchers.watched(), 0);
}

#[test]
fn an_agent_write_is_published_guarded_by_the_read_of_the_run() {
    let (_dir, repo, host, watchers) = setup();
    let _page = watchers.acquire(RUN, &repo, false).unwrap();
    settled(&host, &repo);

    write(&repo, "src/new.rs", "pub fn new() {}\n");
    wait_for(&host, "src/new.rs", "created");
    write(&repo, "src/lib.rs", "pub fn answer() -> u32 {\n    43\n}\n");
    wait_for(&host, "src/lib.rs", "modified");
    std::fs::remove_file(repo.join("src/main.rs")).unwrap();
    wait_for(&host, "src/main.rs", "removed");

    let events = host.published();
    let event = events.iter().find(|e| e.name == EVENT).unwrap();
    assert_eq!(event.payload["run"], RUN);
    assert!(event.payload["at"].as_u64().unwrap() > 0);
    let expected = Operation::new(ResourceKind::Run, Verb::Read)
        .on(RUN)
        .in_projects([PROJECT]);
    for event in &events {
        assert_eq!(
            event.guard.as_ref(),
            Some(&expected),
            "every batch reaches only who reads the Run"
        );
    }
    let created = events
        .iter()
        .flat_map(|e| e.payload["changes"].as_array().cloned().unwrap())
        .find(|c| c["path"] == "src/new.rs")
        .unwrap();
    assert_eq!(created["kind"], "file");
}

#[test]
fn a_new_folder_is_watched_and_git_never_relayed() {
    let (_dir, repo, host, watchers) = setup();
    let _page = watchers.acquire(RUN, &repo, false).unwrap();
    settled(&host, &repo);

    std::fs::create_dir_all(repo.join("src/deep")).unwrap();
    wait_for(&host, "src/deep", "created");
    write(&repo, "src/deep/a.rs", "// deep\n");
    wait_for(&host, "src/deep/a.rs", "created");

    write(&repo, ".git/info/scratch", "x\n");
    write(&repo, "after-git.txt", "x\n");
    wait_for(&host, "after-git.txt", "created");
    assert!(
        changes(&host)
            .iter()
            .all(|(path, ..)| !path.starts_with(".git")),
        "{:?}",
        changes(&host)
    );
}

#[test]
fn a_burst_of_writes_goes_out_in_a_few_batches() {
    let (_dir, repo, host, watchers) = setup();
    let _page = watchers.acquire(RUN, &repo, false).unwrap();
    settled(&host, &repo);
    let before = host.published().len();

    for index in 0..40 {
        write(&repo, &format!("src/gen_{index}.rs"), "// generated\n");
    }
    wait_for(&host, "src/gen_39.rs", "created");
    std::thread::sleep(WINDOW * 3);
    let batches = host.published().len() - before;
    assert!(batches <= 4, "40 writes in {batches} batches");
    let named: Vec<_> = changes(&host)
        .into_iter()
        .filter(|(path, ..)| path.starts_with("src/gen_"))
        .collect();
    assert_eq!(named.len(), 40, "each file once: {named:?}");
}

#[test]
fn the_ignored_files_are_relayed_only_while_a_page_shows_them() {
    let (_dir, repo, host, watchers) = setup();
    let mut page = watchers.acquire(RUN, &repo, false).unwrap();
    settled(&host, &repo);

    write(&repo, "build.log", "again\n");
    write(
        &repo,
        "node_modules/left-pad/index.js",
        "module.exports = 2;\n",
    );
    write(&repo, "target/debug/demo", "rebuilt\n");
    write(&repo, "sentinel-1.txt", "x\n");
    wait_for(&host, "sentinel-1.txt", "created");
    std::thread::sleep(WINDOW * 2);
    let relayed: Vec<_> = changes(&host).into_iter().filter(|c| c.2).collect();
    assert!(relayed.is_empty(), "toggle closed: {relayed:?}");

    page.show_ignored(true);
    write(&repo, "build.log", "once more\n");
    wait_for(&host, "build.log", "modified");
    let log = changes(&host)
        .into_iter()
        .find(|(path, ..)| path == "build.log")
        .unwrap();
    assert!(log.2, "flagged ignored");

    // The inside of an ignored folder is never watched: a build never floods.
    write(&repo, "target/debug/demo", "rebuilt again\n");
    write(&repo, "sentinel-2.txt", "x\n");
    wait_for(&host, "sentinel-2.txt", "created");
    std::thread::sleep(WINDOW * 2);
    assert!(changes(&host)
        .iter()
        .all(|(path, ..)| !path.starts_with("target/") && !path.starts_with("node_modules/")));

    page.show_ignored(false);
    write(&repo, "build.log", "and again\n");
    write(&repo, "sentinel-3.txt", "x\n");
    wait_for(&host, "sentinel-3.txt", "created");
    std::thread::sleep(WINDOW * 2);
    let logs = changes(&host)
        .into_iter()
        .filter(|(path, ..)| path == "build.log")
        .count();
    assert_eq!(logs, 1, "closed again: no more relayed");
}

#[tokio::test]
async fn the_live_socket_is_refused_as_the_reads_are_before_any_watcher() {
    let dir = tempfile::tempdir().unwrap();
    let repo = repository(dir.path());
    let (api, host) = client(dir.path());
    host.run(RUN, &repo, true, Some(PROJECT));
    let path = format!("/ext/ide/v1/runs/{RUN}/live");

    let stranger = user("stranger");
    host.member(&stranger, "prj-other", Role::Developer);
    let (status, body) = api.as_actor(stranger).get(&path).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(body["error"], "operation_refused");

    let reader = user("reader");
    host.member(&reader, PROJECT, Role::Reader);
    host.withhold_ide_read(&reader);
    let (status, _) = api.as_actor(reader).get(&path).await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    host.run("archived", &repo, false, Some(PROJECT));
    let (status, body) = api.get("/ext/ide/v1/runs/archived/live").await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");

    // Allowed, but no WebSocket upgrade: refused by the upgrade, no watcher.
    let developer = user("dev");
    host.member(&developer, PROJECT, Role::Developer);
    let (status, body) = api.as_actor(developer).get(&path).await;
    assert!(status.is_client_error(), "{status} {body}");
    assert_ne!(status, StatusCode::FORBIDDEN);
    assert!(host.published().is_empty());
}
