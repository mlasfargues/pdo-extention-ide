// The Commit panel of the sidebar (IIP-6, ADR-0002): the changed files of the
// worktree, each with a box to check, and the form of a Commit IDE. Nothing is
// checked by default: only what the person checks enters the commit, as it is
// on disk; the others, and the index of the agents, are left alone.
//
// - a « check all » box (mixed when some are), « MODIFICATIONS n »;
// - a row per file: box, icon, name (a click opens it), folder, a dot when it
//   is not saved, its git marker (a deleted file's name struck through);
// - an `awaiting` banner when a checked file is not saved (« Le commit prend
//   la version du disque », « Tout enregistrer »);
// - the message (required), the author, « Commiter N fichiers » (Ctrl+Entrée);
// - a locked repository: a `failed` banner, « Réessayer »; nothing committed;
// - once committed: a toast with the sha, the boxes cleared, the last commit
//   recalled under the form.
// Read-only (the write refused): everything shown, boxes and button greyed
// with the refusal's sentence.
import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { Avatar, Banner, Button, Checkbox, EmptyState, TextArea, toast } from "@pdo/extension-ui";
import { CircleCheck, GitCommitHorizontal } from "lucide-react";
import { isLocked, type Author, type Committed, type FileStatus } from "./api";
import { FileIcon } from "./FileTree";
import { baseName, dirName, plural, STATUS_LABEL } from "./model";

/** The sentence of a commit refused because git is busy. */
export const LOCKED_TEXT = "Dépôt verrouillé : un agent écrit dans le dépôt git. Rien n'a été commité.";

export interface CommitPanelProps {
  /** The changed files, by path. */
  files: readonly FileStatus[];
  /** The files modified in the page and not saved. */
  dirty: ReadonlySet<string>;
  /** Why the commit is refused (the write's refusal), or null. */
  readOnlyReason: string | null;
  author: Author | null;
  /** The Run's branch, for the success toast. */
  branch: string | null;
  onOpen: (path: string) => void;
  /** Save these files (« Tout enregistrer »). */
  onSaveAll: (paths: string[]) => Promise<void>;
  commit: (paths: string[], message: string) => Promise<Committed>;
  /** A commit was made: the git state changed. */
  onCommitted: (committed: Committed) => void;
}

const NO_CHECKS: ReadonlySet<string> = new Set();

export default function CommitPanel({
  files,
  dirty,
  readOnlyReason,
  author,
  branch,
  onOpen,
  onSaveAll,
  commit,
  onCommitted,
}: CommitPanelProps) {
  const [checked, setChecked] = useState<ReadonlySet<string>>(NO_CHECKS);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const [locked, setLocked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [last, setLast] = useState<Committed | null>(null);

  // A file no longer changed (committed, saved back, by an agent) is no
  // longer checked.
  useEffect(() => {
    setChecked((before) => {
      const known = new Set(files.map((file) => file.path));
      const kept = [...before].filter((path) => known.has(path));
      return kept.length === before.size ? before : new Set(kept);
    });
  }, [files]);

  const selected = useMemo(() => files.filter((file) => checked.has(file.path)).map((file) => file.path), [files, checked]);
  const unsaved = selected.filter((path) => dirty.has(path));
  const all = files.length > 0 && selected.length === files.length;
  const some = selected.length > 0 && !all;

  const toggle = (path: string, on: boolean) =>
    setChecked((before) => {
      const next = new Set(before);
      if (on) next.add(path);
      else next.delete(path);
      return next;
    });

  const refusal =
    readOnlyReason ??
    (pending ? "Commit en cours" : selected.length === 0 ? "Cochez au moins un fichier" : message.trim() === "" ? "Saisissez un message" : null);

  const submit = async () => {
    if (refusal) return;
    setPending(true);
    setLocked(false);
    try {
      const committed = await commit(selected, message.trim());
      setLast(committed);
      setChecked(NO_CHECKS);
      setMessage("");
      toast(`Commit ${committed.short} : ${plural(committed.files.length, "fichier", "fichiers")} sur ${committed.branch || branch || "la branche du Run"}`, "success");
      onCommitted(committed);
    } catch (error) {
      if (isLocked(error)) setLocked(true);
      else toast(error instanceof Error ? error.message : String(error), "error", { title: "Commit impossible" });
    } finally {
      setPending(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void submit();
    }
  };

  const saveAll = async () => {
    setSaving(true);
    try {
      await onSaveAll(unsaved);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="ide-commit">
      <div className="ide-commit__head d-bar">
        <span title={readOnlyReason ?? undefined}>
          <Checkbox
            label={all ? "Tout décocher" : "Tout cocher"}
            checked={all}
            mixed={some}
            disabled={readOnlyReason !== null || files.length === 0}
            onChange={() => setChecked(all ? NO_CHECKS : new Set(files.map((file) => file.path)))}
          />
        </span>
        <span className="d-caps">Modifications</span>
        <span className="d-meta">{files.length}</span>
      </div>
      {files.length === 0 ? (
        <div className="ide-commit__empty">
          <EmptyState icon={CircleCheck}>Aucune modification</EmptyState>
        </div>
      ) : (
        <ul className="ide-commit__list" aria-label="Fichiers modifiés">
          {files.map((file) => {
            const folder = dirName(file.path);
            const deleted = file.status === "D";
            return (
              <li key={file.path} className="ide-commit__row d-row" data-path={file.path}>
                <span title={readOnlyReason ?? undefined}>
                  <Checkbox
                    label={`Inclure ${file.path}`}
                    checked={checked.has(file.path)}
                    disabled={readOnlyReason !== null}
                    onChange={(on) => toggle(file.path, on)}
                  />
                </span>
                <span className="ide-commit__icon">
                  <FileIcon path={file.path} />
                </span>
                <button
                  type="button"
                  className={`ide-commit__name ide-git-name--${file.status}${deleted ? " ide-commit__name--deleted" : ""}`}
                  title={deleted ? `${file.path} (supprimé)` : file.path}
                  disabled={deleted}
                  onClick={() => onOpen(file.path)}
                >
                  {baseName(file.path)}
                </button>
                {folder && <span className="ide-commit__dir d-meta">{folder}</span>}
                <span className="ide-commit__end">
                  {dirty.has(file.path) && <span className="ide-tree__dot" aria-label="Non enregistré" />}
                  <span className={`ide-git ide-git--${file.status}`} title={STATUS_LABEL[file.status] ?? file.status}>
                    {file.status}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <div className="ide-commit__form">
        {unsaved.length > 0 && (
          <Banner
            tone="awaiting"
            wrap
            title={unsaved.length === 1 ? "Un fichier coché n'est pas enregistré" : `${unsaved.length} fichiers cochés ne sont pas enregistrés`}
            text="Le commit prend la version du disque."
            actions={
              <Button size="sm" pending={saving ? "Enregistrement…" : false} disabledReason={readOnlyReason ?? undefined} onClick={() => void saveAll()}>
                Tout enregistrer
              </Button>
            }
          />
        )}
        {locked && (
          <Banner
            tone="failed"
            wrap
            title="Commit impossible"
            text={LOCKED_TEXT}
            actions={
              <Button size="sm" onClick={() => void submit()} disabledReason={refusal ?? undefined}>
                Réessayer
              </Button>
            }
          />
        )}
        <TextArea
          className="ide-commit__message"
          aria-label="Message du commit"
          placeholder="Message du commit"
          rows={3}
          value={message}
          disabled={readOnlyReason !== null}
          title={readOnlyReason ?? undefined}
          onChange={(event) => setMessage(event.target.value)}
          onKeyDown={onKeyDown}
        />
        {author && (
          <div className="ide-commit__author d-meta" title={author.email}>
            <Avatar name={author.name} size={16} kind="human" />
            {`Auteur : ${author.name}`}
          </div>
        )}
        <Button
          tone="primary"
          icon={GitCommitHorizontal}
          className="ide-commit__submit"
          pending={pending ? "Commit…" : false}
          disabledReason={refusal ?? undefined}
          title={refusal ?? "Ctrl+Entrée"}
          onClick={() => void submit()}
        >
          {selected.length === 0 ? "Commiter" : `Commiter ${plural(selected.length, "fichier", "fichiers")}`}
        </Button>
        <p className="ide-commit__note d-meta">
          Seuls les fichiers cochés entrent dans le commit. Les autres, et l'index des agents, ne sont pas touchés.
        </p>
        {last && (
          <p className="ide-commit__last d-meta" aria-label="Dernier commit">
            <GitCommitHorizontal size={12} aria-hidden="true" />
            <span className="d-mono">{last.short}</span>
            <span className="ide-commit__last-message">{last.message.split("\n")[0]}</span>
          </p>
        )}
      </div>
    </div>
  );
}
