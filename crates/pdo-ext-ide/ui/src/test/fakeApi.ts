// A worktree in memory behind the routes' interface (api.ts): files by path,
// the ignored ones flagged, listed folder by folder as the server does; the
// writes as the server makes them (a stale Empreinte is a conflict, a refused
// write a refusal).
import {
  ApiError,
  type Committed,
  type Entry,
  type FileContent,
  type GitStatus,
  type IdeApi,
  type LiveBatch,
  type LiveChange,
  type LiveFeed,
  type LiveListener,
  type Listing,
  type NameResults,
  type NewKind,
  type RunSummary,
  type TextMatch,
  type TextResults,
} from "../api";

/** The double's Empreinte: its content, hashed. */
export function fakeFingerprint(content: string): string {
  let hash = 0;
  for (let i = 0; i < content.length; i += 1) hash = (Math.imul(hash, 31) + content.charCodeAt(i)) | 0;
  return `sha256:${(hash >>> 0).toString(16).padStart(8, "0")}${content.length}`;
}

export interface FakeFile {
  content?: string;
  size?: number;
  binary?: boolean;
  tooLarge?: boolean;
}

export class FakeApi implements IdeApi {
  /** Each call, in order: `tree <path> <ignored>`, `file <path>`, `save <path> <force>`, … */
  readonly calls: string[] = [];
  refusal: string | null = null;
  /** The write refused, with this sentence (the server's decision point). */
  writeRefusal: string | null = null;
  /** The folders created empty. */
  readonly dirs = new Set<string>();
  runningNode: string | null = "implement";

  readonly files: Record<string, FakeFile>;
  readonly ignored: string[];
  /** The git state of the changed files, by path. */
  changes: Record<string, string> = {};
  /** The commits made, the last last. */
  readonly commits: Committed[] = [];
  /** The next commits refused as « locked » (git busy). */
  locked = 0;
  author = { name: "Alice Martin", email: "alice@example.org" };
  /** The live views the page opened: their listener, the toggle said, closed or not. */
  readonly feeds: { listener: LiveListener; ignored: boolean[]; closed: boolean }[] = [];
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
    return Promise.resolve({
      run,
      branch: `pdo/run-${run}`,
      writable: this.writeRefusal === null,
      read_only_reason: this.writeRefusal,
      author: this.author,
    });
  }

  summary(): Promise<RunSummary> {
    return Promise.resolve({ name: "IDE lite : arbre et onglets", status: "running", runningNode: this.runningNode });
  }

  tree(_run: string, path: string, ignored: boolean): Promise<Listing> {
    this.calls.push(`tree ${path} ${ignored}`);
    const prefix = path ? `${path}/` : "";
    const entries = new Map<string, Entry>();
    for (const file of [...Object.keys(this.files), ...[...this.dirs].map((dir) => `${dir}/`)]) {
      if (!file.startsWith(prefix)) continue;
      const rest = file.slice(prefix.length);
      const [name, ...deeper] = rest.split("/");
      if (!name) continue;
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
      fingerprint: fakeFingerprint(file.content ?? ""),
      binary,
      too_large: tooLarge,
      ignored: this.isIgnored(path),
      content: binary || tooLarge ? null : (file.content ?? ""),
    });
  }

  private refused(): Promise<never> | null {
    return this.writeRefusal ? Promise.reject(new ApiError(403, "operation_refused", this.writeRefusal)) : null;
  }

  save(_run: string, path: string, content: string, fingerprint: string, force: boolean): Promise<FileContent> {
    this.calls.push(`save ${path} ${force}`);
    const refused = this.refused();
    if (refused) return refused;
    const file = this.files[path];
    if (!force) {
      const now = file ? fakeFingerprint(file.content ?? "") : null;
      if (now !== fingerprint) {
        return Promise.reject(new ApiError(409, "conflict", "the file changed on disk since it was read", { error: "conflict", fingerprint: now }));
      }
    }
    this.files[path] = { content };
    return this.file("r", path);
  }

  create(_run: string, path: string, kind: NewKind): Promise<Entry> {
    this.calls.push(`create ${path} ${kind}`);
    const refused = this.refused();
    if (refused) return refused;
    if (this.files[path] || this.dirs.has(path)) {
      return Promise.reject(new ApiError(409, "exists", "something is already at this path in the worktree"));
    }
    if (kind === "dir") this.dirs.add(path);
    else this.files[path] = { content: "" };
    return Promise.resolve({ name: path.split("/").pop() ?? path, path, kind, ignored: false });
  }

  rename(_run: string, from: string, to: string): Promise<Entry> {
    this.calls.push(`rename ${from} ${to}`);
    const refused = this.refused();
    if (refused) return refused;
    let kind: "file" | "dir" = "file";
    for (const path of Object.keys(this.files)) {
      if (path === from || path.startsWith(`${from}/`)) {
        if (path !== from) kind = "dir";
        this.files[`${to}${path.slice(from.length)}`] = this.files[path];
        delete this.files[path];
      }
    }
    return Promise.resolve({ name: to.split("/").pop() ?? to, path: to, kind, ignored: false });
  }

  remove(_run: string, path: string): Promise<void> {
    this.calls.push(`remove ${path}`);
    const refused = this.refused();
    if (refused) return refused;
    for (const known of Object.keys(this.files)) {
      if (known === path || known.startsWith(`${path}/`)) delete this.files[known];
    }
    this.dirs.delete(path);
    return Promise.resolve();
  }

  live(_run: string, showIgnored: boolean, listener: LiveListener): LiveFeed {
    const feed = { listener, ignored: [showIgnored], closed: false };
    this.feeds.push(feed);
    return {
      showIgnored: (shown) => feed.ignored.push(shown),
      close: () => {
        feed.closed = true;
      },
    };
  }

  /** What an agent does on disk, then the batch the watcher publishes: `write`
   *  a file (created when new), `remove` one. */
  agent(writes: Record<string, string | null>, at = Date.UTC(2026, 10, 30, 11, 47)): LiveBatch {
    const changes: LiveChange[] = [];
    for (const [path, content] of Object.entries(writes)) {
      const existed = path in this.files;
      if (content === null) {
        delete this.files[path];
        changes.push({ path, change: "removed", kind: null, ignored: this.isIgnored(path) });
      } else {
        this.files[path] = { content };
        changes.push({ path, change: existed ? "modified" : "created", kind: "file", ignored: this.isIgnored(path) });
      }
    }
    const batch: LiveBatch = { run: "r", changes, truncated: false, at };
    for (const feed of this.feeds) if (!feed.closed) feed.listener.batch(batch);
    return batch;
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
      : Object.keys(this.changes).sort();
    return Promise.resolve({
      query,
      files: matching.slice(0, this.nameLimit).map((path) => ({ path, status: this.changes[path] ?? null })),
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

  status(): Promise<GitStatus> {
    this.calls.push("status");
    const files = Object.entries(this.changes)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, status]) => ({ path, status }));
    return Promise.resolve({ files });
  }

  /** The checked paths committed: they leave the git state. */
  commit(run: string, paths: string[], message: string): Promise<Committed> {
    this.calls.push(`commit ${paths.join(",")}`);
    const refused = this.refused();
    if (refused) return refused;
    if (this.locked > 0) {
      this.locked -= 1;
      return Promise.reject(new ApiError(409, "locked", "the index of the worktree is locked (index.lock)"));
    }
    for (const path of paths) delete this.changes[path];
    const sha = `${(this.commits.length + 1).toString(16).padStart(7, "a")}${"0".repeat(33)}`;
    const committed = { sha, short: sha.slice(0, 7), branch: `pdo/run-${run}`, files: paths, message, author: this.author };
    this.commits.push(committed);
    return Promise.resolve(committed);
  }
}
