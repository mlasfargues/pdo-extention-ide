// A worktree in memory behind the routes' interface (api.ts): files by path,
// the ignored ones flagged, listed folder by folder as the server does.
import { ApiError, type Entry, type FileContent, type IdeApi, type Listing, type RunSummary } from "../api";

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
}
