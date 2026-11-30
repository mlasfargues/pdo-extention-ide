//! The live view of the Écritures d'agent (IIP-5): one watcher of the file
//! system per Worktree du Run open in a page, started by the first page that
//! opens and stopped when the last one closes. What it sees is published on
//! `/ws` ([`Host::publish`]), in batches, as the extension event
//! [`EVENT`], guarded by the read of the Run: a connection whose Actor may
//! not read the Run receives nothing.
//!
//! - **Batches**: the changes of [`BATCH_WINDOW`] go out together, each path
//!   once with its last state, at most [`MAX_CHANGES`] of them (then
//!   `truncated`: the page reads its tree again). A build never floods `/ws`.
//! - **What is watched**: every folder of the worktree but `.git` and the
//!   ignored ones (`target/`, `node_modules/`: what a build writes is never
//!   watched, nor counted against the system's limit of watches), one by one
//!   (not recursively), a new folder as soon as it appears.
//! - **Fichiers ignorés**: an ignored entry of a watched folder (`build.log`,
//!   the `target` folder itself) is relayed, flagged `ignored`, only while a
//!   page shows the ignored files (its toggle open); never otherwise.
//!
//! A page holds its [`Lease`] as long as its socket `/v1/runs/{run}/live` is
//! open (`http`); the lease's drop is its departure.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use notify::event::{ModifyKind, RenameMode};
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use pdo_extension_api::serde_json::json;
use pdo_extension_api::{ExtensionEvent, Host, Operation, ResourceKind, Verb};
use serde::Serialize;

use crate::path_guard::GIT_DIR;
use crate::workspace::{ignored_among, EntryKind};

/// The name of the extension event: `{"type": "extension_event", "extension":
/// "ide", "name": "worktree_changed", "payload": <Batch>}` on `/ws`.
pub const EVENT: &str = "worktree_changed";

/// How long the changes are gathered before they go out together.
pub const BATCH_WINDOW: Duration = Duration::from_millis(300);

/// The most changes a batch names; past it, it says `truncated`.
pub const MAX_CHANGES: usize = 200;

/// The most folders a worktree has watched: past it, the deeper ones are not
/// (the page still reads them when they are opened).
pub const MAX_WATCHED_FOLDERS: usize = 20_000;

/// What happened to an entry, as the batch tells it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Change {
    Created,
    Modified,
    Removed,
}

/// An entry of the worktree that changed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Changed {
    /// Relative to the worktree, `/` separators.
    pub path: String,
    pub change: Change,
    /// `None` once removed.
    pub kind: Option<EntryKind>,
    /// A Fichier ignoré (relayed only while a page shows them).
    pub ignored: bool,
}

/// The payload of [`EVENT`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Batch {
    pub run: String,
    pub changes: Vec<Changed>,
    /// More changed than [`MAX_CHANGES`], or the system lost some: read the
    /// tree again.
    pub truncated: bool,
    /// When the batch went out, in milliseconds since the epoch.
    pub at: u64,
}

/// The watchers of the worktrees open in a page, by Run.
#[derive(Clone)]
pub struct Watchers {
    inner: Arc<Inner>,
}

struct Inner {
    host: Arc<dyn Host>,
    window: Duration,
    by_run: Mutex<HashMap<String, Shared>>,
    /// The watcher threads still running (one per worktree watched).
    threads: Arc<AtomicUsize>,
}

/// A worktree watched, and the pages that hold it.
struct Shared {
    pages: usize,
    /// The pages that show the Fichiers ignorés.
    with_ignored: usize,
    relay_ignored: Arc<AtomicBool>,
    stop: Sender<Signal>,
}

enum Signal {
    Fs(notify::Result<notify::Event>),
    Stop,
}

/// A page's hold on the watcher of its Run: dropped, the page left.
pub struct Lease {
    watchers: Watchers,
    run: String,
    ignored: bool,
}

impl Lease {
    /// The page shows the Fichiers ignorés (its toggle), or not anymore.
    pub fn show_ignored(&mut self, shown: bool) {
        if shown == self.ignored {
            return;
        }
        self.ignored = shown;
        let mut by_run = self.watchers.inner.lock();
        if let Some(shared) = by_run.get_mut(&self.run) {
            if shown {
                shared.with_ignored += 1;
            } else {
                shared.with_ignored = shared.with_ignored.saturating_sub(1);
            }
            shared
                .relay_ignored
                .store(shared.with_ignored > 0, Ordering::SeqCst);
        }
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        let mut by_run = self.watchers.inner.lock();
        let Some(shared) = by_run.get_mut(&self.run) else {
            return;
        };
        shared.pages = shared.pages.saturating_sub(1);
        if self.ignored {
            shared.with_ignored = shared.with_ignored.saturating_sub(1);
            shared
                .relay_ignored
                .store(shared.with_ignored > 0, Ordering::SeqCst);
        }
        if shared.pages == 0 {
            if let Some(shared) = by_run.remove(&self.run) {
                let _ = shared.stop.send(Signal::Stop);
            }
        }
    }
}

impl Inner {
    fn lock(&self) -> MutexGuard<'_, HashMap<String, Shared>> {
        self.by_run
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl Watchers {
    /// The watchers publishing through `host`, in batches of [`BATCH_WINDOW`].
    pub fn new(host: Arc<dyn Host>) -> Self {
        Self::with_window(host, BATCH_WINDOW)
    }

    /// The same, gathering the changes `window` long.
    pub fn with_window(host: Arc<dyn Host>, window: Duration) -> Self {
        Self {
            inner: Arc::new(Inner {
                host,
                window,
                by_run: Mutex::new(HashMap::new()),
                threads: Arc::new(AtomicUsize::new(0)),
            }),
        }
    }

    /// A page opens the worktree `root` of `run`, showing the Fichiers
    /// ignorés or not: the watcher starts if it is the first, its folders
    /// watched before this returns. Blocking (the disk, `git check-ignore`).
    pub fn acquire(&self, run: &str, root: &Path, show_ignored: bool) -> std::io::Result<Lease> {
        let mut by_run = self.inner.lock();
        if !by_run.contains_key(run) {
            let root = root.canonicalize()?;
            let relay_ignored = Arc::new(AtomicBool::new(false));
            let (sender, receiver) = mpsc::channel();
            let watcher = {
                let sender = sender.clone();
                notify::recommended_watcher(move |event| {
                    let _ = sender.send(Signal::Fs(event));
                })
                .map_err(std::io::Error::other)?
            };
            let mut watch = Watch {
                run: run.to_string(),
                root,
                watcher,
                watched: HashSet::new(),
                host: self.inner.host.clone(),
                relay_ignored: relay_ignored.clone(),
                window: self.inner.window,
            };
            // Watched before the page reads anything: no write is missed.
            watch.watch_tree(watch.root.clone());
            let threads = self.inner.threads.clone();
            threads.fetch_add(1, Ordering::SeqCst);
            let spawned = std::thread::Builder::new()
                .name(format!("ide-watch-{run}"))
                .spawn(move || {
                    watch.run(receiver);
                    threads.fetch_sub(1, Ordering::SeqCst);
                });
            if let Err(error) = spawned {
                self.inner.threads.fetch_sub(1, Ordering::SeqCst);
                return Err(error);
            }
            by_run.insert(
                run.to_string(),
                Shared {
                    pages: 0,
                    with_ignored: 0,
                    relay_ignored,
                    stop: sender,
                },
            );
        }
        let shared = by_run.get_mut(run).expect("inserted above");
        shared.pages += 1;
        if show_ignored {
            shared.with_ignored += 1;
            shared.relay_ignored.store(true, Ordering::SeqCst);
        }
        Ok(Lease {
            watchers: self.clone(),
            run: run.to_string(),
            ignored: show_ignored,
        })
    }

    /// How many worktrees are watched now.
    pub fn watched(&self) -> usize {
        self.inner.lock().len()
    }

    /// How many pages hold the watcher of `run`.
    pub fn pages(&self, run: &str) -> usize {
        self.inner.lock().get(run).map_or(0, |shared| shared.pages)
    }

    /// How many watcher threads still run (a stopped watcher's thread ends
    /// within [`BATCH_WINDOW`]).
    pub fn threads(&self) -> usize {
        self.inner.threads.load(Ordering::SeqCst)
    }
}

/// The read of the Run `run`: what a `/ws` connection's Actor must be allowed
/// to receive its batches.
pub fn guard(host: &dyn Host, run: &str) -> Operation {
    Operation::new(ResourceKind::Run, Verb::Read)
        .on(run)
        .in_projects(host.run_project(run))
}

/// The watcher of one worktree, on its own thread.
struct Watch {
    run: String,
    root: PathBuf,
    watcher: RecommendedWatcher,
    watched: HashSet<PathBuf>,
    host: Arc<dyn Host>,
    relay_ignored: Arc<AtomicBool>,
    window: Duration,
}

/// The changes gathered for the next batch, by relative path: whether one of
/// them created it.
#[derive(Default)]
struct Pending {
    paths: BTreeMap<String, bool>,
    lost: bool,
    since: Option<Instant>,
}

impl Watch {
    fn run(mut self, signals: Receiver<Signal>) {
        let mut pending = Pending::default();
        loop {
            let wait = match pending.since {
                Some(since) => self.window.saturating_sub(since.elapsed()),
                None => Duration::from_secs(3600),
            };
            match signals.recv_timeout(wait) {
                Ok(Signal::Stop) | Err(RecvTimeoutError::Disconnected) => return,
                Ok(Signal::Fs(Ok(event))) => self.gather(event, &mut pending),
                Ok(Signal::Fs(Err(_))) => pending.lost(),
                Err(RecvTimeoutError::Timeout) => {}
            }
            if pending
                .since
                .is_some_and(|since| since.elapsed() >= self.window)
            {
                self.flush(std::mem::take(&mut pending));
            }
        }
    }

    /// `folder` and every folder under it watched, `.git` and the ignored
    /// ones aside, level by level (one `git check-ignore` per level).
    fn watch_tree(&mut self, folder: PathBuf) {
        let mut level = vec![folder];
        while !level.is_empty() {
            let mut next = Vec::new();
            for folder in level {
                if self.watched.len() >= MAX_WATCHED_FOLDERS {
                    return;
                }
                if self.watched.contains(&folder)
                    || self
                        .watcher
                        .watch(&folder, RecursiveMode::NonRecursive)
                        .is_err()
                {
                    continue;
                }
                self.watched.insert(folder.clone());
                let Ok(entries) = fs::read_dir(&folder) else {
                    continue;
                };
                for entry in entries.flatten() {
                    // A link is never followed: its folder, if inside, is watched as itself.
                    let is_dir = entry.file_type().is_ok_and(|kind| kind.is_dir());
                    if is_dir && entry.file_name() != GIT_DIR {
                        next.push(entry.path());
                    }
                }
            }
            let relative: Vec<String> = next.iter().filter_map(|p| self.relative(p)).collect();
            let probe: Vec<&str> = relative.iter().map(String::as_str).collect();
            let ignored = ignored_among(&self.root, &probe);
            level = next
                .into_iter()
                .filter(|path| {
                    self.relative(path)
                        .is_some_and(|relative| !ignored.contains(&relative))
                })
                .collect();
        }
    }

    /// `absolute` relative to the worktree, `/` separators; `None` outside it,
    /// for the worktree itself, and in `.git`.
    fn relative(&self, absolute: &Path) -> Option<String> {
        let inside = absolute.strip_prefix(&self.root).ok()?;
        let mut parts = Vec::new();
        for component in inside.components() {
            let name = component.as_os_str().to_str()?;
            if name == GIT_DIR {
                return None;
            }
            parts.push(name);
        }
        (!parts.is_empty()).then(|| parts.join("/"))
    }

    fn gather(&mut self, event: notify::Event, pending: &mut Pending) {
        if event.need_rescan() {
            pending.lost();
            return;
        }
        let created: &[bool] = match event.kind {
            EventKind::Create(_) | EventKind::Modify(ModifyKind::Name(RenameMode::To)) => &[true],
            EventKind::Modify(ModifyKind::Name(RenameMode::Both)) => &[false, true],
            EventKind::Remove(_)
            | EventKind::Modify(ModifyKind::Name(_))
            | EventKind::Modify(ModifyKind::Data(_))
            | EventKind::Modify(ModifyKind::Any)
            | EventKind::Modify(ModifyKind::Other) => &[false],
            // Read, opened, closed, permissions: nothing a page shows.
            _ => return,
        };
        for (index, path) in event.paths.iter().enumerate() {
            let Some(relative) = self.relative(path) else {
                continue;
            };
            let creates = created.get(index).or(created.last()).copied() == Some(true);
            if creates && path.is_dir() && !path.is_symlink() {
                // A new folder: watched at once (and what it already holds).
                if ignored_among(&self.root, &[relative.as_str()]).is_empty() {
                    self.watch_tree(path.clone());
                }
            }
            if !path.exists() {
                self.watched.retain(|watched| !watched.starts_with(path));
            }
            if relative == ".gitignore" || relative.ends_with("/.gitignore") {
                // A folder no longer ignored is watched from now on.
                self.watch_tree(self.root.clone());
            }
            pending.touch(relative, creates);
        }
    }

    /// The batch of `pending`, published.
    fn flush(&self, pending: Pending) {
        let mut changes = Vec::new();
        for (relative, created) in pending.paths {
            let absolute = self.root.join(&relative);
            let kind = match fs::symlink_metadata(&absolute) {
                Ok(metadata) if metadata.is_dir() => Some(EntryKind::Dir),
                Ok(_) => Some(EntryKind::File),
                Err(_) => None,
            };
            let change = match (kind, created) {
                // Created and gone within the batch (a temporary file).
                (None, true) => continue,
                (None, false) => Change::Removed,
                (Some(_), true) => Change::Created,
                // A folder's own changes are its entries'.
                (Some(EntryKind::Dir), false) => continue,
                (Some(_), false) => Change::Modified,
            };
            changes.push(Changed {
                path: relative,
                change,
                kind,
                ignored: false,
            });
        }
        let probe: Vec<&str> = changes.iter().map(|c| c.path.as_str()).collect();
        let ignored = ignored_among(&self.root, &probe);
        let relay_ignored = self.relay_ignored.load(Ordering::SeqCst);
        changes.retain_mut(|changed| {
            changed.ignored = ignored.contains(&changed.path);
            relay_ignored || !changed.ignored
        });
        let mut truncated = pending.lost;
        if changes.len() > MAX_CHANGES {
            changes.truncate(MAX_CHANGES);
            truncated = true;
        }
        if changes.is_empty() && !truncated {
            return;
        }
        let batch = Batch {
            run: self.run.clone(),
            changes,
            truncated,
            at: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, |d| d.as_millis() as u64),
        };
        let payload = pdo_extension_api::serde_json::to_value(&batch).unwrap_or_else(|_| json!({}));
        self.host.publish(
            ExtensionEvent::new(EVENT, payload).guarded_by(guard(self.host.as_ref(), &self.run)),
        );
    }
}

impl Pending {
    fn start(&mut self) {
        self.since.get_or_insert_with(Instant::now);
    }

    fn touch(&mut self, relative: String, created: bool) {
        self.start();
        // Bounded: past twice the cap, the batch is truncated anyway.
        if self.paths.len() > MAX_CHANGES * 2 && !self.paths.contains_key(&relative) {
            self.lost = true;
            return;
        }
        *self.paths.entry(relative).or_default() |= created;
    }

    fn lost(&mut self) {
        self.start();
        self.lost = true;
    }
}
