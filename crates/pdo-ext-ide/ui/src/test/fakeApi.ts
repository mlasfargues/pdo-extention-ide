// A worktree in memory behind the routes' interface (api.ts): files by path,
// the ignored ones flagged, listed folder by folder as the server does.
import { ApiError, type Entry, type FileContent, type IdeApi, type Listing, type NameResults, type RunSummary, type TextMatch, type TextResults } from "../api";

export interface FakeFile {
  content?: string;
  size?: number;
  binary?: boolean;
  tooLarge?: boolean;
}

export class FakeApi implements IdeApi {
  /** Each call, in order: `tree <path> <ignored>`, `file <path>`. */
  readonly calls: string[] = [];
  refusal: string | null = null;
  runningNode: string | null = "implement";

  readonly files: Record<string, FakeFile>;
  readonly ignored: string[];
  /** The git state of the changed files, by path. */
  status: Record<string, string> = {};
  /** The caps of the searches (the server's: 12 and 200). */
  nameLimit = 12;
  textLimit = 200;

  constructor(files: Record<string, FakeFile>, ignored: string[] = []) {
    this.files = files;
    this.ignored = ignored;
  }

  private isIgnored(path: string) {
    return this.ignored.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
  }

  run(run: string) {
    if (this.refusal) return Promise.reject(new ApiError(403, "operation_refused", this.refusal));
    return Promise.resolve({ run, branch: `pdo/run-${run}` });
  }

  summary(): Promise<RunSummary> {
    return Promise.resolve({ name: "IDE lite : arbre et onglets", status: "running", runningNode: this.runningNode });
  }

  tree(_run: string, path: string, ignored: boolean): Promise<Listing> {
    this.calls.push(`tree ${path} ${ignored}`);
    const prefix = path ? `${path}/` : "";
    const entries = new Map<string, Entry>();
    for (const file of Object.keys(this.files)) {
      if (!file.startsWith(prefix)) continue;
      const rest = file.slice(prefix.length);
      const [name, ...deeper] = rest.split("/");
      const entryPath = `${prefix}${name}`;
      entries.set(name, { name, path: entryPath, kind: deeper.length > 0 ? "dir" : "file", ignored: this.isIgnored(entryPath) });
    }
    const listed = [...entries.values()]
      .filter((entry) => ignored || !entry.ignored)
      .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "dir" ? -1 : 1));
    return Promise.resolve({ path, ignored: this.isIgnored(path), entries: listed });
  }

  file(_run: string, path: string): Promise<FileContent> {
    this.calls.push(`file ${path}`);
    const file = this.files[path];
    if (!file) return Promise.reject(new ApiError(404, "not_found", "nothing at this path in the worktree"));
    const binary = file.binary ?? false;
    const tooLarge = file.tooLarge ?? false;
    return Promise.resolve({
      path,
      size: file.size ?? (file.content ?? "").length,
      fingerprint: `sha256:${path}`,
      binary,
      too_large: tooLarge,
      ignored: this.isIgnored(path),
      content: binary || tooLarge ? null : (file.content ?? ""),
    });
  }

  /** By name: every letter of the query in order, the name first; the changed files without one. */
  find(_run: string, query: string): Promise<NameResults> {
    this.calls.push(`find ${query}`);
    const visible = Object.keys(this.files).filter((path) => !this.isIgnored(path));
    const wanted = query.trim().toLowerCase();
    const inOrder = (text: string) => {
      let at = 0;
      for (const letter of wanted.replace(/\s+/g, "")) {
        at = text.indexOf(letter, at) + 1;
        if (at === 0) return false;
      }
      return true;
    };
    const matching = wanted
      ? visible
          .filter((path) => inOrder(path.toLowerCase()))
          .sort((a, b) => Number(inOrder((b.split("/").pop() ?? b).toLowerCase())) - Number(inOrder((a.split("/").pop() ?? a).toLowerCase())))
      : Object.keys(this.status).sort();
    return Promise.resolve({
      query,
      files: matching.slice(0, this.nameLimit).map((path) => ({ path, status: this.status[path] ?? null })),
      truncated: matching.length > this.nameLimit,
      limit: this.nameLimit,
    });
  }

  /** The lines holding `query`, literally (case aside unless asked), file by file. */
  search(_run: string, query: string, options: { caseSensitive: boolean; regex: boolean }): Promise<TextResults> {
    this.calls.push(`search ${query}${options.caseSensitive ? " case" : ""}${options.regex ? " regex" : ""}`);
    if (options.regex) {
      try {
        new RegExp(query);
      } catch {
        return Promise.reject(new ApiError(400, "invalid", "invalid regular expression"));
      }
    }
    const pattern = new RegExp(options.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), options.caseSensitive ? "g" : "gi");
    const matches: TextMatch[] = [];
    let truncated = false;
    for (const path of Object.keys(this.files).sort()) {
      const file = this.files[path];
      if (this.isIgnored(path) || file.binary || file.tooLarge) continue;
      (file.content ?? "").split("\n").forEach((line, index) => {
        const hits = [...line.matchAll(pattern)].filter((hit) => hit[0] !== "");
        if (hits.length === 0) return;
        if (matches.length === this.textLimit) {
          truncated = true;
          return;
        }
        const fragments: TextMatch["fragments"] = [];
        let at = 0;
        for (const hit of hits) {
          if (hit.index > at) fragments.push({ text: line.slice(at, hit.index), hit: false });
          fragments.push({ text: hit[0], hit: true });
          at = hit.index + hit[0].length;
        }
        if (at < line.length) fragments.push({ text: line.slice(at), hit: false });
        matches.push({ path, line: index + 1, column: hits[0].index + 1, length: hits[0][0].length, fragments });
      });
    }
    return Promise.resolve({ query, case_sensitive: options.caseSensitive, regex: options.regex, matches, truncated, limit: this.textLimit });
  }
}
