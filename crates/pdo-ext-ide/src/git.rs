//! What the IDE lite reads of git and the one thing it writes there: the
//! state of the changed files (the markers `M`, `A`, `D`, `R`, `U`), and the
//! Commit IDE (ADR-0002).
//!
//! A Commit IDE holds the checked paths only, as they are on disk, on top of
//! the Run's branch. It is built in an index of its own, never by `git add`:
//! what the agents staged in the shared index stays as it is. Once the branch
//! moved, the entries of the committed paths (and those alone) are set to
//! what was committed, as `git commit --only <paths>` does, so that the next
//! commit of an agent does not undo it. The shared index is held locked
//! (`index.lock`, git's own protocol) from the start to the end: when an
//! agent holds it, the commit is refused as [`CommitError::Locked`], nothing
//! is committed, and it can be tried again.
//!
//! The author is the Utilisateur (see [`Author`]); the committer, the git
//! identity of the daemon.
//!
//! Blocking (git): the routes call it off the async threads.

use std::collections::{BTreeSet, HashMap};
use std::ffi::OsStr;
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::Serialize;

use crate::path_guard::{PathError, Worktree};

/// The committer when the daemon has no git identity of its own.
pub const FALLBACK_COMMITTER: (&str, &str) = ("PDO", "pdo@localhost");

/// A changed file and its marker.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FileStatus {
    pub path: String,
    /// One letter: `M` modified, `A` added, `D` deleted, `R` renamed, `C`
    /// copied, `U` untracked.
    pub status: String,
}

/// The changed files of the worktree, by path.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Status {
    pub files: Vec<FileStatus>,
}

/// Who a commit is signed by.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Author {
    pub name: String,
    pub email: String,
}

/// A Commit IDE, once on the branch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Committed {
    /// The commit's full id.
    pub sha: String,
    /// Its first 7 characters.
    pub short: String,
    /// The branch it was made on (`HEAD` when detached).
    pub branch: String,
    /// The paths it holds, as checked.
    pub files: Vec<String>,
    pub message: String,
    pub author: Author,
}

/// Why a commit was not made.
#[derive(Debug)]
pub enum CommitError {
    /// No message, no path, a path without change.
    Invalid(String),
    /// A path the guard refuses.
    Path(PathError),
    /// git is busy: the shared index or the branch is held by someone else
    /// (an agent), or the branch moved meanwhile. Nothing was committed.
    Locked(String),
    /// git failed otherwise.
    Git(String),
}

impl From<io::Error> for CommitError {
    fn from(error: io::Error) -> Self {
        CommitError::Git(error.to_string())
    }
}

/// The changed files of the worktree at `root`, by path; none when git
/// cannot tell.
pub fn status(root: &Path) -> Status {
    let mut files: Vec<FileStatus> = statuses(root)
        .into_iter()
        .map(|(path, status)| FileStatus { path, status })
        .collect();
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Status { files }
}

/// The git state of the changed files, by path: one letter each.
pub(crate) fn statuses(root: &Path) -> HashMap<String, String> {
    let output = git(root)
        .args([
            "-c",
            "core.quotePath=false",
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
        ])
        .output();
    let Ok(output) = output else {
        return HashMap::new();
    };
    if !output.status.success() {
        return HashMap::new();
    }
    parse_statuses(&output.stdout)
}

/// `git status --porcelain=v1 -z`: `XY path`, a rename or a copy followed by
/// its former path.
pub(crate) fn parse_statuses(stdout: &[u8]) -> HashMap<String, String> {
    let mut statuses = HashMap::new();
    let mut records = stdout
        .split(|byte| *byte == 0)
        .filter_map(|part| std::str::from_utf8(part).ok());
    while let Some(record) = records.next() {
        if record.len() < 4 {
            continue;
        }
        let (code, path) = record.split_at(3);
        let mut letters = code.chars();
        let (x, y) = (letters.next().unwrap_or(' '), letters.next().unwrap_or(' '));
        if matches!(x, 'R' | 'C') {
            records.next();
        }
        let marker = match (x, y) {
            ('?', _) => 'U',
            // Deleted on disk, whatever the index says: the file is gone.
            (_, 'D') => 'D',
            (' ', y) => y,
            (x, _) => x,
        };
        if path.ends_with('/') || is_pdo_own(path, marker) {
            continue;
        }
        statuses.insert(path.to_string(), marker.to_string());
    }
    statuses
}

/// PDO's own files in a Run's worktree, never a change of the Utilisateur:
/// the untracked files under `.pdo/` (the prompts and artifacts PDO writes
/// there for its Nodes), and anything under `.pdo/artifacts/`, which PDO
/// keeps out of its own commits too. A file of `.pdo/` the repository
/// tracks (a pipeline, say) keeps its marker.
fn is_pdo_own(path: &str, marker: char) -> bool {
    path.starts_with(".pdo/artifacts/") || (marker == 'U' && path.starts_with(".pdo/"))
}

/// The git identity of the daemon (its committer), when it has one.
pub fn daemon_identity(root: &Path) -> Option<Author> {
    let output = git(root)
        .args(["var", "GIT_COMMITTER_IDENT"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    parse_ident(std::str::from_utf8(&output.stdout).ok()?)
}

/// `Name <email> 1700000000 +0000`.
fn parse_ident(ident: &str) -> Option<Author> {
    let open = ident.find('<')?;
    let close = open + ident[open..].find('>')?;
    let name = ident[..open].trim();
    let email = ident[open + 1..close].trim();
    (!name.is_empty()).then(|| Author {
        name: name.to_string(),
        email: email.to_string(),
    })
}

/// Commit the checked `paths` of the worktree, as they are on disk, with
/// `message`, signed by `author`: see the module.
pub fn commit(
    worktree: &Worktree,
    paths: &[String],
    message: &str,
    author: &Author,
) -> Result<Committed, CommitError> {
    let message = message.trim();
    if message.is_empty() {
        return Err(CommitError::Invalid("a commit needs a message".into()));
    }
    let checked: BTreeSet<&str> = paths.iter().map(String::as_str).collect();
    if checked.is_empty() {
        return Err(CommitError::Invalid("no file is checked".into()));
    }
    let root = worktree.root();
    for path in &checked {
        match worktree.resolve_entry(path) {
            Ok(_) => {}
            // Deleted: its place must still be in the worktree.
            Err(PathError::NotFound) => match worktree.resolve_new(path) {
                Ok(_) | Err(PathError::NotFound) => {}
                Err(error) => return Err(CommitError::Path(error)),
            },
            Err(error) => return Err(CommitError::Path(error)),
        }
    }
    let changed = statuses(root);
    if let Some(unchanged) = checked.iter().find(|path| !changed.contains_key(**path)) {
        return Err(CommitError::Invalid(format!(
            "{unchanged} has no change to commit"
        )));
    }

    let index = git_path(root, "index")?;
    let lock = IndexLock::take(&git_path(root, "index.lock")?)?;
    let head = rev_parse(root, "HEAD");
    let branch = current_branch(root);

    // The commit's tree: the branch, and the checked paths as on disk.
    let staging = Scratch::new(root)?;
    let mut read_tree = git(root);
    read_tree
        .env("GIT_INDEX_FILE", staging.path())
        .arg("read-tree");
    match &head {
        Some(head) => read_tree.arg(head),
        None => read_tree.arg("--empty"),
    };
    run(&mut read_tree, None)?;
    let listed = nul_list(&checked);
    run(
        git(root).env("GIT_INDEX_FILE", staging.path()).args([
            "update-index",
            "--add",
            "--remove",
            "-z",
            "--stdin",
        ]),
        Some(&listed),
    )?;
    let tree = text(run(
        git(root)
            .env("GIT_INDEX_FILE", staging.path())
            .arg("write-tree"),
        None,
    )?);
    if let Some(head) = &head {
        if rev_parse(root, &format!("{head}^{{tree}}")).as_deref() == Some(tree.as_str()) {
            return Err(CommitError::Invalid(
                "the checked files hold no change to commit".into(),
            ));
        }
    }

    let mut commit_tree = git(root);
    commit_tree
        .env("GIT_AUTHOR_NAME", &author.name)
        .env("GIT_AUTHOR_EMAIL", &author.email)
        .args(["commit-tree", &tree]);
    if let Some(head) = &head {
        commit_tree.args(["-p", head]);
    }
    if daemon_identity(root).is_none() {
        commit_tree
            .env("GIT_COMMITTER_NAME", FALLBACK_COMMITTER.0)
            .env("GIT_COMMITTER_EMAIL", FALLBACK_COMMITTER.1);
    }
    commit_tree.args(["-F", "-"]);
    let sha = text(run(&mut commit_tree, Some(message.as_bytes()))?);

    // The branch moves only from where it was: an agent's commit meanwhile
    // makes it refuse, and nothing is lost.
    let update = git(root)
        .args([
            "update-ref",
            "-m",
            &format!("ide: commit {}", first_line(message)),
            "HEAD",
            &sha,
            head.as_deref().unwrap_or(""),
        ])
        .output()?;
    if !update.status.success() {
        return Err(CommitError::Locked(format!(
            "the branch is locked or moved meanwhile: {}",
            String::from_utf8_lossy(&update.stderr).trim()
        )));
    }

    // The shared index: the committed paths as committed, every other entry
    // as it was.
    let refreshed = Scratch::new(root)?;
    if index.is_file() {
        fs::copy(&index, refreshed.path())?;
    }
    let mut reset = git(root);
    reset
        .env("GIT_INDEX_FILE", refreshed.path())
        .args(["reset", "-q", &sha, "--"])
        .args(checked.iter());
    match run(&mut reset, None) {
        Ok(_) => lock.replace(&index, refreshed.path())?,
        // The commit is made: an index left as it was only shows the paths
        // changed again.
        Err(_) => drop(lock),
    }

    Ok(Committed {
        short: sha.chars().take(7).collect(),
        sha,
        branch,
        files: checked.iter().map(|path| path.to_string()).collect(),
        message: message.to_string(),
        author: author.clone(),
    })
}

/// git, in the worktree at `root`, its messages in English.
fn git(root: &Path) -> Command {
    let mut command = Command::new("git");
    command
        .arg("-C")
        .arg(root)
        .env("LC_ALL", "C")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null());
    command
}

/// Run `command`, `input` on its stdin; its output when it succeeds.
fn run(command: &mut Command, input: Option<&[u8]>) -> Result<Output, CommitError> {
    if input.is_some() {
        command.stdin(Stdio::piped());
    }
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = command.spawn()?;
    if let (Some(input), Some(mut stdin)) = (input, child.stdin.take()) {
        stdin.write_all(input)?;
    }
    let output = child.wait_with_output()?;
    if output.status.success() {
        Ok(output)
    } else {
        Err(CommitError::Git(
            String::from_utf8_lossy(&output.stderr).trim().to_string(),
        ))
    }
}

fn text(output: Output) -> String {
    String::from_utf8_lossy(&output.stdout).trim().to_string()
}

fn first_line(message: &str) -> &str {
    message.lines().next().unwrap_or("")
}

fn nul_list<I: IntoIterator<Item = S>, S: AsRef<OsStr>>(paths: I) -> Vec<u8> {
    let mut listed = Vec::new();
    for path in paths {
        listed.extend_from_slice(path.as_ref().as_encoded_bytes());
        listed.push(0);
    }
    listed
}

fn rev_parse(root: &Path, what: &str) -> Option<String> {
    let output = git(root)
        .args(["rev-parse", "--verify", "-q", what])
        .output()
        .ok()?;
    output
        .status
        .success()
        .then(|| text(output))
        .filter(|sha| !sha.is_empty())
}

fn current_branch(root: &Path) -> String {
    git(root)
        .args(["symbolic-ref", "--short", "-q", "HEAD"])
        .output()
        .ok()
        .filter(|output| output.status.success())
        .map(text)
        .unwrap_or_else(|| "HEAD".into())
}

/// A path of the git folder of the worktree (a linked worktree's own).
fn git_path(root: &Path, name: &str) -> Result<PathBuf, CommitError> {
    let path = text(run(
        git(root).args(["rev-parse", "--git-path", name]),
        None,
    )?);
    let path = PathBuf::from(path);
    Ok(if path.is_absolute() {
        path
    } else {
        root.join(path)
    })
}

/// The shared index, held as git holds it: `index.lock` created, then
/// renamed over the index, or removed.
struct IndexLock {
    path: PathBuf,
    file: Option<File>,
}

impl IndexLock {
    fn take(path: &Path) -> Result<Self, CommitError> {
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)
        {
            Ok(file) => Ok(Self {
                path: path.to_path_buf(),
                file: Some(file),
            }),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Err(CommitError::Locked(
                "the index of the worktree is locked (index.lock)".into(),
            )),
            Err(error) => Err(error.into()),
        }
    }

    /// The index replaced by the content of `with`.
    fn replace(mut self, index: &Path, with: &Path) -> io::Result<()> {
        let mut file = self.file.take().expect("held");
        file.write_all(&fs::read(with)?)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&self.path, index)?;
        self.path = PathBuf::new();
        Ok(())
    }
}

impl Drop for IndexLock {
    fn drop(&mut self) {
        if !self.path.as_os_str().is_empty() {
            let _ = fs::remove_file(&self.path);
        }
    }
}

/// A file of the git folder for one commit, removed after.
struct Scratch(PathBuf);

impl Scratch {
    fn new(root: &Path) -> Result<Self, CommitError> {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let name = format!(
            "ide-index-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        );
        Ok(Self(git_path(root, &name)?))
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn git_states_take_one_letter() {
        let out = b" M src/lib.rs\0A  src/new.rs\0?? notes.md\0R  b.rs\0a.rs\0 D gone.rs\0AD added-then-gone.rs\0";
        let statuses = parse_statuses(out);
        assert_eq!(statuses["src/lib.rs"], "M");
        assert_eq!(statuses["src/new.rs"], "A");
        assert_eq!(statuses["notes.md"], "U");
        assert_eq!(statuses["b.rs"], "R");
        assert_eq!(statuses["gone.rs"], "D");
        assert_eq!(statuses["added-then-gone.rs"], "D");
        assert!(!statuses.contains_key("a.rs"));
    }

    #[test]
    fn pdo_own_files_are_no_change() {
        let out = b"?? .pdo/prompts/n.md\0?? .pdo/artifacts/n/out/output.md\0 M .pdo/artifacts/x.md\0 M .pdo/pipelines/p.yaml\0?? .pdorc\0";
        let statuses = parse_statuses(out);
        assert!(!statuses.contains_key(".pdo/prompts/n.md"));
        assert!(!statuses.contains_key(".pdo/artifacts/n/out/output.md"));
        assert!(!statuses.contains_key(".pdo/artifacts/x.md"));
        assert_eq!(statuses[".pdo/pipelines/p.yaml"], "M");
        assert_eq!(statuses[".pdorc"], "U");
    }

    #[test]
    fn an_identity_is_a_name_and_an_email() {
        assert_eq!(
            parse_ident("Alice Martin <alice@example.org> 1700000000 +0100\n"),
            Some(Author {
                name: "Alice Martin".into(),
                email: "alice@example.org".into()
            })
        );
        assert_eq!(parse_ident("<x@y> 1 +0000"), None);
    }
}
