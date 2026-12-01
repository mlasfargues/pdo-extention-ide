//! The tree and the files of a Worktree du Run at the HTTP seam, on a real git
//! repository: `.git` never shown, the Fichiers ignorés hidden by default and
//! flagged on demand, a file's text, Empreinte and flags, and the Path guard
//! (`..`, an absolute path, a symbolic link out of the worktree, `.git`).

mod common;

use common::{client, file, repository, tree, write, PROJECT, RUN};
use pdo_ext_ide::workspace::fingerprint;
use pdo_extension_api::axum::http::StatusCode;
use pdo_extension_api::serde_json::json;

#[tokio::test]
async fn the_tree_hides_git_and_the_ignored_files_by_default() {
    let folder = tempfile::tempdir().unwrap();
    let repo = repository(folder.path());
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));

    assert_eq!(
        api.names("", false).await,
        ["src", "ui", ".gitignore", "Cargo.toml"].map(String::from),
        "folders first, then files; no .git, node_modules, target nor build.log"
    );
    let (status, listing) = api.get(&tree("src", false)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        listing,
        json!({
            "path": "src",
            "ignored": false,
            "entries": [
                { "name": "lib.rs", "path": "src/lib.rs", "kind": "file", "ignored": false },
                { "name": "main.rs", "path": "src/main.rs", "kind": "file", "ignored": false },
            ],
        })
    );
}

#[tokio::test]
async fn the_toggle_shows_the_ignored_files_flagged() {
    let folder = tempfile::tempdir().unwrap();
    let repo = repository(folder.path());
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));

    let (status, listing) = api.get(&tree("", true)).await;
    assert_eq!(status, StatusCode::OK);
    let flags: Vec<(String, bool)> = listing["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| {
            (
                e["name"].as_str().unwrap().into(),
                e["ignored"].as_bool().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        flags,
        [
            ("node_modules", true),
            ("src", false),
            ("target", true),
            ("ui", false),
            (".gitignore", false),
            ("build.log", true),
            ("Cargo.toml", false),
        ]
        .map(|(name, ignored)| (name.to_string(), ignored))
    );

    // Inside an ignored folder, everything is ignored, and the folder says so.
    let (_, listing) = api.get(&tree("node_modules/left-pad", true)).await;
    assert_eq!(listing["ignored"], true);
    assert_eq!(listing["entries"][0]["ignored"], true);
    assert_eq!(
        api.names("node_modules/left-pad", false).await,
        Vec::<String>::new(),
        "hidden without the toggle"
    );
}

#[tokio::test]
async fn a_file_comes_with_its_empreinte_and_its_flags() {
    let folder = tempfile::tempdir().unwrap();
    let repo = repository(folder.path());
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));

    let text = "pub fn answer() -> u32 {\n    42\n}\n";
    let (status, content) = api.get(&file("src/lib.rs")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        content,
        json!({
            "path": "src/lib.rs",
            "size": text.len(),
            "fingerprint": fingerprint(text.as_bytes()),
            "binary": false,
            "too_large": false,
            "ignored": false,
            "content": text,
        })
    );

    let (_, ignored) = api.get(&file("node_modules/left-pad/index.js")).await;
    assert_eq!(ignored["ignored"], true, "read-only in the page");
    assert_eq!(ignored["content"], "module.exports = 1;\n");
}

#[tokio::test]
async fn a_binary_file_and_one_over_1_mo_are_not_sent() {
    let folder = tempfile::tempdir().unwrap();
    let repo = repository(folder.path());
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));
    let png = [0x89, b'P', b'N', b'G', 0, 0, 0, 13, 1, 2, 3];
    write(&repo, "assets/logo.png", png);
    let big = "a".repeat(1024 * 1024 + 1);
    write(&repo, "fixtures/big.txt", &big);
    write(&repo, "latin1.txt", [b'c', b'a', b'f', 0xe9]);

    let (status, binary) = api.get(&file("assets/logo.png")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(binary["binary"], true);
    assert_eq!(binary["too_large"], false);
    assert_eq!(binary["size"], png.len());
    assert_eq!(binary["content"], json!(null));
    assert_eq!(binary["fingerprint"], fingerprint(&png));

    let (_, large) = api.get(&file("fixtures/big.txt")).await;
    assert_eq!(large["too_large"], true);
    assert_eq!(large["size"], big.len());
    assert_eq!(large["content"], json!(null));
    assert_eq!(large["fingerprint"], fingerprint(big.as_bytes()));

    let (_, latin1) = api.get(&file("latin1.txt")).await;
    assert_eq!(latin1["binary"], true, "not UTF-8: not shown as text");
}

#[tokio::test]
async fn a_path_out_of_the_worktree_or_into_git_is_refused() {
    let folder = tempfile::tempdir().unwrap();
    let repo = repository(folder.path());
    std::fs::write(folder.path().join("secret.txt"), "outside\n").unwrap();
    std::fs::create_dir_all(folder.path().join("elsewhere")).unwrap();
    std::os::unix::fs::symlink(folder.path().join("secret.txt"), repo.join("leak.txt")).unwrap();
    std::os::unix::fs::symlink(folder.path().join("elsewhere"), repo.join("leak-dir")).unwrap();
    std::os::unix::fs::symlink(repo.join(".git"), repo.join("git-link")).unwrap();
    std::os::unix::fs::symlink(repo.join("src/lib.rs"), repo.join("lib-link.rs")).unwrap();
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));

    for path in [
        "../secret.txt",
        "src/../../secret.txt",
        "/etc/passwd",
        ".git/config",
        ".git",
        "leak.txt",
        "leak-dir",
        "git-link/HEAD",
        "git-link",
    ] {
        let (status, body) = api.get(&file(path)).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{path}: {body}");
        assert_eq!(body["error"], "path_refused", "{path}");
        let (status, body) = api.get(&tree(path, true)).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{path}: {body}");
        assert_eq!(body["error"], "path_refused", "{path}");
    }
    // Refused before the disk is looked at: the same answer for what is not there.
    let (status, body) = api.get(&file("../no-such-file")).await;
    assert_eq!(
        (status, &body["error"]),
        (StatusCode::FORBIDDEN, &json!("path_refused"))
    );
    let (status, body) = api.get(&file(".git/no-such-file")).await;
    assert_eq!(
        (status, &body["error"]),
        (StatusCode::FORBIDDEN, &json!("path_refused"))
    );

    // A link that stays inside reads as its target; the others are not listed.
    let (status, content) = api.get(&file("lib-link.rs")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(content["content"], "pub fn answer() -> u32 {\n    42\n}\n");
    let names = api.names("", true).await;
    assert!(names.contains(&"lib-link.rs".to_string()), "{names:?}");
    for hidden in ["leak.txt", "leak-dir", "git-link", ".git"] {
        assert!(
            !names.contains(&hidden.to_string()),
            "{hidden} listed: {names:?}"
        );
    }
}

#[tokio::test]
async fn what_is_not_there_or_not_a_file_says_so() {
    let folder = tempfile::tempdir().unwrap();
    let repo = repository(folder.path());
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));

    let (status, body) = api.get(&file("src/missing.rs")).await;
    assert_eq!(
        (status, &body["error"]),
        (StatusCode::NOT_FOUND, &json!("not_found"))
    );
    let (status, body) = api.get(&file("src")).await;
    assert_eq!(
        (status, &body["error"]),
        (StatusCode::BAD_REQUEST, &json!("invalid"))
    );
    let (status, body) = api.get(&tree("src/lib.rs", false)).await;
    assert_eq!(
        (status, &body["error"]),
        (StatusCode::BAD_REQUEST, &json!("invalid"))
    );
    let (status, _) = api.get(&format!("/ext/ide/v1/runs/{RUN}/file")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "no path");
}

#[tokio::test]
async fn the_run_says_its_branch_and_the_bundle_is_served() {
    let folder = tempfile::tempdir().unwrap();
    let repo = repository(folder.path());
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));

    let (status, mut run) = api.get(&format!("/ext/ide/v1/runs/{RUN}")).await;
    assert_eq!(status, StatusCode::OK);
    // Who a Commit IDE is signed by: see tests/commit.rs.
    let author = run.as_object_mut().unwrap().remove("author").unwrap();
    assert!(author["name"].is_string() && author["email"].is_string());
    assert_eq!(
        run,
        json!({
            "run": RUN,
            "branch": format!("pdo/run-{RUN}"),
            "writable": true,
            "read_only_reason": null,
        })
    );
    let (status, home) = api.get("/ext/ide").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(home, json!({ "id": "ide", "versions": ["v1"] }));
    let (status, _) = api.get("/ext/ide/ui/ide.js").await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = api.get("/ext/ide/icon.svg").await;
    assert_eq!(status, StatusCode::OK);
}
