// The Ctrl+P palette of the IDE lite (IIP-7): the page's own, not a Source of
// the core's Ctrl+K (validated mockup). A 600 px panel centred under the
// header, over the scrim: a field, at most 12 files (approximate on the path,
// the file's name worth more, the server ranks), each with its icon, its name,
// its folder in mono and its git state. Without a query: « Récents et
// modifiés ». ↑↓ move, Enter opens, Escape closes the palette (never the page:
// `preventDefault`, the shell then leaves it). The kit has no palette: built
// from the tokens.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { EmptyState, Kbd } from "@pdo/extension-ui";
import { LoaderCircle, Search, SearchX } from "lucide-react";
import type { FoundFile, NameResults } from "./api";
import { FileIcon } from "./FileTree";
import { baseName, dirName, recentAndChanged } from "./model";

/** How many files the palette lists. */
export const PALETTE_ROWS = 12;

/** How long the palette waits after a key before it asks the server, in ms. */
const DEBOUNCE_MS = 120;

export interface QuickOpenProps {
  /** The files whose path matches `query`; the changed ones when empty. */
  find: (query: string) => Promise<NameResults>;
  /** The files opened lately, the last first. */
  recents: readonly string[];
  onOpen: (path: string) => void;
  onClose: () => void;
}

type Found = { state: "loading" } | { state: "ok"; results: NameResults } | { state: "error"; message: string };

const STATUS_LABEL: Record<string, string> = {
  M: "Modifié",
  A: "Ajouté",
  D: "Supprimé",
  R: "Renommé",
  C: "Copié",
  U: "Non suivi",
};

export default function QuickOpen({ find, recents, onOpen, onClose }: QuickOpenProps) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Found>({ state: "loading" });
  const [selected, setSelected] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  // The focus comes to the field, and goes back where it was on close.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => {
      if (before && document.contains(before)) before.focus();
    };
  }, []);

  useEffect(() => {
    let alive = true;
    const asked = query.trim();
    const timer = window.setTimeout(
      () => {
        find(asked).then(
          (results) => alive && setFound({ state: "ok", results }),
          (error: unknown) => alive && setFound({ state: "error", message: error instanceof Error ? error.message : String(error) }),
        );
      },
      asked === "" ? 0 : DEBOUNCE_MS,
    );
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [find, query]);

  const empty = query.trim() === "";
  const items: FoundFile[] = useMemo(() => {
    if (found.state !== "ok") return empty ? recents.slice(0, PALETTE_ROWS).map((path) => ({ path, status: null })) : [];
    if (empty) return recentAndChanged(recents, found.results.files, PALETTE_ROWS);
    return found.results.files.slice(0, PALETTE_ROWS);
  }, [found, empty, recents]);

  useEffect(() => setSelected(0), [items]);

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);

  const choose = (item: FoundFile | undefined) => {
    if (!item) return;
    onClose();
    onOpen(item.path);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      // The page's shell closes the page on Escape, unless it was handled.
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      if (items.length > 0) setSelected((index) => (index + 1) % items.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (items.length > 0) setSelected((index) => (index - 1 + items.length) % items.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(items[selected]);
    }
  };

  const truncated = !empty && found.state === "ok" && found.results.truncated;
  const listId = "ide-palette-list";

  return (
    <div className="ide-palette__scrim" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="ide-palette" role="dialog" aria-modal="true" aria-label="Ouvrir un fichier">
        <div className="ide-palette__field">
          <Search size={14} aria-hidden="true" className="ide-palette__glass" />
          <input
            ref={input}
            className="ide-palette__input"
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={items[selected] ? `${listId}-${selected}` : undefined}
            aria-label="Nom de fichier"
            placeholder="Nom de fichier (fuzzy) : lib, guard, adr 0002…"
            spellCheck={false}
            autoComplete="off"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
          />
        </div>
        {empty && items.length > 0 && <div className="ide-palette__section d-caps">Récents et modifiés</div>}
        {items.length > 0 ? (
          <ul ref={list} id={listId} className="ide-palette__list" role="listbox" aria-label="Fichiers">
            {items.map((item, index) => {
              const dir = dirName(item.path);
              return (
                <li
                  key={item.path}
                  id={`${listId}-${index}`}
                  role="option"
                  aria-selected={index === selected}
                  className={`ide-palette__row d-row${index === selected ? " ide-palette__row--selected" : ""}`}
                  title={item.path}
                  onMouseMove={() => index !== selected && setSelected(index)}
                  onClick={() => choose(item)}
                >
                  <span className="ide-palette__icon">
                    <FileIcon path={item.path} />
                  </span>
                  <span className="ide-palette__name">{baseName(item.path)}</span>
                  {dir && <span className="ide-palette__dir d-mono">{dir}</span>}
                  {item.status && (
                    <span className={`ide-git ide-git--${item.status}`} title={STATUS_LABEL[item.status] ?? item.status}>
                      {item.status}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="ide-palette__empty">
            {found.state === "loading" ? (
              <EmptyState icon={LoaderCircle} spin layout="row">
                Recherche…
              </EmptyState>
            ) : found.state === "error" ? (
              <EmptyState icon={SearchX} layout="row">
                {found.message}
              </EmptyState>
            ) : empty ? (
              <EmptyState icon={Search} layout="row">
                Aucun fichier récent ni modifié : tapez une partie d'un nom
              </EmptyState>
            ) : (
              <EmptyState icon={SearchX} layout="row">
                <span>
                  Aucun fichier de ce nom. Pour chercher dans le contenu : <Kbd>Ctrl+Shift+F</Kbd>
                </span>
              </EmptyState>
            )}
          </div>
        )}
        <footer className="ide-palette__foot d-meta">
          <span>
            <Kbd>↑↓</Kbd> naviguer
          </span>
          <span>
            <Kbd>Entrée</Kbd> ouvrir
          </span>
          <span>
            <Kbd>Échap</Kbd> fermer
          </span>
          {truncated && <span className="ide-palette__more">{`${PALETTE_ROWS} premiers résultats : précisez le nom`}</span>}
        </footer>
      </div>
    </div>
  );
}
