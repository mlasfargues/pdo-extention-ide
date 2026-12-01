//! Who reads the files of a Run, at the HTTP seam: `run` × `read` and
//! `ide/worktree` × `read`, both aimed at the Run in its Projet, before
//! anything is looked at on disk; an archived Run refused with « worktree
//! supprimé à l'archivage »; and the toolbar's buttons the core greys.

mod common;

use common::{client, file, files, repository, search, tree, user, Role, PROJECT, RUN};
use pdo_ext_ide::access::ARCHIVED;
use pdo_ext_ide::Ide;
use pdo_extension_api::axum::http::StatusCode;
use pdo_extension_api::serde_json::{json, to_value};
use pdo_extension_api::{Extension, Operation, ResourceKind, Verb, GENERIC_REFUSAL};

#[tokio::test]
async fn a_reader_and_a_developer_of_the_projet_read_the_files() {
    let folder = tempfile::tempdir().unwrap();
    let repo = repository(folder.path());
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));

    for (who, role) in [("rita", Role::Reader), ("dev", Role::Developer)] {
        host.member(&user(who), PROJECT, role);
        let api = api.as_actor(user(who));
        let (status, _) = api.get(&tree("", false)).await;
        assert_eq!(status, StatusCode::OK, "{who}");
        let (status, content) = api.get(&file("src/lib.rs")).await;
        assert_eq!(status, StatusCode::OK, "{who}");
        assert_eq!(content["path"], "src/lib.rs");
        let (status, _) = api.get(&files("lib")).await;
        assert_eq!(status, StatusCode::OK, "{who}");
        let (status, _) = api.get(&search("answer", false, false)).await;
        assert_eq!(status, StatusCode::OK, "{who}");
    }

    // Both reads were asked, aimed at the Run, in its Projet.
    let asked: Vec<Operation> = host
        .asked()
        .into_iter()
        .filter(|(actor, _)| *actor == user("rita"))
        .map(|(_, operation)| operation)
        .collect();
    for resource in [
        ResourceKind::Run,
        ResourceKind::extension("ide", "worktree"),
    ] {
        let wanted = Operation::new(resource, Verb::Read)
            .on(RUN)
            .in_projects([PROJECT]);
        assert!(asked.contains(&wanted), "{wanted:?} not in {asked:?}");
    }
}

#[tokio::test]
async fn whom_may_not_read_the_run_learns_nothing_of_its_files() {
    let folder = tempfile::tempdir().unwrap();
    let repo = repository(folder.path());
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));
    host.member(&user("eve"), "prj-other", Role::Developer);
    let eve = api.as_actor(user("eve"));

    let mut answers = Vec::new();
    for path in [
        tree("", false),
        tree("node_modules", true),
        file("src/lib.rs"),
        file("src/no-such-file.rs"),
        file("../secret"),
        files("lib"),
        files(""),
        search("answer", false, false),
        search("(", false, true),
        format!("/ext/ide/v1/runs/{RUN}"),
    ] {
        let (status, body) = eve.get(&path).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{path}: {body}");
        assert_eq!(body["error"], "operation_refused", "{path}");
        assert_eq!(body["sentence"], GENERIC_REFUSAL, "{path}");
        answers.push(body);
    }
    assert!(
        answers.windows(2).all(|pair| pair[0] == pair[1]),
        "the same refusal, whatever the path: {answers:?}"
    );
}

#[tokio::test]
async fn reading_the_run_is_not_enough_without_the_read_of_the_extension() {
    let folder = tempfile::tempdir().unwrap();
    let repo = repository(folder.path());
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, true, Some(PROJECT));
    host.member(&user("guest"), PROJECT, Role::Reader);
    host.withhold_ide_read(&user("guest"));

    for path in [
        file("src/lib.rs"),
        files("lib"),
        search("answer", false, false),
    ] {
        let (status, body) = api.as_actor(user("guest")).get(&path).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{path}");
        assert_eq!(body["error"], "operation_refused", "{path}");
        assert_eq!(
            body["sentence"], "Vous ne pouvez pas ouvrir l'IDE lite de ce Projet.",
            "{path}"
        );
    }
}

#[tokio::test]
async fn an_archived_run_is_refused_with_its_sentence() {
    let folder = tempfile::tempdir().unwrap();
    let repo = repository(folder.path());
    let (api, host) = client(folder.path());
    host.run(RUN, &repo, false, Some(PROJECT));

    for path in [
        tree("", false),
        file("src/lib.rs"),
        files("lib"),
        search("answer", false, false),
        format!("/ext/ide/v1/runs/{RUN}"),
    ] {
        let (status, body) = api.get(&path).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{path}");
        assert_eq!(body["error"], "operation_refused");
        assert_eq!(body["sentence"], ARCHIVED);
    }
    assert!(ARCHIVED.contains("worktree supprimé à l'archivage"));
}

#[tokio::test]
async fn an_unknown_run_is_not_found_once_its_read_is_allowed() {
    let folder = tempfile::tempdir().unwrap();
    let (api, _host) = client(folder.path());
    let (status, body) = api.get("/ext/ide/v1/runs/nope/tree").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["error"], "not_found");
}

#[test]
fn the_run_toolbar_button_opens_the_page_and_greys_on_an_archived_run() {
    let ui = to_value(Ide::new().ui().unwrap()).unwrap();
    let contributions = ui["contributions"].as_array().unwrap();
    let page = &contributions[0];
    assert_eq!(page["location"], "topbar/end");
    assert_eq!(page["type"], "page");
    assert_eq!(page["component"], "IdePage");
    assert_eq!(
        page["when"],
        json!({ "any": [] }),
        "never an icon in the top bar"
    );

    let open = &contributions[1];
    assert_eq!(open["location"], "run/toolbar");
    assert_eq!(open["label"], "Ouvrir l'IDE lite");
    assert_eq!(
        open["when"],
        json!({ "not": { "eq": ["run.status", "archived"] } })
    );
    let archived = &contributions[2];
    assert_eq!(archived["location"], "run/toolbar");
    assert_eq!(
        archived["when"],
        json!({ "eq": ["run.status", "archived"] })
    );

    let commands = ui["commands"].as_array().unwrap();
    assert_eq!(
        commands[0]["operation"],
        json!({ "resource": "ide/worktree", "verb": "read" })
    );
    assert_eq!(
        commands[1]["operation"],
        json!({ "resource": "ide/worktree", "verb": { "action": "open_archived" } })
    );
    assert!(commands.iter().all(|c| c["export"] == "openIde"));
    assert_eq!(ui["bundle_url"], "/ext/ide/ui/ide.js");

    // What the core asks before rendering them, without a Run (the location
    // hands over no entity): the archived one is refused with the sentence.
    let ide = Ide::new();
    let actor = user("rita");
    let read = Operation::new(ResourceKind::extension("ide", "worktree"), Verb::Read);
    assert!(ide.authorize(&actor, &read).is_allowed());
    let greyed = Operation::new(
        ResourceKind::extension("ide", "worktree"),
        Verb::Action("open_archived".into()),
    );
    let refusal = ide.authorize(&actor, &greyed).into_result().unwrap_err();
    assert_eq!(refusal.sentence(), ARCHIVED);
}

#[test]
fn the_manifest_declares_the_worktree_ressource() {
    let manifest = to_value(Ide::new().manifest()).unwrap();
    assert_eq!(manifest["id"], "ide");
    assert_eq!(manifest["resources"][0]["kind"], "worktree");
    assert_eq!(
        manifest["resources"][0]["verbs"],
        json!(["read", "write", "open_archived"])
    );
}
