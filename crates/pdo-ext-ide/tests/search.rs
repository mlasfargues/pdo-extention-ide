//! Finding a file of the Worktree du Run at the HTTP seam, on a real git
//! repository (IIP-7): by its name for the Ctrl+P palette, by its text for the
//! Recherche panel. Neither returns a Fichier ignoré nor `.git`; the text
//! search leaves out a binary file and one over 1 Mo; both stop at their cap
//! and say so.

mod common;

use std::process::Command;

use common::{client, files, repository, search, write, PROJECT, RUN};
use pdo_ext_ide::search::{NAME_LIMIT, TEXT_LIMIT};
use pdo_ext_ide::workspace::MAX_FILE_BYTES;
use pdo_extension_api::axum::http::StatusCode;
use pdo_extension_api::serde_json::{json, Value};

fn paths(found: &Value) -> Vec<String> {
    found["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["path"].as_str().unwrap().to_string())
        .collect()
}

fn lines(found: &Value) -> Vec<(String, u64)> {
    found["matches"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| {
            (
                m["path"].as_str().unwrap().to_string(),
                m["line"].as_u64().unwrap(),
            )
        })
        .collect()
}

fn git(repo: &std::path::Path, args: &[&str]) {
    let status = Command::new("git")
        .args(["-c", "user.name=t", "-c", "user.email=t@example.org"])
        .args(args)
        .current_dir(repo)
        .status()
        .unwrap();
    assert!(status.success(), "git {args:?}");
}

#[tokio::test]
async fn a_file_is_found_by_part_of_its_name_the_ignored_ones_aside() {
    let folder = tempfile::tempdir().unwrap();
    let repo = repository(folder.path());
    write(&repo, "crates/ide/src/path_guard.rs", "// guard\n");
    write(&repo, "docs/adr/0002-un-commit.md", "# ADR\n");
    write(&repo, "node_modules/guard/index.js", "guard\n");
    write(&repo, ".git/guard-notes", "guard\n");
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));

    let (status, found) = api.get(&files("guard")).await;
    assert_eq!(status, StatusCode::OK, "{found}");
    assert_eq!(paths(&found), ["crates/ide/src/path_guard.rs"]);
    assert_eq!(found["truncated"], false);
    assert_eq!(found["limit"], NAME_LIMIT);

    // Approximate: the letters in order; the name beats the folders.
    let (_, found) = api.get(&files("pgrd")).await;
    assert_eq!(paths(&found), ["crates/ide/src/path_guard.rs"]);
    let (_, found) = api.get(&files("adr 0002")).await;
    assert_eq!(paths(&found), ["docs/adr/0002-un-commit.md"]);
    let (_, found) = api.get(&files("lib")).await;
    assert_eq!(paths(&found)[0], "src/lib.rs");

    let (_, found) = api.get(&files("log")).await;
    assert!(!paths(&found).contains(&"build.log".to_string()), "ignored");
}

#[tokio::test]
async fn without_a_query_the_changed_files_come_with_their_git_state() {
    let folder = tempfile::tempdir().unwrap();
    let repo = repository(folder.path());
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-q", "-m", "init"]);
    write(&repo, "src/lib.rs", "pub fn answer() -> u32 {\n    43\n}\n");
    write(&repo, "src/new.rs", "// new\n");
    write(&repo, "target/debug/other", "ignored\n");
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));

    let (status, found) = api.get(&files("")).await;
    assert_eq!(status, StatusCode::OK, "{found}");
    assert_eq!(
        found["files"],
        json!([
            { "path": "src/lib.rs", "status": "M" },
            { "path": "src/new.rs", "status": "U" },
        ])
    );
    let (_, found) = api.get(&files("main")).await;
    assert_eq!(
        found["files"],
        json!([{ "path": "src/main.rs", "status": null }])
    );
}

#[tokio::test]
async fn the_name_search_stops_at_its_cap_and_says_so() {
    let folder = tempfile::tempdir().unwrap();
    let repo = repository(folder.path());
    for index in 0..=NAME_LIMIT {
        write(&repo, &format!("many/widget_{index:02}.rs"), "\n");
    }
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));

    let (_, found) = api.get(&files("widget")).await;
    assert_eq!(paths(&found).len(), NAME_LIMIT);
    assert_eq!(found["truncated"], true);
    let (_, found) = api.get(&files("widget_0")).await;
    assert_eq!(found["truncated"], false, "10 files");
}

#[tokio::test]
async fn the_text_search_lists_each_line_with_its_occurrences() {
    let folder = tempfile::tempdir().unwrap();
    let repo = repository(folder.path());
    write(
        &repo,
        "src/a.rs",
        "fn one() {}\n    let needle = Needle::new(); // needle\n",
    );
    write(&repo, "src/b.rs", "// nothing\n// nothing\nneedle\n");
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));

    let (status, found) = api.get(&search("needle", false, false)).await;
    assert_eq!(status, StatusCode::OK, "{found}");
    assert_eq!(
        lines(&found),
        [("src/a.rs".to_string(), 2), ("src/b.rs".to_string(), 3)]
    );
    assert_eq!(
        found["matches"][0],
        json!({
            "path": "src/a.rs",
            "line": 2,
            "column": 9,
            "length": 6,
            "fragments": [
                { "text": "let ", "hit": false },
                { "text": "needle", "hit": true },
                { "text": " = ", "hit": false },
                { "text": "Needle", "hit": true },
                { "text": "::new(); // ", "hit": false },
                { "text": "needle", "hit": true },
            ],
        })
    );
    assert_eq!(found["truncated"], false);

    // Case respected: « Needle » only.
    let (_, found) = api.get(&search("Needle", true, false)).await;
    assert_eq!(lines(&found), [("src/a.rs".to_string(), 2)]);
    assert_eq!(found["matches"][0]["column"], 18);

    // A regular expression, and the same text taken literally.
    let (_, found) = api.get(&search("fn o\\w+\\(", false, true)).await;
    assert_eq!(lines(&found), [("src/a.rs".to_string(), 1)]);
    let (_, found) = api.get(&search("fn o\\w+\\(", false, false)).await;
    assert!(lines(&found).is_empty());
}

#[tokio::test]
async fn the_text_search_leaves_out_ignored_git_binary_and_big_files() {
    let folder = tempfile::tempdir().unwrap();
    let repo = repository(folder.path());
    write(&repo, "src/kept.rs", "marker\n");
    write(&repo, "node_modules/dep/index.js", "marker\n");
    write(&repo, "build.log", "marker\n");
    write(&repo, ".git/marker-notes", "marker\n");
    write(&repo, "assets/logo.png", b"marker\0binary");
    write(&repo, "assets/latin1.txt", b"marker \xe9t\xe9\n");
    let mut big = "marker\n".repeat(10);
    big.push_str(&"x".repeat(MAX_FILE_BYTES as usize));
    write(&repo, "fixtures/big.txt", big);
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));

    let (status, found) = api.get(&search("marker", false, false)).await;
    assert_eq!(status, StatusCode::OK, "{found}");
    assert_eq!(lines(&found), [("src/kept.rs".to_string(), 1)]);
}

#[tokio::test]
async fn the_text_search_stops_at_its_cap_and_says_so() {
    let folder = tempfile::tempdir().unwrap();
    let repo = repository(folder.path());
    write(&repo, "src/many.txt", "hit\n".repeat(TEXT_LIMIT));
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));

    let (_, found) = api.get(&search("hit", false, false)).await;
    assert_eq!(found["matches"].as_array().unwrap().len(), TEXT_LIMIT);
    assert_eq!(found["truncated"], false, "exactly the cap");
    assert_eq!(found["limit"], TEXT_LIMIT);

    write(&repo, "src/one-more.txt", "hit\n");
    let (_, found) = api.get(&search("hit", false, false)).await;
    assert_eq!(found["matches"].as_array().unwrap().len(), TEXT_LIMIT);
    assert_eq!(found["truncated"], true);
}

#[tokio::test]
async fn a_short_query_and_an_invalid_pattern_are_refused() {
    let folder = tempfile::tempdir().unwrap();
    let repo = repository(folder.path());
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));

    let (status, body) = api.get(&search("a", false, false)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"], "invalid");
    let (status, body) = api.get(&search("(unclosed", false, true)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body["message"]
        .as_str()
        .unwrap()
        .contains("regular expression"));
    let (status, found) = api.get(&search("(unclosed", false, false)).await;
    assert_eq!(status, StatusCode::OK, "literal: {found}");
}
