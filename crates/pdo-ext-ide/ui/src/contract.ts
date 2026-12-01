// What the core hands the bundle (docs/reference/extension-ui.md of the core,
// « Pages » and « Commands »): the types are not in the shared module's
// declarations, they are restated here.
import type { ReactNode } from "react";
import type { Icon } from "@pdo/extension-ui";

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

export interface PageShell {
  setBreadcrumb(items: string[]): void;
  setActions(node: ReactNode): void;
  setTitle(title: string | null, icon?: string | Icon): void;
  close(): void;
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
