// The IDE lite of a Run (IIP-3, read-only): the full-window page its toolbar
// button opens by deep link (`#/ext/ide/topbar/end/<run>`). The core's shell
// holds the header (« IDE lite › <Run> », the branch, the Node at work) and
// closes on ✕ or Escape. A 300 px sidebar holds the tree of the worktree; the
// files open in tabs, coloured by CodeMirror 6, under a path bar and over a
// status bar.
import { useCallback, useEffect, useMemo, useState } from "react";
import { Banner, Chip, copyToClipboard, EmptyState, IconButton, Tabs, toast } from "@pdo/extension-ui";
import { Copy, Eye, EyeOff, FileWarning, Folder, GitBranch, ListCollapse, LoaderCircle, Lock, SquareCode } from "lucide-react";
import { httpApi, type Entry, type FileContent, type IdeApi, type RunInfo, type RunSummary } from "./api";
import CodeView, { type Cursor } from "./CodeView";
import EditorTabs from "./EditorTabs";
import FileTree from "./FileTree";
import { closeTab, formatSize, languageOf, NO_TABS, openTab, runOfPath, type TabsState } from "./model";
import type { PageProps } from "./contract";

type Loaded<T> = { state: "loading" } | { state: "ok"; value: T } | { state: "error"; message: string };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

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

  // The Run: refused, archived or unknown, the page says why and shows nothing.
  useEffect(() => {
    setInfo({ state: "loading" });
    setTabs(NO_TABS);
    setFiles(new Map());
    setSummary(null);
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

  // The shell's header: « IDE lite › <Run> », the branch, the Node at work.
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
      </span>,
    );
  }, [shell, run, summary, info]);

  useEffect(() => () => shell.setActions(null), [shell]);

  const load = useCallback((path: string, ignored: boolean) => api.tree(run ?? "", path, ignored), [api, run]);

  const open = useCallback(
    (path: string) => {
      setTabs((before) => openTab(before, path));
      const known = files.get(path);
      if (!run || (known && known.state !== "error")) return;
      setFiles((before) => new Map(before).set(path, { state: "loading" }));
      api.file(run, path).then(
        (value) => setFiles((before) => new Map(before).set(path, { state: "ok", value })),
        (error: unknown) => setFiles((before) => new Map(before).set(path, { state: "error", message: message(error) })),
      );
    },
    [api, run, files],
  );

  const close = useCallback((path: string) => {
    setTabs((before) => closeTab(before, path));
    setFiles((before) => {
      const next = new Map(before);
      next.delete(path);
      return next;
    });
  }, []);

  // Ctrl+W closes the tab on screen (Escape is the shell's: it closes the page).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "w") {
        if (!tabs.active) return;
        event.preventDefault();
        close(tabs.active);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [tabs.active, close]);

  const editorTabs = useMemo(
    () =>
      tabs.open.map((path) => {
        const file = files.get(path);
        return { path, ignored: file?.state === "ok" && file.value.ignored };
      }),
    [tabs.open, files],
  );

  if (info.state === "error") {
    return (
      <div className="ide-page ide-page--blocked">
        <Banner tone="failed" icon={Lock} title="IDE lite indisponible" text={info.message} wrap />
      </div>
    );
  }

  const active = tabs.active;
  const file = active ? files.get(active) : undefined;

  return (
    <div className="ide-page">
      <aside className="ide-side">
        <div className="ide-side__tabs">
          <Tabs items={[{ value: "files", label: "Fichiers", icon: Folder }]} value="files" onChange={() => undefined} label="Panneaux de l'IDE lite" />
        </div>
        <div className="ide-side__head d-bar">
          <span className="d-caps">Worktree</span>
          <span className="ide-side__actions">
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
          <FileTree load={load} showIgnored={showIgnored} activePath={active} onOpen={(entry: Entry) => open(entry.path)} collapseKey={collapseKey} />
        ) : (
          <div className="ide-tree__note d-meta">Chargement…</div>
        )}
      </aside>
      <section className="ide-main">
        <EditorTabs tabs={editorTabs} active={active} onSelect={(path) => setTabs((before) => ({ ...before, active: path }))} onClose={close} />
        {active ? (
          <>
            <PathBar path={active} />
            <div className="ide-editor">
              <Editor path={active} file={file} onCursor={setCursor} />
            </div>
            <StatusBar path={active} file={file} cursor={cursor} />
          </>
        ) : (
          <div className="ide-editor ide-editor--empty">
            <EmptyState icon={SquareCode}>
              Aucun fichier ouvert : choisissez-en un dans l'arbre.
            </EmptyState>
          </div>
        )}
      </section>
    </div>
  );
}

/** The crumbs of the file's path, « Copier le chemin » at the right. */
function PathBar({ path }: { path: string }) {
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
      <IconButton icon={Copy} size="sm" label="Copier le chemin" onClick={copy} />
    </div>
  );
}

/** The file on screen: its text, or why it is not shown. */
function Editor({ path, file, onCursor }: { path: string; file: Loaded<FileContent> | undefined; onCursor: (cursor: Cursor) => void }) {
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
  return <CodeView path={path} text={content.content} language={languageOf(path).id} onCursor={onCursor} />;
}

/** Ln/Col, the language, the encoding; at the right, the state. */
function StatusBar({ path, file, cursor }: { path: string; file: Loaded<FileContent> | undefined; cursor: Cursor }) {
  const shown = file?.state === "ok" && file.value.content !== null && !file.value.binary;
  const ignored = file?.state === "ok" && file.value.ignored;
  return (
    <footer className="ide-status d-meta" aria-label="Barre d'état">
      {shown && <span>{`Ln ${cursor.line}, Col ${cursor.column}`}</span>}
      <span>{languageOf(path).label}</span>
      {shown && <span>UTF-8</span>}
      <span className="ide-status__end">
        <Lock size={11} aria-hidden="true" />
        {ignored ? "Fichier ignoré, lecture seule" : "Lecture seule"}
      </span>
    </footer>
  );
}
