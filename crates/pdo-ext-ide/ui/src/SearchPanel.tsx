// The Recherche panel of the IDE lite's sidebar (IIP-7, Ctrl+Shift+F): a
// full-text search the server runs on the Worktree du Run, from 2
// characters, case aside or respected, literal or a regular expression. A
// summary line, then the lines grouped by file (a header with its count),
// each with its number and its occurrences highlighted; a click opens the
// file at that line. Past the server's cap, a Banner says only the first ones
// are shown.
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Banner, EmptyState, IconButton, TextInput } from "@pdo/extension-ui";
import { CaseSensitive, LoaderCircle, Regex, Search, SearchX } from "lucide-react";
import type { TextMatch, TextResults } from "./api";
import { FileIcon } from "./FileTree";
import { baseName, dirName, groupByFile, plural } from "./model";

/** The shortest query the panel sends, in characters. */
export const MIN_QUERY = 2;

/** How long the panel waits after a key before it asks the server, in ms. */
const DEBOUNCE_MS = 250;

export interface SearchOptions {
  caseSensitive: boolean;
  regex: boolean;
}

export interface SearchPanelProps {
  search: (query: string, options: SearchOptions) => Promise<TextResults>;
  /** A line was clicked: open its file there. */
  onOpen: (match: TextMatch) => void;
}

/** What the page may ask of the panel: the focus in its field (Ctrl+Shift+F). */
export interface SearchPanelHandle {
  focus(): void;
}

type Searched = { state: "idle" } | { state: "loading" } | { state: "ok"; results: TextResults } | { state: "error"; message: string };

const SearchPanel = forwardRef<SearchPanelHandle, SearchPanelProps>(function SearchPanel({ search, onOpen }, ref) {
  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [regex, setRegex] = useState(false);
  const [searched, setSearched] = useState<Searched>({ state: "idle" });
  const input = useRef<HTMLInputElement>(null);

  useImperativeHandle(ref, () => ({
    focus: () => {
      input.current?.focus();
      input.current?.select();
    },
  }));

  useEffect(() => {
    if ([...query].length < MIN_QUERY) {
      setSearched({ state: "idle" });
      return;
    }
    let alive = true;
    setSearched((before) => (before.state === "ok" ? before : { state: "loading" }));
    const timer = window.setTimeout(() => {
      search(query, { caseSensitive, regex }).then(
        (results) => alive && setSearched({ state: "ok", results }),
        (error: unknown) => alive && setSearched({ state: "error", message: error instanceof Error ? error.message : String(error) }),
      );
    }, DEBOUNCE_MS);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [search, query, caseSensitive, regex]);

  return (
    <div className="ide-search">
      <div className="ide-search__field">
        <TextInput
          ref={input}
          small
          type="search"
          aria-label="Rechercher dans les fichiers"
          placeholder="Rechercher dans les fichiers"
          spellCheck={false}
          autoComplete="off"
          value={query}
          invalid={searched.state === "error"}
          onChange={(event) => setQuery(event.target.value)}
        />
        <IconButton icon={CaseSensitive} size="sm" label="Respecter la casse" pressed={caseSensitive} onClick={() => setCaseSensitive((on) => !on)} />
        <IconButton icon={Regex} size="sm" label="Expression régulière" pressed={regex} onClick={() => setRegex((on) => !on)} />
      </div>
      <Results searched={searched} regex={regex} onOpen={onOpen} />
    </div>
  );
});

export default SearchPanel;

function Results({ searched, regex, onOpen }: { searched: Searched; regex: boolean; onOpen: (match: TextMatch) => void }) {
  if (searched.state === "idle") {
    return (
      <div className="ide-search__state">
        <EmptyState icon={Search}>Tapez au moins 2 caractères</EmptyState>
      </div>
    );
  }
  if (searched.state === "loading") {
    return (
      <div className="ide-search__state">
        <EmptyState icon={LoaderCircle} spin>
          Recherche…
        </EmptyState>
      </div>
    );
  }
  if (searched.state === "error") {
    return (
      <div className="ide-search__state">
        <Banner tone="failed" title={regex ? "Expression régulière invalide" : "Recherche impossible"} text={searched.message} wrap />
      </div>
    );
  }
  const { results } = searched;
  if (results.matches.length === 0) {
    return (
      <div className="ide-search__state">
        <EmptyState icon={SearchX}>Aucun résultat</EmptyState>
      </div>
    );
  }
  const groups = groupByFile(results.matches);
  return (
    <div className="ide-search__results">
      <div className="ide-search__summary d-meta" role="status">
        {`${plural(results.matches.length, "résultat", "résultats")} dans ${plural(groups.length, "fichier", "fichiers")} · fichiers ignorés exclus`}
      </div>
      {results.truncated && (
        <div className="ide-search__banner">
          <Banner tone="skipped" title={`Seuls les ${results.limit} premiers résultats sont montrés : précisez la recherche`} wrap />
        </div>
      )}
      <ul className="ide-search__groups" aria-label="Résultats de la recherche">
        {groups.map((group) => (
          <li key={group.path} className="ide-search__group">
            <div className="ide-search__file d-row" title={group.path}>
              <span className="ide-search__icon">
                <FileIcon path={group.path} />
              </span>
              <span className="ide-search__name">{baseName(group.path)}</span>
              <span className="ide-search__dir d-mono">{dirName(group.path)}</span>
              <span className="ide-search__count" aria-label={plural(group.matches.length, "résultat", "résultats")}>
                {group.matches.length}
              </span>
            </div>
            <ul aria-label={group.path}>
              {group.matches.map((match) => (
                <li key={match.line}>
                  <button
                    type="button"
                    className="ide-search__line d-row d-mono"
                    title={`${match.path}:${match.line}`}
                    aria-label={`${match.path}, ligne ${match.line}`}
                    onClick={() => onOpen(match)}
                  >
                    <span className="ide-search__number">{match.line}</span>
                    <span className="ide-search__text">
                      {match.fragments.map((fragment, index) =>
                        fragment.hit ? (
                          <mark key={index} className="ide-search__hit">
                            {fragment.text}
                          </mark>
                        ) : (
                          <span key={index}>{fragment.text}</span>
                        ),
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  );
}
