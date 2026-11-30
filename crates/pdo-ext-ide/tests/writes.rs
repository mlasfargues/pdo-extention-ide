//! The writes of the IDE lite at the HTTP seam, on a real git repository: the
//! one decision point (`ide/worktree` × `write`) granted by default and
//! refused on every write route; the save guarded by the Empreinte (a stale
//! one is a conflict, « écraser » forces); the creation, the rename and the
//! deletion of files and folders; the Path guard on every write; the binary,
//! over 1 Mo and ignored files never written.

mod common;

use std::fs;

use common::{client, file, repository, user, write, Role, PROJECT, RUN};
use pdo_ext_ide::workspace::fingerprint;
use pdo_extension_api::axum::http::StatusCode;
use pdo_extension_api::serde_json::{json, Value};
use pdo_extension_api::{Operation, ResourceKind, Verb};

const LIB: &str = "pub fn answer() -> u32 {\n    42\n}\n";

fn run_path() -> String {
    format!("/ext/ide/v1/runs/{RUN}")
}

#[tokio::test]
async fn without_rights_extension_whoever_reads_writes() {
    let folder = tempfile::tempdir().unwrap();
    let repo = repository(folder.path());
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));

    let (status, run) = api.get(&run_path()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(run["writable"], true);
    assert_eq!(run["read_only_reason"], Value::Null);

    let edited = "pub fn answer() -> u32 {\n    43\n}\n";
    let (status, saved) = api
        .save(
            "src/lib.rs",
            edited,
            Some(&fingerprint(LIB.as_bytes())),
            false,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{saved}");
    assert_eq!(fs::read_to_string(repo.join("src/lib.rs")).unwrap(), edited);
    assert_eq!(saved["fingerprint"], fingerprint(edited.as_bytes()));
    assert_eq!(saved["content"], edited);

    // The write was asked, aimed at the Run, in its Projet.
    let wanted = Operation::new(
        ResourceKind::extension("ide", "worktree"),
        Verb::Action("write".into()),
    )
    .on(RUN)
    .in_projects([PROJECT]);
    assert!(host.asked().iter().any(|(_, op)| *op == wanted));
}

#[tokio::test]
async fn a_developer_writes_and_a_refused_write_is_refused_on_every_route() {
    let folder = tempfile::tempdir().unwrap();
    let repo = repository(folder.path());
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));
    host.member(&user("dev"), PROJECT, Role::Developer);
    host.member(&user("rita"), PROJECT, Role::Reader);
    host.withhold_write(&user("rita"));

    let dev = api.as_actor(user("dev"));
    let (_, run) = dev.get(&run_path()).await;
    assert_eq!(run["writable"], true);
    let (status, _) = dev.create("src/new.rs", "file").await;
    assert_eq!(status, StatusCode::CREATED);

    let rita = api.as_actor(user("rita"));
    let sentence = "Lecture seule : vous pouvez lire ce Run, pas le modifier.";
    let (status, run) = rita.get(&run_path()).await;
    assert_eq!(status, StatusCode::OK, "she still reads");
    assert_eq!(run["writable"], false);
    assert_eq!(run["read_only_reason"], sentence);
    let (status, _) = rita.get(&file("src/lib.rs")).await;
    assert_eq!(status, StatusCode::OK);

    let lib = fingerprint(LIB.as_bytes());
    for (status, body) in [
        rita.save("src/lib.rs", "x", Some(&lib), false).await,
        rita.save("src/lib.rs", "x", None, true).await,
        rita.create("src/other.rs", "file").await,
        rita.create("docs", "dir").await,
        rita.rename("src/main.rs", "src/start.rs").await,
        rita.delete("src/main.rs").await,
        // Refused before the path is looked at.
        rita.delete("../secret").await,
    ] {
        assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
        assert_eq!(body["error"], "operation_refused");
        assert_eq!(body["sentence"], sentence);
    }
    assert_eq!(fs::read_to_string(repo.join("src/lib.rs")).unwrap(), LIB);
    assert!(repo.join("src/main.rs").exists());
    assert!(!repo.join("src/other.rs").exists());
    assert!(!repo.join("docs").exists());
}

#[tokio::test]
async fn a_stale_empreinte_is_a_conflict_and_ecraser_forces() {
    let folder = tempfile::tempdir().unwrap();
    let repo = repository(folder.path());
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));

    let (_, read) = api.get(&file("src/lib.rs")).await;
    let read_with = read["fingerprint"].as_str().unwrap().to_string();
    // An agent writes the file meanwhile.
    let agent = "pub fn answer() -> u32 {\n    7\n}\n";
    write(&repo, "src/lib.rs", agent);

    let mine = "// ma correction locale\n";
    let (status, body) = api.save("src/lib.rs", mine, Some(&read_with), false).await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["error"], "conflict");
    assert_eq!(body["fingerprint"], fingerprint(agent.as_bytes()));
    assert_eq!(fs::read_to_string(repo.join("src/lib.rs")).unwrap(), agent);

    let (status, body) = api.save("src/lib.rs", mine, None, false).await;
    assert_eq!(
        status,
        StatusCode::BAD_REQUEST,
        "no Empreinte, no force: {body}"
    );

    let (status, saved) = api.save("src/lib.rs", mine, Some(&read_with), true).await;
    assert_eq!(status, StatusCode::OK, "{saved}");
    assert_eq!(fs::read_to_string(repo.join("src/lib.rs")).unwrap(), mine);
    assert_eq!(saved["fingerprint"], fingerprint(mine.as_bytes()));

    // A file deleted meanwhile: a conflict without Empreinte; forced, it comes back.
    fs::remove_file(repo.join("src/main.rs")).unwrap();
    let main = fingerprint(b"fn main() {}\n");
    let (status, body) = api
        .save("src/main.rs", "fn main() {}\n", Some(&main), false)
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["fingerprint"], Value::Null);
    let (status, _) = api
        .save("src/main.rs", "fn main() {}\n", Some(&main), true)
        .await;
    assert_eq!(status, StatusCode::OK);
    assert!(repo.join("src/main.rs").exists());
}

#[cfg(unix)]
#[tokio::test]
async fn a_save_keeps_the_permissions_of_the_file() {
    use std::os::unix::fs::PermissionsExt;
    let folder = tempfile::tempdir().unwrap();
    let repo = repository(folder.path());
    write(&repo, "run.sh", "#!/bin/sh\n");
    fs::set_permissions(repo.join("run.sh"), fs::Permissions::from_mode(0o755)).unwrap();
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));

    let (status, _) = api
        .save(
            "run.sh",
            "#!/bin/sh\necho ok\n",
            Some(&fingerprint(b"#!/bin/sh\n")),
            false,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let mode = fs::metadata(repo.join("run.sh"))
        .unwrap()
        .permissions()
        .mode();
    assert_eq!(mode & 0o777, 0o755);
    let leftovers: Vec<_> = fs::read_dir(&repo)
        .unwrap()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_name().to_string_lossy().contains(".ide-"))
        .collect();
    assert!(leftovers.is_empty(), "{leftovers:?}");
}

#[tokio::test]
async fn files_and_folders_are_created_renamed_and_deleted() {
    let folder = tempfile::tempdir().unwrap();
    let repo = repository(folder.path());
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));

    let (status, entry) = api.create("src/notes.md", "file").await;
    assert_eq!(status, StatusCode::CREATED, "{entry}");
    assert_eq!(
        entry,
        json!({ "name": "notes.md", "path": "src/notes.md", "kind": "file", "ignored": false })
    );
    assert_eq!(fs::read_to_string(repo.join("src/notes.md")).unwrap(), "");
    let (status, entry) = api.create("docs/adr", "dir").await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(entry["kind"], "dir");
    assert!(repo.join("docs/adr").is_dir());
    let (status, _) = api.create("ui/new/deep.ts", "file").await;
    assert_eq!(
        status,
        StatusCode::CREATED,
        "the folders on its way created"
    );
    assert!(repo.join("ui/new/deep.ts").is_file());

    let (status, body) = api.create("src/lib.rs", "file").await;
    assert_eq!(
        (status, &body["error"]),
        (StatusCode::CONFLICT, &json!("exists"))
    );
    let (status, body) = api.create("Cargo.toml/inside", "file").await;
    assert_eq!(
        (status, &body["error"]),
        (StatusCode::BAD_REQUEST, &json!("invalid"))
    );

    let (status, entry) = api.rename("src/notes.md", "src/README.md").await;
    assert_eq!(status, StatusCode::OK, "{entry}");
    assert_eq!(entry["path"], "src/README.md");
    assert!(!repo.join("src/notes.md").exists());
    assert!(repo.join("src/README.md").exists());
    let (status, entry) = api.rename("docs", "documentation").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(entry["kind"], "dir");
    assert!(repo.join("documentation/adr").is_dir());
    let (status, body) = api.rename("src/main.rs", "src/lib.rs").await;
    assert_eq!(
        (status, &body["error"]),
        (StatusCode::CONFLICT, &json!("exists"))
    );
    let (status, body) = api.rename("src", "src/inner").await;
    assert_eq!(
        (status, &body["error"]),
        (StatusCode::BAD_REQUEST, &json!("invalid"))
    );
    let (status, body) = api.rename("src/missing.rs", "src/found.rs").await;
    assert_eq!(
        (status, &body["error"]),
        (StatusCode::NOT_FOUND, &json!("not_found"))
    );

    let (status, _) = api.delete("src/main.rs").await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(!repo.join("src/main.rs").exists());
    let (status, _) = api.delete("ui").await;
    assert_eq!(status, StatusCode::NO_CONTENT, "a folder and all it holds");
    assert!(!repo.join("ui").exists());
    let (status, body) = api.delete("src/main.rs").await;
    assert_eq!(
        (status, &body["error"]),
        (StatusCode::NOT_FOUND, &json!("not_found"))
    );
    let (status, body) = api.delete("").await;
    assert_eq!(
        (status, &body["error"]),
        (StatusCode::BAD_REQUEST, &json!("invalid"))
    );
    assert!(repo.exists(), "never the worktree itself");
}

#[tokio::test]
async fn every_write_goes_through_the_path_guard() {
    let folder = tempfile::tempdir().unwrap();
    let repo = repository(folder.path());
    fs::write(folder.path().join("secret.txt"), "outside\n").unwrap();
    fs::create_dir_all(folder.path().join("elsewhere")).unwrap();
    std::os::unix::fs::symlink(folder.path().join("secret.txt"), repo.join("leak.txt")).unwrap();
    std::os::unix::fs::symlink(folder.path().join("elsewhere"), repo.join("leak-dir")).unwrap();
    std::os::unix::fs::symlink(repo.join(".git"), repo.join("git-link")).unwrap();
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));

    let refused = |(status, body): (StatusCode, Value), what: &str| {
        assert_eq!(status, StatusCode::FORBIDDEN, "{what}: {body}");
        assert_eq!(body["error"], "path_refused", "{what}");
    };
    for path in [
        "../secret.txt",
        "/etc/passwd",
        ".git/config",
        "leak.txt",
        "git-link/HEAD",
    ] {
        refused(api.save(path, "x", None, true).await, path);
    }
    for path in [
        "../new.txt",
        "/tmp/new.txt",
        ".git/hooks/pre-commit",
        "src/.git",
        "leak-dir/new.txt",
        "git-link/new",
    ] {
        refused(api.create(path, "file").await, path);
        refused(api.rename("src/main.rs", path).await, path);
    }
    for path in [
        "../secret.txt",
        ".git",
        ".git/HEAD",
        "leak.txt",
        "leak-dir",
        "git-link/HEAD",
    ] {
        refused(api.rename(path, "src/stolen").await, path);
        refused(api.delete(path).await, path);
    }
    assert_eq!(
        fs::read_to_string(folder.path().join("secret.txt")).unwrap(),
        "outside\n"
    );
    assert!(repo.join(".git/HEAD").exists());
    assert!(repo.join("src/main.rs").exists());
    assert!(!folder.path().join("new.txt").exists());
    assert!(!folder.path().join("elsewhere/new.txt").exists());
}

#[tokio::test]
async fn binary_large_and_ignored_files_are_not_editable() {
    let folder = tempfile::tempdir().unwrap();
    let repo = repository(folder.path());
    let png = [0x89, b'P', b'N', b'G', 0, 0, 0, 13];
    write(&repo, "assets/logo.png", png);
    let big = "a".repeat(1024 * 1024 + 1);
    write(&repo, "fixtures/big.txt", &big);
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));

    let not_editable = |(status, body): (StatusCode, Value), what: &str| {
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{what}: {body}");
        assert_eq!(body["error"], "not_editable", "{what}");
    };
    not_editable(
        api.save("assets/logo.png", "text", Some(&fingerprint(&png)), false)
            .await,
        "binary",
    );
    not_editable(
        api.save("fixtures/big.txt", "small", None, true).await,
        "over 1 Mo",
    );
    not_editable(
        api.save("src/lib.rs", &"b".repeat(1024 * 1024 + 1), None, true)
            .await,
        "new content over 1 Mo",
    );
    not_editable(api.save("src/lib.rs", "a\0b", None, true).await, "NUL");
    not_editable(
        api.save(
            "node_modules/left-pad/index.js",
            "x",
            Some(&fingerprint(b"module.exports = 1;\n")),
            false,
        )
        .await,
        "ignored",
    );
    not_editable(
        api.create("debug.log", "file").await,
        "creates an ignored file",
    );
    not_editable(
        api.rename("build.log", "kept.txt").await,
        "renames an ignored file",
    );
    not_editable(
        api.rename("src/main.rs", "target/main.rs").await,
        "into an ignored folder",
    );
    not_editable(
        api.delete("node_modules").await,
        "deletes an ignored folder",
    );
    assert!(repo.join("node_modules/left-pad/index.js").exists());
    assert_eq!(fs::read(repo.join("assets/logo.png")).unwrap(), png);
}

#[test]
fn the_manifest_declares_the_write() {
    use pdo_extension_api::serde_json::to_value;
    use pdo_extension_api::Extension;
    let manifest = to_value(pdo_ext_ide::Ide::new().manifest()).unwrap();
    assert_eq!(
        manifest["resources"][0]["verbs"],
        json!(["read", "write", "open_archived"])
    );
}
