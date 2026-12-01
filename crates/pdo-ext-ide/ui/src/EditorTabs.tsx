// The editor's tabs (an extension component: the kit's `Tabs` cannot be
// closed): icon, name, ✕ on hover and on the active tab, a `--primary` rule
// on top of the active one; a middle click closes. A tab modified and not
// saved shows a dot in place of its ✕, the ✕ back on hover. A file an agent
// just wrote shows a pulsing robot (IIP-5); one it deleted, its name struck.
import type { MouseEvent } from "react";
import { Bot, FileCode, Lock, X } from "lucide-react";
import { baseName } from "./model";

export interface EditorTab {
  path: string;
  /** A Fichier ignoré: read-only, with a lock. */
  ignored?: boolean;
  /** Modified, not saved. */
  dirty?: boolean;
  /** An agent wrote it lately. */
  live?: boolean;
  /** An agent deleted it. */
  gone?: boolean;
}

export default function EditorTabs({
  tabs,
  active,
  onSelect,
  onClose,
}: {
  tabs: EditorTab[];
  active: string | null;
  onSelect: (path: string) => void;
  onClose: (path: string) => void;
}) {
  if (tabs.length === 0) return null;
  const close = (event: MouseEvent, path: string) => {
    event.stopPropagation();
    onClose(path);
  };
  return (
    <div className="ide-tabs" role="tablist" aria-label="Fichiers ouverts">
      {tabs.map((tab) => {
        const selected = tab.path === active;
        const name = baseName(tab.path);
        return (
          <div
            key={tab.path}
            role="tab"
            tabIndex={selected ? 0 : -1}
            aria-selected={selected}
            title={tab.path}
            data-path={tab.path}
            data-dirty={tab.dirty ? "true" : undefined}
            data-gone={tab.gone ? "true" : undefined}
            className={`ide-tab${selected ? " ide-tab--active" : ""}${tab.dirty ? " ide-tab--dirty" : ""}${tab.gone ? " ide-tab--gone" : ""}`}
            onClick={() => onSelect(tab.path)}
            onAuxClick={(event) => {
              if (event.button === 1) close(event, tab.path);
            }}
            onMouseDown={(event) => {
              // No autoscroll on a middle click.
              if (event.button === 1) event.preventDefault();
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onSelect(tab.path);
              }
            }}
          >
            <FileCode size={13} aria-hidden="true" className="ide-tab__icon" />
            <span className="ide-tab__name">{name}</span>
            {tab.live && <Bot size={12} aria-label="Écrit par un agent" className="ide-live-bot" />}
            {tab.ignored && <Lock size={11} aria-label="Ignoré, lecture seule" className="ide-tab__lock" />}
            <button
              type="button"
              className="ide-tab__close"
              aria-label={`Fermer ${name}`}
              title={tab.dirty ? `${name} : non enregistré. Fermer (Ctrl+W)` : `Fermer ${name} (Ctrl+W)`}
              tabIndex={-1}
              onClick={(event) => close(event, tab.path)}
            >
              {tab.dirty && <span className="ide-tab__dot" aria-label="Non enregistré" />}
              <X size={12} aria-hidden="true" className="ide-tab__x" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
