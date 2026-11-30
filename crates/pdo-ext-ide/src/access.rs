//! Who may read and who may write the files of a Run (spec IIP-1,
//! « Opérations »): to read, the Actor must be allowed to read the Run (`run`
//! × `read`) **and** the Ressource of the extension (`ide/worktree` ×
//! `read`), both aimed at the Run and placed in its Projet. Then the Run must
//! still have its worktree: an archived Run's was deleted.
//!
//! To write (save, create, rename, delete), the Actor must also be allowed
//! `ide/worktree` × `write` on the Run: [`decide_write`] is the one decision
//! point every write route goes through, and the one the page asks to know
//! whether it is read-only. The core grants it when no extension of rights
//! refuses it: without iam, whoever reads writes. The Rôles (Reader read-only)
//! are an extension of rights' to set on this Operation.
//!
//! The refusals come before anything is looked at on disk: a refused Actor
//! learns nothing of the Run's files.
//!
//! A Commit IDE is a write: it goes through the same decision point. Its
//! author is the Actor, as [`author_of`] names them.

use pdo_extension_api::{
    Actor, Authorization, Denied, Host, Operation, ResourceDeclaration, ResourceKind, RunWorktree,
    Verb,
};

use crate::git::Author;
use crate::ID;

/// The kind of the extension's Ressource: the worktree of a Run.
pub const WORKTREE: &str = "worktree";

/// The verb of every write on the worktree: save, create, rename, delete,
/// commit.
pub const WRITE: &str = "write";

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
    ResourceDeclaration::new(WORKTREE, "Worktrees de Run", ["read", WRITE, OPEN_ARCHIVED])
        .described(
            "Les fichiers du worktree d'un Run dans l'IDE lite ; la lecture exige aussi de lire \
             le Run, l'écriture (sauvegarde, création, renommage, suppression, commit) aussi de \
             lire les fichiers",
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

/// The Operation of writing in the worktree of `run`.
pub fn write_operation(host: &dyn Host, run: &str) -> Operation {
    Operation::new(resource(), Verb::Action(WRITE.into()))
        .on(run)
        .in_projects(host.run_project(run))
}

/// The decision point of the writes: whether `actor` may write in the
/// worktree of `run`, once they may read it. What every write route asks, and
/// what the page shows (read-only, with the refusal's sentence).
pub fn decide_write(host: &dyn Host, actor: &Actor, run: &str) -> Result<(), Denied> {
    host.authorize(actor, &write_operation(host, run))
        .into_result()
}

/// The worktree of `run` for `actor`, once the reads and the write are
/// allowed and the worktree is on disk.
pub fn open_for_write(host: &dyn Host, actor: &Actor, run: &str) -> Result<RunWorktree, Refused> {
    let worktree = open_for_read(host, actor, run)?;
    decide_write(host, actor, run).map_err(Refused::Denied)?;
    Ok(worktree)
}

/// The worktree of `run` for `actor`, once both reads are allowed and the
/// worktree is on disk.
pub fn open_for_read(host: &dyn Host, actor: &Actor, run: &str) -> Result<RunWorktree, Refused> {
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

/// The name a commit is signed with when the core gives the local operator
/// none and the daemon has no git identity.
pub const LOCAL_OPERATOR: &str = "Opérateur local";

/// The author of a Commit IDE made by `actor` (ADR-0002): the name the core
/// gives them (`Host::display_name`, an identity extension's).
///
/// - The local operator (no identity extension, the development daemon) is
///   the person at the keyboard of the daemon's machine: they sign with its
///   git identity (`daemon`), under the name the core gives them if it gives
///   one. Author and committer are then the same person.
/// - A person an identity extension names: their display name. The core's
///   API gives no e-mail: until iam gives it (IIP-8), the e-mail is
///   `<id>@<namespace>.invalid`, which names the Actor and never a mailbox.
pub fn author_of(host: &dyn Host, actor: &Actor, daemon: Option<Author>) -> Author {
    let shown = host.display_name(actor).map(|display| display.name);
    match actor {
        Actor::LocalOperator => {
            let daemon = daemon.unwrap_or_else(|| Author {
                name: LOCAL_OPERATOR.into(),
                email: "local-operator@pdo.invalid".into(),
            });
            Author {
                name: shown.unwrap_or(daemon.name),
                email: daemon.email,
            }
        }
        Actor::Identified { namespace, id } => Author {
            name: shown.unwrap_or_else(|| id.clone()),
            email: format!("{id}@{namespace}.invalid"),
        },
        // An agent, a trigger: never at the page, named by their kind.
        other => Author {
            name: shown.unwrap_or_else(|| other.kind().to_string()),
            email: format!("{}@pdo.invalid", other.kind()),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pdo_extension_api::NeutralHost;

    #[test]
    fn the_local_operator_signs_with_the_daemons_identity() {
        let daemon = Author {
            name: "Alice Martin".into(),
            email: "alice@example.org".into(),
        };
        assert_eq!(
            author_of(&NeutralHost, &Actor::LocalOperator, Some(daemon.clone())),
            daemon
        );
        let unknown = author_of(&NeutralHost, &Actor::LocalOperator, None);
        assert_eq!(unknown.name, LOCAL_OPERATOR);
    }

    #[test]
    fn a_person_signs_with_the_name_the_core_gives() {
        let actor = Actor::Identified {
            namespace: "iam".into(),
            id: "u-42".into(),
        };
        let author = author_of(&NeutralHost, &actor, None);
        assert_eq!(author.name, "u-42", "no display name: the id");
        assert_eq!(author.email, "u-42@iam.invalid");
    }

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
