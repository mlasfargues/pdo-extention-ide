// The editor's tabs (an extension component: the kit's `Tabs` cannot be
// closed): icon, name, ✕ on hover and on the active tab, a `--primary` rule
// on top of the active one; a middle click closes.
import type { MouseEvent } from "react";
import { FileCode, Lock, X } from "lucide-react";
import { baseName } from "./model";

export interface EditorTab {
  path: string;
  /** A Fichier ignoré: read-only, with a lock. */
  ignored?: boolean;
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
            className={`ide-tab${selected ? " ide-tab--active" : ""}`}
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
            {tab.ignored && <Lock size={11} aria-label="Ignoré, lecture seule" className="ide-tab__lock" />}
            <button
              type="button"
              className="ide-tab__close"
              aria-label={`Fermer ${name}`}
              title={`Fermer ${name} (Ctrl+W)`}
              tabIndex={-1}
              onClick={(event) => close(event, tab.path)}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
