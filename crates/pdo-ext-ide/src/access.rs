//! Who may read the files of a Run (spec IIP-1, « Opérations »): the Actor
//! must be allowed to read the Run (`run` × `read`) **and** the Ressource of
//! the extension (`ide/worktree` × `read`), both aimed at the Run and placed
//! in its Projet. Then the Run must still have its worktree: an archived Run's
//! was deleted.
//!
//! The refusals come before anything is looked at on disk: a refused Actor
//! learns nothing of the Run's files.

use pdo_extension_api::{
    Authorization, Denied, Host, Operation, ResourceDeclaration, ResourceKind, RunWorktree, Verb,
};

use crate::ID;

/// The kind of the extension's Ressource: the worktree of a Run.
pub const WORKTREE: &str = "worktree";

/// The verb the archived Run's toolbar button declares: always refused, with
/// [`ARCHIVED`] (the core greys the button with that sentence; its question of
/// authorization carries no Run, see the crate's README).
pub const OPEN_ARCHIVED: &str = "open_archived";

/// The sentence of a refusal on a Run without worktree.
pub const ARCHIVED: &str = "Run archivé : worktree supprimé à l'archivage";

/// The Ressource `ide/worktree`.
pub fn resource() -> ResourceKind {
    ResourceKind::extension(ID, WORKTREE)
}

/// How the Manifest declares it to the core's catalogue.
pub fn declaration() -> ResourceDeclaration {
    ResourceDeclaration::new(WORKTREE, "Worktrees de Run", ["read", OPEN_ARCHIVED]).described(
        "Les fichiers du worktree d'un Run dans l'IDE lite ; la lecture exige aussi de lire le Run",
    )
}

/// The extension's own decision on an Operation (its `authorize`): a gesture
/// on the worktree of a Run that has none is refused, with [`ARCHIVED`].
/// Everything else is left to the other extensions (the Rôles are theirs).
pub fn decide(host: Option<&dyn Host>, operation: &Operation) -> Authorization {
    if operation.resource != resource() {
        return Authorization::Allow;
    }
    if operation.verb == Verb::Action(OPEN_ARCHIVED.into()) {
        return archived();
    }
    let worktree = host
        .zip(operation.target.as_deref())
        .and_then(|(host, run)| host.run_worktree(run));
    match worktree {
        Some(worktree) if !worktree.present => archived(),
        _ => Authorization::Allow,
    }
}

fn archived() -> Authorization {
    Authorization::deny("the worktree of the Run was deleted when it was archived").saying(ARCHIVED)
}

/// Why the worktree of a Run is not opened.
#[derive(Debug)]
pub enum Refused {
    /// Not allowed: answered as the core answers a refusal (403).
    Denied(Denied),
    /// The core knows no such Run (once the Actor was allowed to ask).
    UnknownRun,
}

/// The worktree of `run` for `actor`, once both reads are allowed and the
/// worktree is on disk.
pub fn open_for_read(
    host: &dyn Host,
    actor: &pdo_extension_api::Actor,
    run: &str,
) -> Result<RunWorktree, Refused> {
    let projects: Vec<String> = host.run_project(run).into_iter().collect();
    for operation in [
        Operation::new(ResourceKind::Run, Verb::Read),
        Operation::new(resource(), Verb::Read),
    ] {
        let operation = operation.on(run).in_projects(projects.clone());
        host.authorize(actor, &operation)
            .into_result()
            .map_err(Refused::Denied)?;
    }
    let worktree = host.run_worktree(run).ok_or(Refused::UnknownRun)?;
    if !worktree.present {
        // The extension's `authorize` already refused it in the core; said
        // again here for a Host that does not ask the extension.
        return Err(Refused::Denied(
            Denied::new("the worktree of the Run was deleted when it was archived")
                .saying(ARCHIVED),
        ));
    }
    Ok(worktree)
}

#[cfg(test)]
mod tests {
    use super::*;
    use pdo_extension_api::NeutralHost;

    #[test]
    fn the_archived_button_is_always_refused_with_its_sentence() {
        let operation = Operation::new(resource(), Verb::Action(OPEN_ARCHIVED.into()));
        let decision = decide(Some(&NeutralHost), &operation);
        assert_eq!(
            decision.into_result().unwrap_err().sentence(),
            ARCHIVED,
            "the sentence the core greys the button with"
        );
    }

    #[test]
    fn leaves_the_other_ressources_and_an_untargeted_read_to_others() {
        let run_read = Operation::new(ResourceKind::Run, Verb::Read).on("r1");
        assert!(decide(Some(&NeutralHost), &run_read).is_allowed());
        let untargeted = Operation::new(resource(), Verb::Read);
        assert!(decide(Some(&NeutralHost), &untargeted).is_allowed());
        assert!(
            decide(None, &untargeted.on("r1")).is_allowed(),
            "never started"
        );
    }
}
