// The tree of the Worktree du Run (an extension component: the kit has no
// tree): 24 px rows, 12 px of indentation per level, chevrons, lucide icons.
// A folder loads its entries when it is first opened; the Fichiers ignorés
// show only with the toggle, in italics, with a lock (read-only). `.git` is
// never among them (the server leaves it out).
//
// Each row has a « ⋯ » menu on hover (IIP-4): « Nouveau fichier ici » and
// « Nouveau dossier ici » on a folder, « Renommer » (F2, a field in place),
// « Copier le chemin », « Supprimer » (Suppr). The writes stay visible and
// greyed with their reason when refused (read-only, a Fichier ignoré). A file
// modified and not saved shows a dot.
//
// A changed file shows its git marker (IIP-6): `M`, `A`, `D`, `U`, its name in
// the marker's colour.
// An entry an agent just wrote (IIP-5) flashes and shows a pulsing robot; a
// folded folder shows it when an entry inside was written.
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Menu, TextInput, type MenuEntry } from "@pdo/extension-ui";
import {
  Bot,
  ChevronDown,
  ChevronRight,
  Copy,
  Ellipsis,
  File,
  FileCode,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Lock,
  Pencil,
  Trash2,
} from "lucide-react";
import type { Entry, Listing, NewKind } from "./api";
import { isUnder, joinPath, languageOf, nameProblem, parentOf, STATUS_LABEL } from "./model";

type Loaded = { state: "loading" } | { state: "ok"; listing: Listing } | { state: "error"; message: string };

/** Why a Fichier ignoré takes no write. */
export const IGNORED_REASON = "Fichier ignoré : montré en lecture seule";

/** The writes of the tree, the page's. */
export interface TreeActions {
  /** Why every write is refused (the server's decision), or null. */
  readOnlyReason: string | null;
  create(parent: string, name: string, kind: NewKind): Promise<unknown>;
  rename(entry: Entry, to: string): Promise<unknown>;
  /** Asks to delete (the page confirms). */
  remove(entry: Entry): void;
  copyPath(entry: Entry): void;
}

/** A creation asked from outside the tree (the sidebar's buttons). */
export interface CreateRequest {
  parent: string;
  kind: NewKind;
  /** Grows at each request. */
  key: number;
}

export interface FileTreeProps {
  /** The entries of a folder (`""`: the worktree). */
  load: (path: string, showIgnored: boolean) => Promise<Listing>;
  showIgnored: boolean;
  /** The file on screen, highlighted. */
  activePath: string | null;
  onOpen: (entry: Entry) => void;
  /** Grows by one at each « Tout replier ». */
  collapseKey: number;
  /** Grows when the worktree changed: the open folders are read again. */
  version?: number;
  /** The files modified and not saved. */
  dirty?: ReadonlySet<string>;
  /** The git marker of the changed files, by path. */
  statuses?: ReadonlyMap<string, string>;
  /** The entries an agent wrote lately. */
  live?: ReadonlySet<string>;
  actions?: TreeActions;
  createRequest?: CreateRequest | null;
}

type Editing = { mode: "create"; parent: string; kind: NewKind } | { mode: "rename"; entry: Entry } | null;

const ROW_PAD = 8;
const INDENT = 12;
const NO_DIRTY: ReadonlySet<string> = new Set();
const NO_STATUSES: ReadonlyMap<string, string> = new Map();

export function FileIcon({ path }: { path: string }) {
  const language = languageOf(path).id;
  if (language === "markdown" || language === "text") return <FileText size={14} aria-hidden="true" />;
  if (language === "json" || language === "yaml" || language === "toml") return <File size={14} aria-hidden="true" />;
  return <FileCode size={14} aria-hidden="true" />;
}

export default function FileTree({
  load,
  showIgnored,
  activePath,
  onOpen,
  collapseKey,
  version = 0,
  dirty = NO_DIRTY,
  statuses = NO_STATUSES,
  live = NO_DIRTY,
  actions,
  createRequest,
}: FileTreeProps) {
  const [folders, setFolders] = useState<ReadonlyMap<string, Loaded>>(() => new Map());
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [editing, setEditing] = useState<Editing>(null);
  const generation = useRef(0);

  const fetchFolder = useCallback(
    (path: string) => {
      const asked = generation.current;
      setFolders((before) => new Map(before).set(path, before.get(path)?.state === "ok" ? before.get(path)! : { state: "loading" }));
      load(path, showIgnored).then(
        (listing) => {
          if (generation.current === asked) setFolders((before) => new Map(before).set(path, { state: "ok", listing }));
        },
        (error: unknown) => {
          if (generation.current !== asked) return;
          const message = error instanceof Error ? error.message : String(error);
          setFolders((before) => new Map(before).set(path, { state: "error", message }));
        },
      );
    },
    [load, showIgnored],
  );

  // The worktree, and every open folder again when the toggle changes or the
  // worktree changed.
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  useEffect(() => {
    generation.current += 1;
    fetchFolder("");
    for (const path of expandedRef.current) fetchFolder(path);
  }, [fetchFolder, version]);

  useEffect(() => {
    if (collapseKey > 0) setExpanded(new Set());
  }, [collapseKey]);

  const expand = useCallback(
    (path: string) => {
      if (!path) return;
      setExpanded((before) => (before.has(path) ? before : new Set(before).add(path)));
      fetchFolder(path);
    },
    [fetchFolder],
  );

  // A creation asked by the sidebar's buttons: a field at the top of its
  // folder, once per request (not again when the toggle changes `expand`).
  const handledRequest = useRef<number | null>(null);
  useEffect(() => {
    if (!createRequest || handledRequest.current === createRequest.key) return;
    handledRequest.current = createRequest.key;
    expand(createRequest.parent);
    setEditing({ mode: "create", parent: createRequest.parent, kind: createRequest.kind });
  }, [createRequest, expand]);

  const toggle = (entry: Entry) => {
    const open = !expanded.has(entry.path);
    setExpanded((before) => {
      const next = new Set(before);
      if (open) next.add(entry.path);
      else next.delete(entry.path);
      return next;
    });
    if (open && folders.get(entry.path)?.state !== "ok") fetchFolder(entry.path);
  };

  const activate = (entry: Entry) => (entry.kind === "dir" ? toggle(entry) : onOpen(entry));

  const writeReason = (entry: Entry): string | undefined => actions?.readOnlyReason ?? (entry.ignored ? IGNORED_REASON : undefined);

  const startCreate = (parent: string, kind: NewKind) => {
    expand(parent);
    setEditing({ mode: "create", parent, kind });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>, entry: Entry) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      activate(entry);
    } else if (event.key === "ArrowRight" && entry.kind === "dir" && !expanded.has(entry.path)) {
      event.preventDefault();
      toggle(entry);
    } else if (event.key === "ArrowLeft" && entry.kind === "dir" && expanded.has(entry.path)) {
      event.preventDefault();
      toggle(entry);
    } else if (event.key === "F2" && actions && !writeReason(entry)) {
      event.preventDefault();
      setEditing({ mode: "rename", entry });
    } else if (event.key === "Delete" && actions && !writeReason(entry)) {
      event.preventDefault();
      actions.remove(entry);
    }
  };

  const menu = (entry: Entry): MenuEntry[] => {
    if (!actions) return [];
    const reason = writeReason(entry);
    const entries: MenuEntry[] = [];
    if (entry.kind === "dir") {
      entries.push(
        { label: "Nouveau fichier ici", icon: FilePlus, disabledReason: reason, onSelect: () => startCreate(entry.path, "file") },
        { label: "Nouveau dossier ici", icon: FolderPlus, disabledReason: reason, onSelect: () => startCreate(entry.path, "dir") },
        { kind: "separator" },
      );
    }
    entries.push(
      { label: "Renommer", icon: Pencil, kbd: "F2", disabledReason: reason, onSelect: () => setEditing({ mode: "rename", entry }) },
      { label: "Copier le chemin", icon: Copy, onSelect: () => actions.copyPath(entry) },
      { kind: "separator" },
      { label: "Supprimer", icon: Trash2, kbd: "Suppr", danger: true, disabledReason: reason, onSelect: () => actions.remove(entry) },
    );
    return entries;
  };

  const createRow = (parent: string, level: number) => {
    if (editing?.mode !== "create" || editing.parent !== parent || !actions) return null;
    const kind = editing.kind;
    return (
      <div className="ide-tree__row ide-tree__row--editing d-row" style={{ paddingLeft: ROW_PAD + level * INDENT }}>
        <span className="ide-tree__chevron" aria-hidden="true" />
        <span className="ide-tree__icon">{kind === "dir" ? <Folder size={14} aria-hidden="true" /> : <File size={14} aria-hidden="true" />}</span>
        <NameField
          label={kind === "dir" ? `Nom du nouveau dossier dans ${parent || "le worktree"}` : `Nom du nouveau fichier dans ${parent || "le worktree"}`}
          initial=""
          onCancel={() => setEditing(null)}
          onCommit={async (name) => {
            await actions.create(parent, name, kind);
            setEditing(null);
          }}
        />
      </div>
    );
  };

  const rows = (path: string, level: number): ReactNode => {
    const folder = folders.get(path);
    if (!folder || folder.state === "loading") {
      return (
        <div className="ide-tree__note d-meta" style={{ paddingLeft: ROW_PAD + level * INDENT }}>
          Chargement…
        </div>
      );
    }
    if (folder.state === "error") {
      return (
        <div className="ide-tree__note ide-tree__note--error" role="alert" style={{ paddingLeft: ROW_PAD + level * INDENT }}>
          {folder.message}
        </div>
      );
    }
    const creating = createRow(path, level);
    if (folder.listing.entries.length === 0 && level > 0 && !creating) {
      return (
        <div className="ide-tree__note d-meta" style={{ paddingLeft: ROW_PAD + level * INDENT }}>
          Dossier vide
        </div>
      );
    }
    return (
      <>
        {creating}
        {folder.listing.entries.map((entry) => {
          const open = entry.kind === "dir" && expanded.has(entry.path);
          const renaming = editing?.mode === "rename" && editing.entry.path === entry.path;
          const modified = entry.kind === "file" ? dirty.has(entry.path) : false;
          const marker = entry.kind === "file" ? statuses.get(entry.path) : undefined;
          const written = live.has(entry.path);
          const writtenInside = !written && !open && entry.kind === "dir" && [...live].some((path) => path !== entry.path && isUnder(path, entry.path));
          const classes = ["ide-tree__row", "d-row"];
          if (written) classes.push("ide-tree__row--live");
          if (entry.ignored) classes.push("ide-tree__row--ignored");
          if (entry.path === activePath) classes.push("ide-tree__row--active");
          if (modified) classes.push("ide-tree__row--dirty");
          const icon =
            entry.kind === "dir" ? (
              open ? <FolderOpen size={14} aria-hidden="true" /> : <Folder size={14} aria-hidden="true" />
            ) : (
              <FileIcon path={entry.path} />
            );
          return (
            <div key={entry.path} role="none">
              {renaming && actions ? (
                <div className="ide-tree__row ide-tree__row--editing d-row" style={{ paddingLeft: ROW_PAD + level * INDENT }}>
                  <span className="ide-tree__chevron" aria-hidden="true" />
                  <span className="ide-tree__icon">{icon}</span>
                  <NameField
                    label={`Nouveau nom de ${entry.path}`}
                    initial={entry.name}
                    onCancel={() => setEditing(null)}
                    onCommit={async (name) => {
                      if (name !== entry.name) await actions.rename(entry, joinPath(parentOf(entry.path), name));
                      setEditing(null);
                    }}
                  />
                </div>
              ) : (
                <div
                  role="treeitem"
                  tabIndex={0}
                  aria-level={level + 1}
                  aria-expanded={entry.kind === "dir" ? open : undefined}
                  aria-selected={entry.path === activePath}
                  aria-label={entry.name}
                  data-path={entry.path}
                  data-ignored={entry.ignored ? "true" : undefined}
                  data-dirty={modified ? "true" : undefined}
                  data-git={marker}
                  data-live={written || writtenInside ? "true" : undefined}
                  className={classes.join(" ")}
                  style={{ paddingLeft: ROW_PAD + level * INDENT }}
                  title={entry.ignored ? `${entry.path} (ignoré, lecture seule)` : entry.path}
                  onClick={() => activate(entry)}
                  onKeyDown={(event) => onKeyDown(event, entry)}
                >
                  <span className="ide-tree__chevron" aria-hidden="true">
                    {entry.kind === "dir" && (open ? <ChevronDown size={12} /> : <ChevronRight size={12} />)}
                  </span>
                  <span className="ide-tree__icon">{icon}</span>
                  <span className={marker ? `ide-tree__name ide-git-name--${marker}` : "ide-tree__name"}>{entry.name}</span>
                  <span className="ide-tree__end">
                    {modified && <span className="ide-tree__dot" aria-label="Non enregistré" />}
                    {(written || writtenInside) && (
                      <Bot size={12} className="ide-live-bot" aria-label={written ? "Écrit par un agent" : "Un fichier écrit par un agent à l'intérieur"} />
                    )}
                    {entry.ignored && <Lock size={11} className="ide-tree__lock" aria-label="Ignoré, lecture seule" />}
                    {marker && (
                      <span className={`ide-git ide-git--${marker}`} title={STATUS_LABEL[marker] ?? marker}>
                        {marker}
                      </span>
                    )}
                    {actions && (
                      // The menu's clicks stay in the menu: they neither open nor fold the row.
                      <span className="ide-tree__menu" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
                        <Menu
                          label={`Actions sur ${entry.name}`}
                          align="end"
                          entries={menu(entry)}
                          trigger={({ open: shown, toggle: flip }) => (
                            <button
                              type="button"
                              className={`ide-tree__more${shown ? " ide-tree__more--open" : ""}`}
                              aria-label={`Actions sur ${entry.name}`}
                              aria-haspopup="menu"
                              aria-expanded={shown}
                              tabIndex={-1}
                              onClick={flip}
                            >
                              <Ellipsis size={14} aria-hidden="true" />
                            </button>
                          )}
                        />
                      </span>
                    )}
                  </span>
                </div>
              )}
              {open && <div role="group">{rows(entry.path, level + 1)}</div>}
            </div>
          );
        })}
      </>
    );
  };

  return (
    <div className="ide-tree" role="tree" aria-label="Fichiers du worktree">
      {rows("", 0)}
    </div>
  );
}

/** A name typed in place: Enter commits, Escape cancels, leaving commits a
 *  name typed and cancels an empty one. A refusal stays on screen. */
function NameField({
  label,
  initial,
  onCommit,
  onCancel,
}: {
  label: string;
  initial: string;
  onCommit: (name: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [problem, setProblem] = useState<string | null>(null);
  const busy = useRef(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const field = input.current;
    if (!field) return;
    field.focus();
    // The name without its extension selected, as in a file manager.
    const dot = initial.lastIndexOf(".");
    field.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, [initial]);

  const commit = async () => {
    if (busy.current) return;
    const name = value.trim();
    if (name === initial) {
      onCancel();
      return;
    }
    const invalid = nameProblem(name);
    if (invalid) {
      setProblem(invalid);
      return;
    }
    busy.current = true;
    try {
      await onCommit(name);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      input.current?.focus();
    } finally {
      busy.current = false;
    }
  };

  return (
    <span className="ide-tree__field">
      <TextInput
        ref={input}
        small
        mono
        aria-label={label}
        value={value}
        invalid={problem !== null}
        title={problem ?? undefined}
        onChange={(event) => {
          setValue(event.target.value);
          setProblem(null);
        }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Enter") {
            event.preventDefault();
            void commit();
          } else if (event.key === "Escape") {
            // Not the shell's Escape: the page stays open.
            event.preventDefault();
            onCancel();
          }
        }}
        onBlur={() => {
          if (busy.current || problem) return;
          if (value.trim() === "" || value.trim() === initial) onCancel();
          else void commit();
        }}
      />
      {problem && (
        <span className="ide-tree__problem" role="alert">
          {problem}
        </span>
      )}
    </span>
  );
}
