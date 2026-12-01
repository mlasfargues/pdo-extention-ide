//! `ide`, the « IDE lite » extension: the files of a Worktree du Run in a
//! full-window page, opened from the Run's toolbar (IIP-1, ADR-0001 of
//! pdo-ide). This crate holds its routes (`/ext/ide/`), its rights and its UI
//! bundle (`ui/`, CodeMirror 6); a host composes it (`pdo::main_with`, the
//! development daemon `pdo-ide-dev`, acogni-driver).
//!
//! - `path_guard`: every path stays inside the worktree, `.git` never;
//! - `workspace`: the tree, one folder at a time, and a file's text and Empreinte;
//! - `search`: a file by its name (Ctrl+P), the lines that hold a text;
//! - `git`: the state of the changed files, and the Commit IDE (ADR-0002);
//! - `access`: who reads the files of a Run, and the refusal on an archived one;
//! - `live`: the watcher of a worktree open in a page, its batches on `/ws`;
//! - `http`: the routes; `ui`: the bundle and the icon.
//!
//! The core calls `start` (which keeps its Host), then `routes` and `ui`.

pub mod access;
pub mod git;
pub mod http;
pub mod live;
pub mod path_guard;
pub mod search;
pub mod ui;
pub mod workspace;

use std::sync::{Arc, OnceLock};

use pdo_extension_api::axum::Router;
use pdo_extension_api::{
    Actor, Authorization, Extension, ExtensionContext, Host, Manifest, NeutralHost, Operation,
    UiCommand, UiContribution, UiContributions, UiLocation, Verb, When,
};

/// The id of the extension: its routes `/ext/ide/`, the prefix of its
/// Ressource (`ide/worktree`).
pub const ID: &str = "ide";

/// The name shown.
pub const NAME: &str = "IDE lite";

/// The title of the Run toolbar's button (its tooltip).
pub const OPEN_TITLE: &str = "Ouvrir l'IDE lite";

/// The « IDE lite » extension.
#[derive(Default)]
pub struct Ide {
    host: OnceLock<Arc<dyn Host>>,
}

impl Ide {
    pub fn new() -> Self {
        Self::default()
    }

    fn host(&self) -> Arc<dyn Host> {
        self.host
            .get()
            .cloned()
            .unwrap_or_else(|| Arc::new(NeutralHost))
    }
}

impl Extension for Ide {
    /// The Manifest declares the Ressource `ide/worktree` to the core's
    /// catalogue: an extension of rights sets rights on it without knowing
    /// `ide`.
    fn manifest(&self) -> Manifest {
        Manifest::new(ID, NAME, env!("CARGO_PKG_VERSION")).with_resource(access::declaration())
    }

    fn start(&self, context: &ExtensionContext) {
        let _ = self.host.set(context.host.clone());
    }

    /// A gesture on the worktree of an archived Run is refused, with the
    /// sentence the core greys the toolbar's button with.
    fn authorize(&self, _actor: &Actor, operation: &Operation) -> Authorization {
        access::decide(self.host.get().map(|host| host.as_ref()), operation)
    }

    fn routes(&self) -> Option<Router> {
        Some(http::router(self.host()))
    }

    fn ui(&self) -> Option<UiContributions> {
        Some(contributions())
    }
}

/// What `ide` adds to the interface (validated mockup of IIP-1):
///
/// - the page, at `topbar/end` but **without icon in the top bar** (a `when`
///   that never holds): it opens only by its deep link,
///   `#/ext/ide/topbar/end/<run>`;
/// - the button « Ouvrir l'IDE lite » of a Run's toolbar, right before Review,
///   which opens that link. The question of authorization of a `run/toolbar`
///   action carries no Run, so an archived Run gets its own button, guarded by
///   an Operation the extension always refuses: greyed, its tooltip says
///   [`access::ARCHIVED`].
pub fn contributions() -> UiContributions {
    let icon = format!("/ext/{ID}{}", ui::ICON_PATH);
    let open = UiCommand::new("ide.open", OPEN_TITLE, ui::OPEN_EXPORT)
        .with_icon(&icon)
        .guarded_by(access::resource(), Verb::Read);
    let open_archived = UiCommand::new("ide.open-archived", OPEN_TITLE, ui::OPEN_EXPORT)
        .with_icon(&icon)
        .guarded_by(
            access::resource(),
            Verb::Action(access::OPEN_ARCHIVED.into()),
        );
    let archived = When::eq("run.status", "archived");
    UiContributions::bundle(format!("/ext/{ID}{}", ui::BUNDLE_PATH), ui::REACT_MAJOR)
        .contribute(
            UiContribution::page(UiLocation::TopbarEnd, "ide", NAME, ui::PAGE_COMPONENT)
                .with_icon(&icon)
                // No icon in the top bar: `any` of nothing never holds.
                .when(When::any([])),
        )
        .contribute(
            UiContribution::action(UiLocation::RunToolbar, "open", &open)
                .when(When::not(archived.clone())),
        )
        .contribute(
            UiContribution::action(UiLocation::RunToolbar, "open-archived", &open_archived)
                .when(archived),
        )
        .command(open)
        .command(open_archived)
        .importing_ui_module()
}
