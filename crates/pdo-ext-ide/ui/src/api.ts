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

/** The Run, as the extension names it. */
export interface RunInfo {
  run: string;
  branch: string;
}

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
  constructor(status: number, slug: string, message: string) {
    super(message);
    this.status = status;
    this.slug = slug;
  }
}

export interface IdeApi {
  run(run: string): Promise<RunInfo>;
  tree(run: string, path: string, ignored: boolean): Promise<Listing>;
  file(run: string, path: string): Promise<FileContent>;
  summary(run: string): Promise<RunSummary>;
}

const base = (run: string) => `/ext/ide/v1/runs/${encodeURIComponent(run)}`;

async function json<T>(path: string): Promise<T> {
  const response = await fetch(path, { headers: { accept: "application/json" } });
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok) {
    const sentence = typeof body?.sentence === "string" ? body.sentence : null;
    const message = typeof body?.message === "string" ? body.message : `HTTP ${response.status}`;
    throw new ApiError(response.status, String(body?.error ?? "error"), sentence ?? message);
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
