// What the core hands the bundle (docs/reference/extension-ui.md of the core,
// « Pages » and « Commands »): the page's `shell` comes from the shared
// module's declarations (since extension API 0.39); the rest is restated here.
import type { PageShell } from "@pdo/extension-ui";

export type { CloseGuard, PageShell } from "@pdo/extension-ui";

export interface ExtensionRef {
  id: string;
  name: string;
}

export interface RunContext {
  id: string;
  name: string | null;
  pipeline: string;
  status: string;
  attributes: Record<string, string>;
}

export interface LocationContext {
  location: string;
  run: RunContext | null;
  project: { id: string; name: string; attributes: Record<string, string> } | null;
}

export interface PageContext extends LocationContext {
  path: string;
}

export interface PageProps {
  extension: ExtensionRef;
  context: PageContext;
  navigate(path: string): void;
  shell: PageShell;
}

export interface CommandContext extends LocationContext {
  extension: ExtensionRef;
  contribution: string;
}

export interface CommandHost {
  notify(message: string, kind?: "info" | "error"): void;
  open(link: string): void;
}
