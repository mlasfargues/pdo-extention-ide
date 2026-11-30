// The tree of the Worktree du Run (an extension component: the kit has no
// tree): 24 px rows, 12 px of indentation per level, chevrons, lucide icons.
// A folder loads its entries when it is first opened; the Fichiers ignorés
// show only with the toggle, in italics, with a lock (read-only). `.git` is
// never among them (the server leaves it out).
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDown, ChevronRight, File, FileCode, FileText, Folder, FolderOpen, Lock } from "lucide-react";
import type { Entry, Listing } from "./api";
import { languageOf } from "./model";

type Loaded = { state: "loading" } | { state: "ok"; listing: Listing } | { state: "error"; message: string };

export interface FileTreeProps {
  /** The entries of a folder (`""`: the worktree). */
  load: (path: string, showIgnored: boolean) => Promise<Listing>;
  showIgnored: boolean;
  /** The file on screen, highlighted. */
  activePath: string | null;
  onOpen: (entry: Entry) => void;
  /** Grows by one at each « Tout replier ». */
  collapseKey: number;
}

const ROW_PAD = 8;
const INDENT = 12;

export function FileIcon({ path }: { path: string }) {
  const language = languageOf(path).id;
  if (language === "markdown" || language === "text") return <FileText size={14} aria-hidden="true" />;
  if (language === "json" || language === "yaml" || language === "toml") return <File size={14} aria-hidden="true" />;
  return <FileCode size={14} aria-hidden="true" />;
}

export default function FileTree({ load, showIgnored, activePath, onOpen, collapseKey }: FileTreeProps) {
  const [folders, setFolders] = useState<ReadonlyMap<string, Loaded>>(() => new Map());
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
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

  // The worktree, and every open folder again when the toggle changes.
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  useEffect(() => {
    generation.current += 1;
    fetchFolder("");
    for (const path of expandedRef.current) fetchFolder(path);
  }, [fetchFolder]);

  useEffect(() => {
    if (collapseKey > 0) setExpanded(new Set());
  }, [collapseKey]);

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
    }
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
    if (folder.listing.entries.length === 0 && level > 0) {
      return (
        <div className="ide-tree__note d-meta" style={{ paddingLeft: ROW_PAD + level * INDENT }}>
          Dossier vide
        </div>
      );
    }
    return folder.listing.entries.map((entry) => {
      const open = entry.kind === "dir" && expanded.has(entry.path);
      const classes = ["ide-tree__row", "d-row"];
      if (entry.ignored) classes.push("ide-tree__row--ignored");
      if (entry.path === activePath) classes.push("ide-tree__row--active");
      return (
        <div key={entry.path} role="none">
          <div
            role="treeitem"
            tabIndex={0}
            aria-level={level + 1}
            aria-expanded={entry.kind === "dir" ? open : undefined}
            aria-selected={entry.path === activePath}
            data-path={entry.path}
            data-ignored={entry.ignored ? "true" : undefined}
            className={classes.join(" ")}
            style={{ paddingLeft: ROW_PAD + level * INDENT }}
            title={entry.ignored ? `${entry.path} (ignoré, lecture seule)` : entry.path}
            onClick={() => activate(entry)}
            onKeyDown={(event) => onKeyDown(event, entry)}
          >
            <span className="ide-tree__chevron" aria-hidden="true">
              {entry.kind === "dir" && (open ? <ChevronDown size={12} /> : <ChevronRight size={12} />)}
            </span>
            <span className="ide-tree__icon">
              {entry.kind === "dir" ? (
                open ? <FolderOpen size={14} aria-hidden="true" /> : <Folder size={14} aria-hidden="true" />
              ) : (
                <FileIcon path={entry.path} />
              )}
            </span>
            <span className="ide-tree__name">{entry.name}</span>
            {entry.ignored && <Lock size={11} className="ide-tree__lock" aria-label="Ignoré, lecture seule" />}
          </div>
          {open && <div role="group">{rows(entry.path, level + 1)}</div>}
        </div>
      );
    });
  };

  return (
    <div className="ide-tree" role="tree" aria-label="Fichiers du worktree">
      {rows("", 0)}
    </div>
  );
}
