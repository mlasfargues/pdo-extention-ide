//! What the IDE lite reads of a Worktree du Run: the entries of a folder (the
//! tree, one folder at a time, `.git` never, the Fichiers ignorés flagged or
//! left out), and a file (its text, its Empreinte, whether it is binary or
//! over 1 Mo); and what it writes there: a save guarded by the Empreinte
//! (ADR-0003), the creation, the rename and the deletion of a file or folder.
//! A binary file, one over 1 Mo and a Fichier ignoré are never written.
//!
//! Blocking (the disk, `git check-ignore`): the routes call it off the async
//! threads.

use std::cmp::Ordering;
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};
use std::sync::Mutex;

use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::path_guard::{PathError, SafePath, Worktree, GIT_DIR};

/// The largest file the IDE lite shows: 1 Mo. Past it, the file is listed and
/// fingerprinted, never sent.
pub const MAX_FILE_BYTES: u64 = 1024 * 1024;

/// How many bytes of a file decide whether it is binary (a NUL byte in them),
/// as git does.
pub(crate) const BINARY_PROBE: usize = 8000;

/// The kind of an entry of the tree.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EntryKind {
    Dir,
    File,
}

/// An entry of a folder. A symbolic link shows as what it points to, when
/// that is inside the worktree; one that leaves it is not listed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Entry {
    pub name: String,
    /// Relative to the worktree, `/` separators.
    pub path: String,
    pub kind: EntryKind,
    /// A Fichier ignoré: listed only on demand, read-only.
    pub ignored: bool,
}

/// A folder of the worktree and its entries: folders first, then files, each
/// by name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Listing {
    /// Relative to the worktree; empty for the worktree itself.
    pub path: String,
    pub ignored: bool,
    pub entries: Vec<Entry>,
}

/// A file of the worktree, as the IDE lite reads it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FileContent {
    pub path: String,
    /// Its size, in bytes.
    pub size: u64,
    /// The Empreinte of its bytes: `sha256:<hex>`.
    pub fingerprint: String,
    /// A NUL byte in its first 8000 bytes, or not UTF-8: not shown.
    pub binary: bool,
    /// Over [`MAX_FILE_BYTES`]: not shown.
    pub too_large: bool,
    pub ignored: bool,
    /// Its text; `null` when binary or too large.
    pub content: Option<String>,
}

/// What reading the worktree may fail on.
#[derive(Debug)]
pub enum ReadError {
    /// The path is a folder where a file was expected, or the other way round.
    WrongKind(&'static str),
    /// A query the routes cannot run (too short, an invalid pattern).
    Invalid(String),
    Io(io::Error),
}

impl From<io::Error> for ReadError {
    fn from(error: io::Error) -> Self {
        ReadError::Io(error)
    }
}

/// What writing in the worktree may fail on.
#[derive(Debug)]
pub enum WriteError {
    /// The path guard refused the path, or found nothing, or something there.
    Path(PathError),
    /// A folder where a file was expected, or the other way round; an empty
    /// name; a folder moved into itself.
    WrongKind(&'static str),
    /// A request the routes cannot run.
    Invalid(String),
    /// The file changed on disk since it was read: its Empreinte now (`None`:
    /// it is gone).
    Conflict {
        fingerprint: Option<String>,
    },
    /// A binary file, one over 1 Mo or a Fichier ignoré: never written.
    NotEditable(&'static str),
    Io(io::Error),
}

impl From<io::Error> for WriteError {
    fn from(error: io::Error) -> Self {
        WriteError::Io(error)
    }
}

impl From<PathError> for WriteError {
    fn from(error: PathError) -> Self {
        WriteError::Path(error)
    }
}

impl From<ReadError> for WriteError {
    fn from(error: ReadError) -> Self {
        match error {
            ReadError::WrongKind(message) => WriteError::WrongKind(message),
            ReadError::Invalid(message) => WriteError::Invalid(message),
            ReadError::Io(error) => WriteError::Io(error),
        }
    }
}

/// Why a file is not editable.
pub const NOT_EDITABLE_IGNORED: &str = "the file is ignored by git: shown read-only";
pub const NOT_EDITABLE_BINARY: &str = "the file is binary: not editable";
pub const NOT_EDITABLE_TOO_LARGE: &str = "the file is over 1 Mo: not editable";

/// The writes of the IDE lite, one at a time: an Empreinte compared, then the
/// file written, with no other save of the IDE in between.
static WRITES: Mutex<()> = Mutex::new(());

pub(crate) fn writing() -> std::sync::MutexGuard<'static, ()> {
    WRITES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// How a save is made.
#[derive(Debug, Clone, Default)]
pub struct Save {
    pub content: String,
    /// The Empreinte read when the file was opened; `None` only with `force`.
    pub expected: Option<String>,
    /// « Écraser avec ma version »: written whatever is on disk.
    pub force: bool,
}

/// Save `save.content` at `relative`. Refused with [`WriteError::Conflict`]
/// when the file on disk no longer has the Empreinte `save.expected` (or is
/// gone), unless `save.force`; a forced save of a file gone creates it again.
/// Answers the file as now on disk.
pub fn save(worktree: &Worktree, relative: &str, save: Save) -> Result<FileContent, WriteError> {
    if save.content.len() as u64 > MAX_FILE_BYTES {
        return Err(WriteError::NotEditable(NOT_EDITABLE_TOO_LARGE));
    }
    if save.content.as_bytes()[..save.content.len().min(BINARY_PROBE)].contains(&0) {
        return Err(WriteError::NotEditable(NOT_EDITABLE_BINARY));
    }
    let _one_at_a_time = writing();
    let target = match worktree.resolve(relative) {
        Ok(file) => {
            let current = read(worktree, &file)?;
            if current.ignored {
                return Err(WriteError::NotEditable(NOT_EDITABLE_IGNORED));
            }
            if current.too_large {
                return Err(WriteError::NotEditable(NOT_EDITABLE_TOO_LARGE));
            }
            if current.binary {
                return Err(WriteError::NotEditable(NOT_EDITABLE_BINARY));
            }
            if !save.force && save.expected.as_deref() != Some(current.fingerprint.as_str()) {
                return Err(WriteError::Conflict {
                    fingerprint: Some(current.fingerprint),
                });
            }
            file
        }
        Err(PathError::NotFound) if !save.force => {
            worktree.resolve_new(relative)?;
            return Err(WriteError::Conflict { fingerprint: None });
        }
        Err(PathError::NotFound) => {
            let file = worktree.resolve_new(relative)?;
            refuse_ignored(worktree, &file.relative)?;
            if let Some(parent) = file.absolute.parent() {
                fs::create_dir_all(parent)?;
            }
            file
        }
        Err(error) => return Err(error.into()),
    };
    write_replacing(&target.absolute, save.content.as_bytes())?;
    Ok(read(worktree, &target)?)
}

/// What is created.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NewKind {
    Dir,
    File,
}

/// Create an empty file or a folder at `relative`, with the folders missing
/// on its way. Refused when something is there already, or when it would be
/// a Fichier ignoré.
pub fn create(worktree: &Worktree, relative: &str, kind: NewKind) -> Result<Entry, WriteError> {
    let _one_at_a_time = writing();
    let path = worktree.resolve_new(relative)?;
    refuse_ignored(worktree, &path.relative)?;
    match kind {
        NewKind::Dir => fs::create_dir_all(&path.absolute)?,
        NewKind::File => {
            if let Some(parent) = path.absolute.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path.absolute)?;
        }
    }
    Ok(entry_of(&path.relative, kind == NewKind::Dir))
}

/// Rename (or move) the entry at `from` to `to`, where nothing is yet. A
/// symbolic link is renamed itself. Refused for a Fichier ignoré, on either
/// side.
pub fn rename(worktree: &Worktree, from: &str, to: &str) -> Result<Entry, WriteError> {
    let _one_at_a_time = writing();
    let source = worktree.resolve_entry(from)?;
    let target = worktree.resolve_new(to)?;
    if target
        .relative
        .starts_with(&format!("{}/", source.relative))
    {
        return Err(WriteError::WrongKind("a folder cannot move into itself"));
    }
    refuse_ignored(worktree, &source.relative)?;
    refuse_ignored(worktree, &target.relative)?;
    if let Some(parent) = target.absolute.parent() {
        fs::create_dir_all(parent)?;
    }
    let is_dir = worktree
        .resolve(&source.relative)
        .is_ok_and(|followed| followed.absolute.is_dir());
    fs::rename(&source.absolute, &target.absolute)?;
    Ok(entry_of(&target.relative, is_dir))
}

/// Delete the entry at `relative`: a file, a folder and all it holds, a
/// symbolic link (itself, never its target). Refused for a Fichier ignoré.
pub fn delete(worktree: &Worktree, relative: &str) -> Result<(), WriteError> {
    let _one_at_a_time = writing();
    let entry = worktree.resolve_entry(relative)?;
    refuse_ignored(worktree, &entry.relative)?;
    let metadata = fs::symlink_metadata(&entry.absolute)?;
    if metadata.is_dir() {
        fs::remove_dir_all(&entry.absolute)?;
    } else {
        fs::remove_file(&entry.absolute)?;
    }
    Ok(())
}

fn refuse_ignored(worktree: &Worktree, relative: &str) -> Result<(), WriteError> {
    if ignored_among(worktree.root(), &[relative]).is_empty() {
        Ok(())
    } else {
        Err(WriteError::NotEditable(NOT_EDITABLE_IGNORED))
    }
}

fn entry_of(relative: &str, is_dir: bool) -> Entry {
    Entry {
        name: relative.rsplit('/').next().unwrap_or(relative).to_string(),
        path: relative.to_string(),
        kind: if is_dir {
            EntryKind::Dir
        } else {
            EntryKind::File
        },
        ignored: false,
    }
}

/// Write `bytes` at `path` (canonical) all at once: into a file beside it,
/// then renamed over it, its permissions kept. A reader never sees half a
/// file.
fn write_replacing(path: &Path, bytes: &[u8]) -> io::Result<()> {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let folder = path.parent().ok_or_else(|| io::Error::other("no folder"))?;
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("file");
    let temporary = folder.join(format!(
        ".{name}.ide-{}-{}",
        std::process::id(),
        COUNTER.fetch_add(1, AtomicOrdering::Relaxed)
    ));
    let result = (|| {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        if let Ok(metadata) = fs::metadata(path) {
            fs::set_permissions(&temporary, metadata.permissions())?;
        }
        fs::rename(&temporary, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

/// The entries of the folder `dir`; the Fichiers ignorés only with
/// `show_ignored`.
pub fn list(worktree: &Worktree, dir: &SafePath, show_ignored: bool) -> Result<Listing, ReadError> {
    if !dir.absolute.is_dir() {
        return Err(ReadError::WrongKind("the path is not a folder"));
    }
    let mut entries = Vec::new();
    for entry in fs::read_dir(&dir.absolute)? {
        let entry = entry?;
        let Some(name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        if name == GIT_DIR {
            continue;
        }
        let Some(kind) = kind_of(worktree, &entry.path()) else {
            continue;
        };
        let path = if dir.relative.is_empty() {
            name.clone()
        } else {
            format!("{}/{name}", dir.relative)
        };
        entries.push(Entry {
            name,
            path,
            kind,
            ignored: false,
        });
    }
    let mut probe: Vec<&str> = entries.iter().map(|e| e.path.as_str()).collect();
    if !dir.relative.is_empty() {
        probe.push(&dir.relative);
    }
    let ignored = ignored_among(worktree.root(), &probe);
    let dir_ignored = ignored.contains(&dir.relative);
    for entry in &mut entries {
        entry.ignored = dir_ignored || ignored.contains(&entry.path);
    }
    if !show_ignored {
        entries.retain(|entry| !entry.ignored);
    }
    entries.sort_by(order);
    Ok(Listing {
        path: dir.relative.clone(),
        ignored: dir_ignored,
        entries,
    })
}

/// The file at `file`: its text when it is shown, always its Empreinte.
pub fn read(worktree: &Worktree, file: &SafePath) -> Result<FileContent, ReadError> {
    if !file.absolute.is_file() {
        return Err(ReadError::WrongKind("the path is not a file"));
    }
    let size = fs::metadata(&file.absolute)?.len();
    let ignored = !ignored_among(worktree.root(), &[file.relative.as_str()]).is_empty();
    if size > MAX_FILE_BYTES {
        return Ok(FileContent {
            path: file.relative.clone(),
            size,
            fingerprint: fingerprint_of_file(&file.absolute)?,
            binary: false,
            too_large: true,
            ignored,
            content: None,
        });
    }
    let bytes = fs::read(&file.absolute)?;
    let fingerprint = fingerprint(&bytes);
    let text = if bytes[..bytes.len().min(BINARY_PROBE)].contains(&0) {
        None
    } else {
        String::from_utf8(bytes).ok()
    };
    Ok(FileContent {
        path: file.relative.clone(),
        size,
        fingerprint,
        binary: text.is_none(),
        too_large: false,
        ignored,
        content: text,
    })
}

/// The Empreinte of `bytes`.
pub fn fingerprint(bytes: &[u8]) -> String {
    format!("sha256:{}", hex(&Sha256::digest(bytes)))
}

fn fingerprint_of_file(path: &Path) -> io::Result<String> {
    let mut hasher = Sha256::new();
    let mut file = File::open(path)?;
    let mut buffer = vec![0; 64 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("sha256:{}", hex(&hasher.finalize())))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// A folder or a file; a symbolic link as what it points to, `None` when it
/// leaves the worktree, names `.git`, dangles, or is neither.
fn kind_of(worktree: &Worktree, path: &Path) -> Option<EntryKind> {
    let metadata = fs::symlink_metadata(path).ok()?;
    let metadata = if metadata.file_type().is_symlink() {
        let target = path.canonicalize().ok()?;
        if !worktree.contains(&target) {
            return None;
        }
        fs::metadata(&target).ok()?
    } else {
        metadata
    };
    if metadata.is_dir() {
        Some(EntryKind::Dir)
    } else if metadata.is_file() {
        Some(EntryKind::File)
    } else {
        None
    }
}

/// Folders first, then files; each by name, case aside.
fn order(a: &Entry, b: &Entry) -> Ordering {
    let rank = |entry: &Entry| entry.kind != EntryKind::Dir;
    rank(a)
        .cmp(&rank(b))
        .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        .then_with(|| a.name.cmp(&b.name))
}

/// Which of `paths` (relative to `root`) git ignores, by every rule it knows
/// (`.gitignore` at any depth, `info/exclude`, the global excludes), a path
/// inside an ignored folder included; a tracked file never. Nothing when git
/// cannot tell (no repository).
pub(crate) fn ignored_among(root: &Path, paths: &[&str]) -> HashSet<String> {
    if paths.is_empty() {
        return HashSet::new();
    }
    let child = Command::new("git")
        .arg("-C")
        .arg(root)
        .args(["check-ignore", "-z", "--stdin"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn();
    let Ok(mut child) = child else {
        return HashSet::new();
    };
    let mut input = Vec::new();
    for path in paths {
        input.extend_from_slice(path.as_bytes());
        input.push(0);
    }
    // check-ignore answers as it reads: the paths are written from another
    // thread, so that a long answer never fills the pipe while we write.
    let writer = child.stdin.take().map(|mut stdin| {
        std::thread::spawn(move || {
            let _ = stdin.write_all(&input);
        })
    });
    let output = child.wait_with_output();
    if let Some(writer) = writer {
        let _ = writer.join();
    }
    let Ok(output) = output else {
        return HashSet::new();
    };
    // 0: some ignored; 1: none; 128: an error (no repository).
    if output.status.code() != Some(0) {
        return HashSet::new();
    }
    output
        .stdout
        .split(|byte| *byte == 0)
        .filter(|part| !part.is_empty())
        .filter_map(|part| std::str::from_utf8(part).ok())
        .map(str::to_string)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_empreinte_is_the_sha256_of_the_bytes() {
        assert_eq!(
            fingerprint(b""),
            "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    #[test]
    fn folders_come_first_then_names_case_aside() {
        let entry = |name: &str, kind| Entry {
            name: name.into(),
            path: name.into(),
            kind,
            ignored: false,
        };
        let mut entries = [
            entry("b.rs", EntryKind::File),
            entry("Zeta", EntryKind::Dir),
            entry("A.md", EntryKind::File),
            entry("alpha", EntryKind::Dir),
        ];
        entries.sort_by(order);
        let names: Vec<_> = entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, ["alpha", "Zeta", "A.md", "b.rs"]);
    }
}
