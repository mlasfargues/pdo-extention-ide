// The pure rules of the page: the Run of its deep link, the language of a
// file, a size as a person reads it, and the editor's tabs.

/** The Run of the page's path (`#/ext/ide/topbar/end/<run>`): its first segment. */
export function runOfPath(path: string): string | null {
  const first = path.split("/").find((segment) => segment !== "");
  if (!first) return null;
  try {
    return decodeURIComponent(first);
  } catch {
    return first;
  }
}

/** The deep link of the IDE lite of `run`. */
export function ideLink(run: string): string {
  return `#/ext/ide/topbar/end/${encodeURIComponent(run)}`;
}

/** The languages the editor colours, by id. */
export type LanguageId =
  | "rust"
  | "typescript"
  | "tsx"
  | "javascript"
  | "jsx"
  | "json"
  | "markdown"
  | "python"
  | "css"
  | "html"
  | "yaml"
  | "sql"
  | "toml"
  | "shell"
  | "dockerfile"
  | "text";

export interface Language {
  id: LanguageId;
  /** What the status bar shows. */
  label: string;
}

const BY_EXTENSION: Record<string, Language> = {
  rs: { id: "rust", label: "Rust" },
  ts: { id: "typescript", label: "TypeScript" },
  mts: { id: "typescript", label: "TypeScript" },
  cts: { id: "typescript", label: "TypeScript" },
  tsx: { id: "tsx", label: "TSX" },
  js: { id: "javascript", label: "JavaScript" },
  mjs: { id: "javascript", label: "JavaScript" },
  cjs: { id: "javascript", label: "JavaScript" },
  jsx: { id: "jsx", label: "JSX" },
  json: { id: "json", label: "JSON" },
  md: { id: "markdown", label: "Markdown" },
  markdown: { id: "markdown", label: "Markdown" },
  py: { id: "python", label: "Python" },
  css: { id: "css", label: "CSS" },
  html: { id: "html", label: "HTML" },
  htm: { id: "html", label: "HTML" },
  yaml: { id: "yaml", label: "YAML" },
  yml: { id: "yaml", label: "YAML" },
  sql: { id: "sql", label: "SQL" },
  toml: { id: "toml", label: "TOML" },
  sh: { id: "shell", label: "Shell" },
  bash: { id: "shell", label: "Shell" },
  zsh: { id: "shell", label: "Shell" },
};

const PLAIN: Language = { id: "text", label: "Texte brut" };

/** The language of the file at `path`, by its name. */
export function languageOf(path: string): Language {
  const name = path.split("/").pop() ?? path;
  if (name === "Dockerfile" || name.startsWith("Dockerfile.")) return { id: "dockerfile", label: "Dockerfile" };
  if (name === "Cargo.lock") return BY_EXTENSION.toml;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return PLAIN;
  return BY_EXTENSION[name.slice(dot + 1).toLowerCase()] ?? PLAIN;
}

/** A size in bytes as a person reads it, in French: `512 o`, `12 Ko`, `3,2 Mo`. */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} o`;
  const units = ["Ko", "Mo", "Go"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const rounded = value >= 10 ? Math.round(value).toString() : (Math.round(value * 10) / 10).toString();
  return `${rounded.replace(".", ",")} ${units[unit]}`;
}

/** The last segment of a path. */
export function baseName(path: string): string {
  return path.split("/").pop() ?? path;
}

/** The editor's tabs: the open files in order, and the one on screen. */
export interface TabsState {
  open: string[];
  active: string | null;
}

export const NO_TABS: TabsState = { open: [], active: null };

/** `path` opened (at the end, once) and on screen. */
export function openTab(state: TabsState, path: string): TabsState {
  return {
    open: state.open.includes(path) ? state.open : [...state.open, path],
    active: path,
  };
}

/** `path` closed; when it was on screen, its right neighbour takes its place, else its left one. */
export function closeTab(state: TabsState, path: string): TabsState {
  const index = state.open.indexOf(path);
  if (index < 0) return state;
  const open = state.open.filter((p) => p !== path);
  if (state.active !== path) return { open, active: state.active };
  return { open, active: open[index] ?? open[index - 1] ?? null };
}

/** Whether `path` is `root` or inside it. */
export function isUnder(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}/`);
}

/** `path` once `from` is renamed `to` (itself, or inside it); unchanged otherwise. */
export function movedPath(path: string, from: string, to: string): string {
  return isUnder(path, from) ? `${to}${path.slice(from.length)}` : path;
}

/** The folder of `path`: `""` for the worktree. */
export function parentOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

/** The folder of a path (`""` at the worktree's root). */
export const dirName = parentOf;

/** `name` in the folder `parent` (`""`: the worktree). */
export function joinPath(parent: string, name: string): string {
  return parent ? `${parent}/${name}` : name;
}

/** Why `name` is not a name for a new entry, or null: empty, `.` or `..`, `.git`, a leading `/`. */
export function nameProblem(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "Nom vide";
  if (trimmed.startsWith("/")) return "Chemin relatif attendu";
  const parts = trimmed.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) return "Nom invalide";
  if (parts.includes(".git")) return ".git est réservé";
  return null;
}

/** The tabs once `from` is renamed `to`: each tab on it or inside it follows. */
export function renameTabs(state: TabsState, from: string, to: string): TabsState {
  return {
    open: state.open.map((path) => movedPath(path, from, to)),
    active: state.active === null ? null : movedPath(state.active, from, to),
  };
}

/** The tabs once `root` is deleted: each tab on it or inside it closed. */
export function closeTabsUnder(state: TabsState, root: string): TabsState {
  return state.open.filter((path) => isUnder(path, root)).reduce(closeTab, state);
}

/** The files opened lately, the last first, `path` among them, at most `max`. */
export function touch(recents: readonly string[], path: string, max = 50): string[] {
  return [path, ...recents.filter((p) => p !== path)].slice(0, max);
}

/** What Ctrl+P shows without a query: the files opened lately, then the
 *  changed ones, each once, with its git state, at most `max`. */
export function recentAndChanged(
  recents: readonly string[],
  changed: readonly { path: string; status: string | null }[],
  max: number,
): { path: string; status: string | null }[] {
  const status = new Map(changed.map((file) => [file.path, file.status]));
  const items = recents.map((path) => ({ path, status: status.get(path) ?? null }));
  for (const file of changed) if (!recents.includes(file.path)) items.push(file);
  return items.slice(0, max);
}

/** Lines of a full-text search, grouped by file in the order they come. */
export function groupByFile<T extends { path: string }>(matches: readonly T[]): { path: string; matches: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const match of matches) {
    const group = groups.get(match.path);
    if (group) group.push(match);
    else groups.set(match.path, [match]);
  }
  return [...groups].map(([path, matches]) => ({ path, matches }));
}

/** « 1 résultat », « 3 résultats ». */
export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** What a git marker means, for its tooltip. */
export const STATUS_LABEL: Record<string, string> = {
  M: "Modifié",
  A: "Ajouté",
  D: "Supprimé",
  R: "Renommé",
  C: "Copié",
  U: "Non suivi",
};
