// A worktree in memory behind the routes' interface (api.ts): files by path,
// the ignored ones flagged, listed folder by folder as the server does; the
// writes as the server makes them (a stale Empreinte is a conflict, a refused
// write a refusal).
import { ApiError, type Entry, type FileContent, type IdeApi, type Listing, type NewKind, type RunSummary } from "../api";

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

  constructor(files: Record<string, FakeFile>, ignored: string[] = []) {
    this.files = files;
    this.ignored = ignored;
  }

  private isIgnored(path: string) {
    return this.ignored.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
  }

  run(run: string) {
    if (this.refusal) return Promise.reject(new ApiError(403, "operation_refused", this.refusal));
    return Promise.resolve({ run, branch: `pdo/run-${run}`, writable: this.writeRefusal === null, read_only_reason: this.writeRefusal });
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
}
