//! The Path guard: every path a route receives is relative to the Worktree du
//! Run, and is refused when it leaves it (`..`, an absolute path, a symbolic
//! link that points outside) or when it names `.git`, at any depth.
//!
//! The lexical checks come first, without touching the disk: a refused path
//! says nothing of what exists outside the worktree. Then the path is
//! canonicalized (symbolic links resolved) and must still be inside the
//! worktree, and still avoid `.git`.
//!
//! The writes go through the same guard: [`Worktree::resolve_entry`] for an
//! entry that exists (renamed, deleted: the entry itself, a symbolic link not
//! followed, but refused when it points outside), [`Worktree::resolve_new`]
//! for one that does not yet (created, the destination of a rename: its
//! deepest existing folder canonicalized and inside the worktree).

use std::fmt;
use std::io;
use std::path::{Component, Path, PathBuf};

/// The folder git keeps its repository in: never shown, never read.
pub const GIT_DIR: &str = ".git";

/// Why a path is not served.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PathError {
    /// The path leaves the worktree or names `.git`: refused, whatever exists.
    Refused(Refusal),
    /// Nothing at this path in the worktree.
    NotFound,
    /// Something is already at this path (a creation, a rename's destination).
    Exists,
    /// The path is the worktree itself, or goes through a file: nothing can be
    /// created or removed there.
    NotAFolder,
}

/// The reason of a refused path.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// An absolute path, or a `..`.
    Outside,
    /// A symbolic link (or a link in its chain) that resolves outside.
    LinkOutside,
    /// `.git`, or a path inside it, or a link to it.
    Git,
    /// A path that is no text (a NUL byte).
    Invalid,
}

impl fmt::Display for Refusal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Refusal::Outside => "the path leaves the worktree of the Run",
            Refusal::LinkOutside => {
                "the path is a symbolic link that leaves the worktree of the Run"
            }
            Refusal::Git => "the path names .git, which the IDE lite never shows",
            Refusal::Invalid => "the path is not valid",
        })
    }
}

/// A path the guard let through: `relative` as the client names it (`/`
/// separators, no `.`), `absolute` the canonical path on disk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SafePath {
    pub relative: String,
    pub absolute: PathBuf,
}

/// The worktree of a Run, canonicalized once.
#[derive(Debug, Clone)]
pub struct Worktree {
    root: PathBuf,
}

impl Worktree {
    /// The worktree at `path`, which must exist.
    pub fn open(path: &Path) -> io::Result<Self> {
        Ok(Self {
            root: path.canonicalize()?,
        })
    }

    /// The canonical folder of the worktree.
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Resolve `relative` (empty: the worktree itself) inside the worktree.
    pub fn resolve(&self, relative: &str) -> Result<SafePath, PathError> {
        let parts = lexical(relative)?;
        let joined = parts
            .iter()
            .fold(self.root.clone(), |path, part| path.join(part));
        if std::fs::symlink_metadata(&joined).is_err() {
            return Err(PathError::NotFound);
        }
        let absolute = match joined.canonicalize() {
            Ok(path) => path,
            // A dangling link: its target is nowhere, shown nowhere.
            Err(_) => return Err(PathError::NotFound),
        };
        let inside = absolute
            .strip_prefix(&self.root)
            .map_err(|_| PathError::Refused(Refusal::LinkOutside))?;
        if names_git(inside) {
            return Err(PathError::Refused(Refusal::Git));
        }
        Ok(SafePath {
            relative: parts.join("/"),
            absolute,
        })
    }

    /// The entry at `relative` itself: its folder canonicalized, its last
    /// component kept (a symbolic link is the link, not its target). Refused
    /// as [`Worktree::resolve`] refuses it (a link out of the worktree, a
    /// dangling one not found). Never the worktree itself.
    pub fn resolve_entry(&self, relative: &str) -> Result<SafePath, PathError> {
        let safe = self.resolve(relative)?;
        let parts = lexical(relative)?;
        let Some((name, folders)) = parts.split_last() else {
            return Err(PathError::NotAFolder);
        };
        let folder = self.resolve(&folders.join("/"))?;
        Ok(SafePath {
            relative: safe.relative,
            absolute: folder.absolute.join(name),
        })
    }

    /// A path where nothing is yet: refused lexically as [`Worktree::resolve`]
    /// refuses, then its deepest existing ancestor must be a folder inside the
    /// worktree (canonicalized, links resolved, never `.git`). The folders
    /// missing in between are the caller's to create.
    pub fn resolve_new(&self, relative: &str) -> Result<SafePath, PathError> {
        let parts = lexical(relative)?;
        if parts.is_empty() {
            return Err(PathError::Exists);
        }
        let mut existing = parts.len();
        while existing > 0 {
            let joined = parts[..existing]
                .iter()
                .fold(self.root.clone(), |path, part| path.join(part));
            if std::fs::symlink_metadata(&joined).is_ok() {
                break;
            }
            existing -= 1;
        }
        if existing == parts.len() {
            return Err(PathError::Exists);
        }
        let ancestor = self.resolve(&parts[..existing].join("/"))?;
        if !ancestor.absolute.is_dir() {
            return Err(PathError::NotAFolder);
        }
        let absolute = parts[existing..]
            .iter()
            .fold(ancestor.absolute, |path, part| path.join(part));
        Ok(SafePath {
            relative: parts.join("/"),
            absolute,
        })
    }

    /// Whether `absolute` (canonical) is inside the worktree and outside
    /// `.git`: what a listing keeps of a symbolic link.
    pub fn contains(&self, absolute: &Path) -> bool {
        absolute
            .strip_prefix(&self.root)
            .is_ok_and(|inside| !names_git(inside))
    }
}

/// The components of `relative`, refused when it is absolute, holds `..` or
/// names `.git`, without looking at the disk.
fn lexical(relative: &str) -> Result<Vec<String>, PathError> {
    if relative.contains('\0') {
        return Err(PathError::Refused(Refusal::Invalid));
    }
    let mut parts = Vec::new();
    for component in Path::new(relative).components() {
        match component {
            Component::CurDir => {}
            Component::Normal(name) => {
                let name = name.to_str().ok_or(PathError::Refused(Refusal::Invalid))?;
                if name == GIT_DIR {
                    return Err(PathError::Refused(Refusal::Git));
                }
                parts.push(name.to_string());
            }
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(PathError::Refused(Refusal::Outside));
            }
        }
    }
    Ok(parts)
}

fn names_git(inside: &Path) -> bool {
    inside
        .components()
        .any(|component| component.as_os_str() == GIT_DIR)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_without_looking_at_the_disk() {
        for (path, refusal) in [
            ("../secret", Refusal::Outside),
            ("src/../../secret", Refusal::Outside),
            ("/etc/passwd", Refusal::Outside),
            (".git", Refusal::Git),
            (".git/config", Refusal::Git),
            ("vendor/lib/.git/HEAD", Refusal::Git),
            ("a\0b", Refusal::Invalid),
        ] {
            assert_eq!(lexical(path), Err(PathError::Refused(refusal)), "{path}");
        }
    }

    #[test]
    fn normalizes_what_it_lets_through() {
        assert_eq!(lexical("./src//lib.rs").unwrap(), ["src", "lib.rs"]);
        assert!(lexical("").unwrap().is_empty());
        assert_eq!(lexical(".gitignore").unwrap(), [".gitignore"]);
    }
}
