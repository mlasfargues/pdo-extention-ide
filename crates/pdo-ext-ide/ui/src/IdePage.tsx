// The IDE lite of a Run: the full-window page its toolbar button opens by
// deep link (`#/ext/ide/topbar/end/<run>`). The core's shell holds the header
// (« IDE lite › <Run> », the branch, the Node at work) and closes on ✕ or
// Escape. A 300 px sidebar holds the tree of the worktree; the files open in
// tabs, coloured by CodeMirror 6, under a path bar and over a status bar.
// Ctrl+P opens the page's own palette (a file by its name); Ctrl+Shift+F the
// Recherche panel of the sidebar (IIP-7), whose lines open their file at that
// line.
//
// Edition (IIP-4): a file is edited in place and saved by Ctrl+S or the path
// bar's button, with the Empreinte it was read with; a file changed on disk
// meanwhile is a conflict, and a modal offers to reload it or to overwrite it
// (ADR-0003). The tree creates, renames and deletes. When the server refuses
// the writes (`writable: false`), the page is read-only: a « Lecture seule »
// banner, the gestures greyed with the refusal's sentence. A binary file, one
// over 1 Mo and a Fichier ignoré are never editable.
//
// Git (IIP-6): the tree marks the changed files (`M`, `A`, `D`, `U`); the
// Commit panel of the sidebar commits the checked files alone (ADR-0002). The
// git state is read again after a save, a gesture of the tree, a commit, and
// every few seconds while the page is visible (the Écritures d'agent).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Banner, Button, Chip, ConfirmDialog, copyToClipboard, EmptyState, IconButton, Kbd, Modal, Tabs, toast } from "@pdo/extension-ui";
import {
  Copy,
  Eye,
  EyeOff,
  FilePlus,
  FileWarning,
  Folder,
  FolderPlus,
  GitBranch,
  GitCommitHorizontal,
  ListCollapse,
  LoaderCircle,
  Lock,
  Save,
  Search,
  SquareCode,
  TriangleAlert,
} from "lucide-react";
import {
  httpApi,
  isConflict,
  type Committed,
  type Entry,
  type FileContent,
  type FileStatus,
  type IdeApi,
  type NewKind,
  type RunInfo,
  type RunSummary,
  type TextMatch,
} from "./api";
import CodeView, { type Cursor, type Target } from "./CodeView";
import CommitPanel from "./CommitPanel";
import EditorTabs from "./EditorTabs";
import FileTree, { IGNORED_REASON, type CreateRequest, type TreeActions } from "./FileTree";
import {
  baseName,
  closeTab,
  closeTabsUnder,
  formatSize,
  isUnder,
  joinPath,
  languageOf,
  movedPath,
  NO_TABS,
  openTab,
  renameTabs,
  runOfPath,
  touch,
  type TabsState,
} from "./model";
import QuickOpen from "./QuickOpen";
import SearchPanel, { type SearchOptions, type SearchPanelHandle } from "./SearchPanel";
import type { PageProps } from "./contract";

type Panel = "files" | "search" | "commit";

/** How often the git state is read again while the page is visible, in ms. */
export const STATUS_POLL_MS = 5000;

/** Where a file was asked to open: its path and the occurrence. */
type FileTarget = Target & { path: string };

type Loaded<T> = { state: "loading" } | { state: "ok"; value: T } | { state: "error"; message: string };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The sentence of a write refused without one of its own. */
export const READ_ONLY_FALLBACK = "Vous pouvez lire ce Run, pas le modifier.";

/** A save refused because the file changed on disk: its Empreinte now (`null`: gone). */
interface Conflict {
  path: string;
  fingerprint: string | null;
}

/** A map with `key` set to `value` (`undefined`: removed). */
function withEntry<V>(map: ReadonlyMap<string, V>, key: string, value: V | undefined): Map<string, V> {
  const next = new Map(map);
  if (value === undefined) next.delete(key);
  else next.set(key, value);
  return next;
}

/** A map whose keys under `from` now are under `to`. */
function moveKeys<V>(map: ReadonlyMap<string, V>, from: string, to: string): Map<string, V> {
  return new Map([...map].map(([key, value]) => [movedPath(key, from, to), value] as const));
}

/** A map without the keys under `root`. */
function dropKeys<V>(map: ReadonlyMap<string, V>, root: string): Map<string, V> {
  return new Map([...map].filter(([key]) => !isUnder(key, root)));
}

/** Why the file is not editable, or null. */
function notEditable(file: Loaded<FileContent> | undefined, writeRefusal: string | null): string | null {
  if (writeRefusal) return writeRefusal;
  if (!file || file.state !== "ok") return "Fichier non chargé";
  if (file.value.ignored) return IGNORED_REASON;
  if (file.value.binary) return "Fichier binaire : non éditable";
  if (file.value.too_large || file.value.content === null) return "Fichier de plus de 1 Mo : non éditable";
  return null;
}

export interface IdePageProps extends PageProps {
  /** The routes; over HTTP by default (a test hands its double). */
  api?: IdeApi;
}

export default function IdePage({ context, shell, api = httpApi }: IdePageProps) {
  const run = runOfPath(context.path);
  const [info, setInfo] = useState<Loaded<RunInfo>>({ state: "loading" });
  const [summary, setSummary] = useState<RunSummary | null>(null);
  const [showIgnored, setShowIgnored] = useState(false);
  const [collapseKey, setCollapseKey] = useState(0);
  const [tabs, setTabs] = useState<TabsState>(NO_TABS);
  const [files, setFiles] = useState<ReadonlyMap<string, Loaded<FileContent>>>(() => new Map());
  const [cursor, setCursor] = useState<Cursor>({ line: 1, column: 1 });
  // The text typed and not saved, by file; a bump of a file's key reloads its
  // editor from `files`.
  const [drafts, setDrafts] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [docKeys, setDocKeys] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [saving, setSaving] = useState<ReadonlySet<string>>(() => new Set());
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [closing, setClosing] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [deleting, setDeleting] = useState<Entry | null>(null);
  const [treeVersion, setTreeVersion] = useState(0);
  const [createRequest, setCreateRequest] = useState<CreateRequest | null>(null);
  const [panel, setPanel] = useState<Panel>("files");
  const [palette, setPalette] = useState(false);
  const [recents, setRecents] = useState<string[]>([]);
  const [target, setTarget] = useState<FileTarget | null>(null);
  const searchPanel = useRef<SearchPanelHandle>(null);
  const [focusSearch, setFocusSearch] = useState(0);
  // The Recherche panel mounts the first time it is shown, then keeps its query.
  const [searchShown, setSearchShown] = useState(false);
  // So does the Commit panel, which keeps its checked files and its message.
  const [commitShown, setCommitShown] = useState(false);
  useEffect(() => {
    if (panel === "search") setSearchShown(true);
    if (panel === "commit") setCommitShown(true);
  }, [panel]);
  const [changes, setChanges] = useState<readonly FileStatus[]>([]);

  // The Run: refused, archived or unknown, the page says why and shows nothing.
  useEffect(() => {
    setInfo({ state: "loading" });
    setTabs(NO_TABS);
    setFiles(new Map());
    setDrafts(new Map());
    setSummary(null);
    setRecents([]);
    setTarget(null);
    setChanges([]);
    if (!run) {
      setInfo({ state: "error", message: "Aucun Run dans le lien de la page." });
      return;
    }
    let alive = true;
    api.run(run).then(
      (value) => alive && setInfo({ state: "ok", value }),
      (error: unknown) => alive && setInfo({ state: "error", message: message(error) }),
    );
    // The header's name and Node: the core's, best effort.
    api.summary(run).then(
      (value) => alive && setSummary(value),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [api, run]);

  // The shell's header: « IDE lite › <Run> », the branch, the Node at work,
  // and the palette's button.
  useEffect(() => {
    shell.setTitle("IDE lite", SquareCode);
    // The core draws its chevron between two crumbs only, none after the
    // title: the « › » of the mockup comes with the Run's name.
    shell.setBreadcrumb([`› ${summary?.name ?? run ?? ""}`]);
    const branch = info.state === "ok" ? info.value.branch : null;
    shell.setActions(
      <span className="ide-header">
        {branch && (
          <Chip mono icon={GitBranch} title="Branche du Run">
            {branch}
          </Chip>
        )}
        {summary?.runningNode && (
          <Chip tone="running" title="Un Node écrit dans ce worktree">
            {`Node ${summary.runningNode} en cours`}
          </Chip>
        )}
        <IconButton icon={Search} size="sm" label="Ouvrir un fichier" kbd="Ctrl+P" onClick={() => setPalette(true)} />
      </span>,
    );
  }, [shell, run, summary, info]);

  useEffect(() => () => shell.setActions(null), [shell]);

  const load = useCallback((path: string, ignored: boolean) => api.tree(run ?? "", path, ignored), [api, run]);

  // The git state: once the Run is open, after each write, and every few
  // seconds while the page is visible; one read at a time, the last wins.
  const ready = info.state === "ok";
  const statusAsked = useRef(0);
  const refreshStatus = useCallback(() => {
    if (!run || !ready) return;
    const asked = ++statusAsked.current;
    api.status(run).then(
      (status) => {
        if (asked === statusAsked.current) setChanges(status.files);
      },
      () => undefined,
    );
  }, [api, run, ready]);
  useEffect(() => {
    refreshStatus();
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") refreshStatus();
    }, STATUS_POLL_MS);
    return () => window.clearInterval(timer);
  }, [refreshStatus]);
  const statuses = useMemo(() => new Map(changes.map((file) => [file.path, file.status])), [changes]);

  const open = useCallback(
    (path: string, at?: Omit<Target, "key">) => {
      setTabs((before) => openTab(before, path));
      setRecents((before) => touch(before, path));
      setTarget((before) => (at ? { ...at, path, key: (before?.key ?? 0) + 1 } : before?.path === path ? null : before));
      const known = files.get(path);
      if (!run || (known && known.state !== "error")) return;
      setFiles((before) => withEntry(before, path, { state: "loading" }));
      api.file(run, path).then(
        (value) => setFiles((before) => withEntry(before, path, { state: "ok", value })),
        (error: unknown) => setFiles((before) => withEntry(before, path, { state: "error", message: message(error) })),
      );
    },
    [api, run, files],
  );

  const writeRefusal = info.state === "ok" && !info.value.writable ? (info.value.read_only_reason ?? READ_ONLY_FALLBACK) : null;

  const isDirty = useCallback(
    (path: string) => {
      const draft = drafts.get(path);
      const file = files.get(path);
      return draft !== undefined && file?.state === "ok" && draft !== file.value.content;
    },
    [drafts, files],
  );

  const dirty = useMemo(() => new Set(tabs.open.filter(isDirty)), [tabs.open, isDirty]);

  const discard = useCallback((path: string) => {
    setTabs((before) => closeTab(before, path));
    setFiles((before) => withEntry(before, path, undefined));
    setDrafts((before) => withEntry(before, path, undefined));
  }, []);

  // A tab with changes not saved closes once confirmed.
  const close = useCallback(
    (path: string) => {
      if (isDirty(path)) setClosing(path);
      else discard(path);
    },
    [isDirty, discard],
  );

  const reload = useCallback(
    async (path: string) => {
      if (!run) return;
      const value = await api.file(run, path);
      setFiles((before) => withEntry(before, path, { state: "ok", value }));
      setDrafts((before) => withEntry(before, path, undefined));
      setDocKeys((before) => withEntry(before, path, (before.get(path) ?? 0) + 1));
    },
    [api, run],
  );

  const save = useCallback(
    async (path: string, force = false) => {
      const file = files.get(path);
      const draft = drafts.get(path);
      if (!run || saving.has(path) || notEditable(file, writeRefusal) || file?.state !== "ok") return;
      if (draft === undefined || (!force && draft === file.value.content)) return;
      setSaving((before) => new Set(before).add(path));
      try {
        const value = await api.save(run, path, draft, file.value.fingerprint, force);
        setFiles((before) => withEntry(before, path, { state: "ok", value }));
        // What was typed during the save stays a draft.
        setDrafts((before) => (before.get(path) === draft ? withEntry(before, path, undefined) : before));
        setConflict(null);
        refreshStatus();
      } catch (error) {
        if (isConflict(error)) {
          const fingerprint = error.body?.fingerprint;
          setConflict({ path, fingerprint: typeof fingerprint === "string" ? fingerprint : null });
        } else {
          toast(message(error), "error", { title: `Enregistrement de ${baseName(path)} impossible` });
        }
      } finally {
        setSaving((before) => {
          const next = new Set(before);
          next.delete(path);
          return next;
        });
      }
    },
    [api, run, files, drafts, saving, writeRefusal, refreshStatus],
  );

  // Ctrl+S saves the tab on screen; Ctrl+W closes it; Escape with files not
  // saved asks before the shell closes the page (it listens on `window`, after
  // `document`: a prevented Escape leaves the page open).
  const dialogOpen = conflict !== null || closing !== null || leaving || deleting !== null;
  const find = useCallback((query: string) => api.find(run ?? "", query), [api, run]);
  const search = useCallback((query: string, options: SearchOptions) => api.search(run ?? "", query, options), [api, run]);
  const openMatch = useCallback(
    (match: TextMatch) => open(match.path, { line: match.line, column: match.column, length: match.length }),
    [open],
  );

  // Ctrl+Shift+F: the field of the Recherche panel, once it is shown.
  useEffect(() => {
    if (focusSearch > 0) searchPanel.current?.focus();
  }, [focusSearch]);

  // Ctrl+S saves the tab on screen; Ctrl+W closes it; Ctrl+P opens the
  // palette, Ctrl+Shift+F the Recherche panel. Escape with files not saved
  // asks before the shell closes the page (it listens on `window`, after
  // `document`: a prevented Escape leaves the page open).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const command = (event.ctrlKey || event.metaKey) && !event.altKey;
      const key = event.key.toLowerCase();
      if (command && !event.shiftKey && key === "s") {
        event.preventDefault();
        if (tabs.active && !dialogOpen) void save(tabs.active);
      } else if (command && !event.shiftKey && key === "w") {
        if (!tabs.active) return;
        event.preventDefault();
        if (!dialogOpen) close(tabs.active);
      } else if (command && !event.shiftKey && key === "p") {
        event.preventDefault();
        if (!dialogOpen) setPalette(true);
      } else if (command && event.shiftKey && key === "f") {
        event.preventDefault();
        if (dialogOpen) return;
        setPalette(false);
        setPanel("search");
        setFocusSearch((count) => count + 1);
      } else if (event.key === "Escape" && !dialogOpen && !event.defaultPrevented && dirty.size > 0) {
        event.preventDefault();
        setLeaving(true);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [tabs.active, close, save, dialogOpen, dirty]);

  // Leaving the browser's page with changes not saved: the browser asks.
  const hasDirty = dirty.size > 0;
  useEffect(() => {
    if (!hasDirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [hasDirty]);

  const editorTabs = useMemo(
    () =>
      tabs.open.map((path) => {
        const file = files.get(path);
        return { path, ignored: file?.state === "ok" && file.value.ignored, dirty: dirty.has(path) };
      }),
    [tabs.open, files, dirty],
  );

  const openRef = useRef(open);
  openRef.current = open;
  const treeActions: TreeActions = useMemo(
    () => ({
      readOnlyReason: writeRefusal,
      create: async (parent: string, name: string, kind: NewKind) => {
        const entry = await api.create(run ?? "", joinPath(parent, name), kind);
        setTreeVersion((version) => version + 1);
        refreshStatus();
        if (entry.kind === "file") openRef.current(entry.path);
      },
      rename: async (entry: Entry, to: string) => {
        const renamed = await api.rename(run ?? "", entry.path, to);
        const from = entry.path;
        setTabs((before) => renameTabs(before, from, renamed.path));
        setFiles((before) =>
          new Map(
            [...moveKeys(before, from, renamed.path)].map(([key, loaded]) => [
              key,
              loaded.state === "ok" ? { ...loaded, value: { ...loaded.value, path: key } } : loaded,
            ]),
          ),
        );
        setDrafts((before) => moveKeys(before, from, renamed.path));
        setDocKeys((before) => moveKeys(before, from, renamed.path));
        setRecents((before) => before.map((path) => movedPath(path, from, renamed.path)));
        setTarget((before) => (before ? { ...before, path: movedPath(before.path, from, renamed.path) } : before));
        setTreeVersion((version) => version + 1);
        refreshStatus();
      },
      remove: (entry: Entry) => setDeleting(entry),
      copyPath: (entry: Entry) => {
        void copyToClipboard(entry.path).then((copied) => toast(copied ? "Chemin copié" : "Copie impossible", copied ? "success" : "error"));
      },
    }),
    [api, run, writeRefusal, refreshStatus],
  );

  const commit = useCallback((paths: string[], text: string) => api.commit(run ?? "", paths, text), [api, run]);
  const saveAll = useCallback(
    async (paths: string[]) => {
      for (const path of paths) await save(path);
    },
    [save],
  );
  const onCommitted = useCallback((_committed: Committed) => refreshStatus(), [refreshStatus]);

  const confirmDelete = async (entry: Entry) => {
    await api.remove(run ?? "", entry.path);
    setTabs((before) => closeTabsUnder(before, entry.path));
    setFiles((before) => dropKeys(before, entry.path));
    setDrafts((before) => dropKeys(before, entry.path));
    setRecents((before) => before.filter((path) => !isUnder(path, entry.path)));
    setTreeVersion((version) => version + 1);
    refreshStatus();
    toast(`${entry.name} supprimé`, "success");
  };

  if (info.state === "error") {
    return (
      <div className="ide-page ide-page--blocked">
        <Banner tone="failed" icon={Lock} title="IDE lite indisponible" text={info.message} wrap />
      </div>
    );
  }

  const active = tabs.active;
  const file = active ? files.get(active) : undefined;
  const conflictFile = conflict ? files.get(conflict.path) : undefined;

  return (
    <div className="ide-page">
      <aside className="ide-side">
        <div className="ide-side__tabs">
          <Tabs
            items={[
              { value: "files", label: "Fichiers", icon: Folder },
              { value: "search", label: "Recherche", icon: Search, kbd: "Ctrl+Shift+F" },
              { value: "commit", label: "Commit", icon: GitCommitHorizontal, count: changes.length },
            ]}
            value={panel}
            onChange={setPanel}
            label="Panneaux de l'IDE lite"
          />
        </div>
        {(searchShown || panel === "search") && (
          <div className="ide-side__panel" hidden={panel !== "search"}>
            <SearchPanel ref={searchPanel} search={search} onOpen={openMatch} />
          </div>
        )}
        {info.state === "ok" && (commitShown || panel === "commit") && (
          <div className="ide-side__panel" hidden={panel !== "commit"}>
            <CommitPanel
              files={changes}
              dirty={dirty}
              readOnlyReason={writeRefusal}
              author={info.value.author ?? null}
              branch={info.value.branch}
              onOpen={(path) => open(path)}
              onSaveAll={saveAll}
              commit={commit}
              onCommitted={onCommitted}
            />
          </div>
        )}
        <div className="ide-side__panel" hidden={panel !== "files"}>
          <div className="ide-side__head d-bar">
            <span className="d-caps">Worktree</span>
            <span className="ide-side__actions">
              <IconButton
                icon={FilePlus}
                size="sm"
                label="Nouveau fichier"
                description="À la racine du worktree"
                disabledReason={writeRefusal ?? undefined}
                onClick={() => setCreateRequest((before) => ({ parent: "", kind: "file", key: (before?.key ?? 0) + 1 }))}
              />
              <IconButton
                icon={FolderPlus}
                size="sm"
                label="Nouveau dossier"
                description="À la racine du worktree"
                disabledReason={writeRefusal ?? undefined}
                onClick={() => setCreateRequest((before) => ({ parent: "", kind: "dir", key: (before?.key ?? 0) + 1 }))}
              />
              <IconButton
                icon={showIgnored ? Eye : EyeOff}
                size="sm"
                label={showIgnored ? "Masquer les fichiers ignorés" : "Afficher les fichiers ignorés"}
                description="En lecture seule ; .git n'est jamais montré"
                pressed={showIgnored}
                onClick={() => setShowIgnored((shown) => !shown)}
              />
              <IconButton icon={ListCollapse} size="sm" label="Tout replier" onClick={() => setCollapseKey((key) => key + 1)} />
            </span>
          </div>
          {info.state === "ok" ? (
            <FileTree
              load={load}
              showIgnored={showIgnored}
              activePath={active}
              onOpen={(entry: Entry) => open(entry.path)}
              collapseKey={collapseKey}
              version={treeVersion}
              dirty={dirty}
              statuses={statuses}
              actions={treeActions}
              createRequest={createRequest}
            />
          ) : (
            <div className="ide-tree__note d-meta">Chargement…</div>
          )}
        </div>
      </aside>
      <section className="ide-main">
        <EditorTabs tabs={editorTabs} active={active} onSelect={(path) => setTabs((before) => ({ ...before, active: path }))} onClose={close} />
        {active ? (
          <>
            <PathBar
              path={active}
              saveRefusal={notEditable(file, writeRefusal) ?? (dirty.has(active) ? null : "Aucune modification à enregistrer")}
              saving={saving.has(active)}
              onSave={() => void save(active)}
            />
            {writeRefusal ? (
              <div className="ide-banner">
                <Banner tone="skipped" icon={Lock} title="Lecture seule" text={writeRefusal} />
              </div>
            ) : (
              file?.state === "ok" &&
              file.value.ignored && (
                <div className="ide-banner">
                  <Banner tone="skipped" icon={Lock} title="Fichier ignoré" text="Montré en lecture seule." />
                </div>
              )
            )}
            <div className="ide-editor">
              <Editor
                path={active}
                file={file}
                draft={drafts.get(active)}
                docKey={docKeys.get(active) ?? 0}
                readOnly={notEditable(file, writeRefusal) !== null}
                onChange={(text) => setDrafts((before) => withEntry(before, active, text))}
                onCursor={setCursor}
                target={target?.path === active ? target : null}
              />
            </div>
            <StatusBar path={active} file={file} cursor={cursor} dirty={dirty.has(active)} writeRefusal={writeRefusal} />
          </>
        ) : (
          <div className="ide-editor ide-editor--empty">
            <EmptyState icon={SquareCode}>
              Aucun fichier ouvert : choisissez-en un dans l'arbre.
            </EmptyState>
          </div>
        )}
      </section>
      {conflict && (
        <ConflictModal
          conflict={conflict}
          readWith={conflictFile?.state === "ok" ? conflictFile.value.fingerprint : ""}
          onCancel={() => setConflict(null)}
          onReload={async () => {
            try {
              await reload(conflict.path);
              setConflict(null);
            } catch (error) {
              toast(message(error), "error", { title: "Rechargement impossible" });
            }
          }}
          onOverwrite={() => void save(conflict.path, true)}
        />
      )}
      {closing && (
        <ConfirmDialog
          title={`Fermer ${baseName(closing)} sans enregistrer ?`}
          consequence="Modifications perdues"
          target={closing}
          actionLabel="Fermer sans enregistrer"
          cancelLabel="Annuler"
          danger
          onConfirm={() => {
            discard(closing);
            setClosing(null);
          }}
          onClose={() => setClosing(null)}
        />
      )}
      {leaving && (
        <ConfirmDialog
          title="Fermer l'IDE lite sans enregistrer ?"
          consequence="Modifications perdues"
          actionLabel="Fermer sans enregistrer"
          cancelLabel="Annuler"
          danger
          onConfirm={() => {
            setLeaving(false);
            shell.close();
          }}
          onClose={() => setLeaving(false)}
        >
          <ul className="ide-unsaved d-mono" aria-label="Fichiers non enregistrés">
            {[...dirty].map((path) => (
              <li key={path}>{path}</li>
            ))}
          </ul>
        </ConfirmDialog>
      )}
      {deleting && (
        <ConfirmDialog
          title={`Supprimer ${deleting.name} ?`}
          consequence={deleting.kind === "dir" ? "Le dossier et son contenu" : "Suppression définitive"}
          target={deleting.path}
          actionLabel="Supprimer"
          cancelLabel="Annuler"
          pendingLabel="Suppression…"
          failedTitle="Suppression impossible"
          danger
          onConfirm={() => confirmDelete(deleting)}
          onClose={() => setDeleting(null)}
        />
      )}
      {palette && <QuickOpen find={find} recents={recents} onOpen={(path) => open(path)} onClose={() => setPalette(false)} />}
    </div>
  );
}

/** « Le fichier a changé sur le disque »: cancel, reload the disk's version, or overwrite with mine. */
function ConflictModal({
  conflict,
  readWith,
  onCancel,
  onReload,
  onOverwrite,
}: {
  conflict: Conflict;
  readWith: string;
  onCancel: () => void;
  onReload: () => void;
  onOverwrite: () => void;
}) {
  const gone = conflict.fingerprint === null;
  return (
    <Modal
      title={gone ? "Le fichier a été supprimé du disque" : "Le fichier a changé sur le disque"}
      icon={<TriangleAlert size={14} aria-hidden="true" />}
      // Three buttons leave the « m » footer no room for « Empreinte lue <hash> »: « l » shows it whole.
      size={gone ? "m" : "l"}
      onClose={onCancel}
      data-testid="conflict-modal"
      footerNote={
        readWith ? (
          <span className="d-mono" title={readWith}>
            {`Empreinte lue ${readWith.replace("sha256:", "").slice(0, 8)}`}
          </span>
        ) : undefined
      }
      actions={
        <>
          <Button onClick={onCancel}>Annuler</Button>
          {!gone && <Button onClick={onReload}>Recharger la version du disque</Button>}
          <Button tone="danger" onClick={onOverwrite}>
            {gone ? "Recréer avec ma version" : "Écraser avec ma version"}
          </Button>
        </>
      }
    >
      <p className="ide-conflict__text">
        <code className="d-mono">{conflict.path}</code>
        {gone
          ? " a été supprimé depuis que vous l'avez ouvert, probablement par un Node du Run. Enregistrer maintenant le recréerait."
          : " a été modifié depuis que vous l'avez ouvert, probablement par un Node du Run. Enregistrer maintenant remplacerait ces changements."}
      </p>
    </Modal>
  );
}

/** The crumbs of the file's path, « Copier le chemin » and « Enregistrer » at the right. */
function PathBar({
  path,
  saveRefusal,
  saving,
  onSave,
}: {
  path: string;
  /** Why the save is greyed, or null. */
  saveRefusal: string | null;
  saving: boolean;
  onSave: () => void;
}) {
  const parts = path.split("/");
  const copy = () => {
    void copyToClipboard(path).then((copied) => toast(copied ? "Chemin copié" : "Copie impossible", copied ? "success" : "error"));
  };
  return (
    <div className="ide-pathbar d-bar">
      <nav className="ide-pathbar__crumbs d-mono" aria-label="Chemin du fichier">
        {parts.map((part, index) => (
          <span key={index} className={index === parts.length - 1 ? "ide-pathbar__file" : "ide-pathbar__dir"}>
            {index > 0 && <span className="ide-pathbar__sep" aria-hidden="true">›</span>}
            {part}
          </span>
        ))}
      </nav>
      <span className="ide-pathbar__actions">
        <IconButton icon={Copy} size="sm" label="Copier le chemin" onClick={copy} />
        <IconButton
          icon={Save}
          size="sm"
          label="Enregistrer"
          kbd="Ctrl+S"
          disabledReason={saving ? "Enregistrement en cours" : (saveRefusal ?? undefined)}
          onClick={onSave}
        />
      </span>
    </div>
  );
}

/** The file on screen: its text, or why it is not shown. */
function Editor({
  path,
  file,
  draft,
  docKey,
  readOnly,
  onChange,
  onCursor,
  target,
}: {
  path: string;
  file: Loaded<FileContent> | undefined;
  /** The text typed and not saved, if any. */
  draft: string | undefined;
  docKey: number;
  readOnly: boolean;
  onChange: (text: string) => void;
  onCursor: (cursor: Cursor) => void;
  target: Target | null;
}) {
  if (!file || file.state === "loading") {
    return (
      <div className="ide-editor__state">
        <EmptyState icon={LoaderCircle} spin>
          Chargement…
        </EmptyState>
      </div>
    );
  }
  if (file.state === "error") {
    return (
      <div className="ide-editor__state">
        <Banner tone="failed" title="Lecture impossible" text={file.message} wrap />
      </div>
    );
  }
  const content = file.value;
  if (content.binary) {
    return (
      <div className="ide-editor__state">
        <EmptyState icon={FileWarning}>{`Fichier binaire (${formatSize(content.size)}), non affiché`}</EmptyState>
      </div>
    );
  }
  if (content.too_large || content.content === null) {
    return (
      <div className="ide-editor__state">
        <EmptyState icon={FileWarning}>{`Fichier de ${formatSize(content.size)}, au-delà de 1 Mo : non ouvert`}</EmptyState>
      </div>
    );
  }
  return (
    <CodeView
      path={path}
      text={draft ?? content.content}
      docKey={docKey}
      language={languageOf(path).id}
      readOnly={readOnly}
      onChange={onChange}
      onCursor={onCursor}
      target={target}
    />
  );
}

/** Ln/Col, the language, the encoding; at the right, the state: not saved, saved, read-only. */
function StatusBar({
  path,
  file,
  cursor,
  dirty,
  writeRefusal,
}: {
  path: string;
  file: Loaded<FileContent> | undefined;
  cursor: Cursor;
  dirty: boolean;
  writeRefusal: string | null;
}) {
  const shown = file?.state === "ok" && file.value.content !== null && !file.value.binary;
  const ignored = file?.state === "ok" && file.value.ignored;
  const locked = writeRefusal !== null || ignored || !shown;
  return (
    <footer className="ide-status d-meta" aria-label="Barre d'état">
      {shown && <span>{`Ln ${cursor.line}, Col ${cursor.column}`}</span>}
      <span>{languageOf(path).label}</span>
      {shown && <span>UTF-8</span>}
      {dirty ? (
        <span className="ide-status__end ide-status__end--dirty">
          <span className="ide-status__dot" aria-hidden="true" />
          Non enregistré · <Kbd>Ctrl+S</Kbd>
        </span>
      ) : locked ? (
        <span className="ide-status__end" title={writeRefusal ?? undefined}>
          <Lock size={11} aria-hidden="true" />
          {ignored ? "Fichier ignoré, lecture seule" : shown ? "Lecture seule" : "Non éditable"}
        </span>
      ) : (
        <span className="ide-status__end">Enregistré</span>
      )}
    </footer>
  );
}
