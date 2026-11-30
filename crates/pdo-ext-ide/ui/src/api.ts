// The routes of the extension (`/ext/ide/v1/…`, crates/pdo-ext-ide/src/http.rs)
// and the core's detail of a Run (`GET /runs/{id}`), for the page's header.

/** An entry of a folder of the worktree. */
export interface Entry {
  name: string;
  /** Relative to the worktree, `/` separators. */
  path: string;
  kind: "dir" | "file";
  /** A Fichier ignoré: listed only on demand, read-only. */
  ignored: boolean;
}

/** A folder and its entries: folders first, then files. */
export interface Listing {
  path: string;
  ignored: boolean;
  entries: Entry[];
}

/** A file, as the IDE lite reads it. */
export interface FileContent {
  path: string;
  size: number;
  /** The Empreinte: `sha256:<hex>`. */
  fingerprint: string;
  binary: boolean;
  too_large: boolean;
  ignored: boolean;
  /** `null` when binary or too large. */
  content: string | null;
}

/** The Run, as the extension names it, and whether the caller may write in
 *  its worktree (the server's decision point, `ide/worktree` × `write`). */
export interface RunInfo {
  run: string;
  branch: string;
  writable: boolean;
  /** Why not: the refusal's sentence, for the read-only banner. */
  read_only_reason: string | null;
}

/** What `create` makes. */
export type NewKind = "file" | "dir";

/** What the header shows of the Run, from the core: its name, the Node at work. */
export interface RunSummary {
  name: string;
  status: string;
  /** The name (else the id) of the first Node running, if any. */
  runningNode: string | null;
}

/** A refusal or an error of a route: `sentence` is what a person reads. */
export class ApiError extends Error {
  readonly status: number;
  readonly slug: string;
  /** The body of the answer (a conflict's `fingerprint`). */
  readonly body: Record<string, unknown> | null;
  constructor(status: number, slug: string, message: string, body: Record<string, unknown> | null = null) {
    super(message);
    this.status = status;
    this.slug = slug;
    this.body = body;
  }
}

/** A save refused because the file changed on disk since it was read. */
export function isConflict(error: unknown): error is ApiError {
  return error instanceof ApiError && error.slug === "conflict";
}

export interface IdeApi {
  run(run: string): Promise<RunInfo>;
  tree(run: string, path: string, ignored: boolean): Promise<Listing>;
  file(run: string, path: string): Promise<FileContent>;
  summary(run: string): Promise<RunSummary>;
  /** Save `content` at `path`, read with `fingerprint`; `force`: « écraser ». */
  save(run: string, path: string, content: string, fingerprint: string, force: boolean): Promise<FileContent>;
  create(run: string, path: string, kind: NewKind): Promise<Entry>;
  rename(run: string, from: string, to: string): Promise<Entry>;
  remove(run: string, path: string): Promise<void>;
}

const base = (run: string) => `/ext/ide/v1/runs/${encodeURIComponent(run)}`;

async function json<T>(path: string, method = "GET", payload?: unknown): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (payload !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(path, {
    method,
    headers,
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok) {
    const sentence = typeof body?.sentence === "string" ? body.sentence : null;
    const message = typeof body?.message === "string" ? body.message : `HTTP ${response.status}`;
    throw new ApiError(response.status, String(body?.error ?? "error"), sentence ?? message, body);
  }
  return body as T;
}

interface CoreRun {
  name?: string | null;
  pipeline_name: string;
  status: string;
  nodes?: Record<string, { status: string }>;
  node_defs?: { id: string; name?: string }[];
}

/** The routes, over HTTP. */
export const httpApi: IdeApi = {
  run: (run) => json<RunInfo>(base(run)),
  tree: (run, path, ignored) =>
    json<Listing>(`${base(run)}/tree?path=${encodeURIComponent(path)}${ignored ? "&ignored=true" : ""}`),
  file: (run, path) => json<FileContent>(`${base(run)}/file?path=${encodeURIComponent(path)}`),
  save: (run, path, content, fingerprint, force) =>
    json<FileContent>(`${base(run)}/file`, "PUT", { path, content, fingerprint, force }),
  create: (run, path, kind) => json<Entry>(`${base(run)}/entries`, "POST", { path, kind }),
  rename: (run, from, to) => json<Entry>(`${base(run)}/entries/rename`, "POST", { from, to }),
  remove: async (run, path) => {
    await json<unknown>(`${base(run)}/entries?path=${encodeURIComponent(path)}`, "DELETE");
  },
  summary: async (run) => {
    const state = await json<CoreRun>(`/runs/${encodeURIComponent(run)}`);
    const running = Object.entries(state.nodes ?? {}).find(([, node]) => node.status === "running")?.[0] ?? null;
    const name = (id: string) => state.node_defs?.find((def) => def.id === id)?.name ?? id;
    return {
      name: state.name ?? state.pipeline_name,
      status: state.status,
      runningNode: running ? name(running) : null,
    };
  },
};
