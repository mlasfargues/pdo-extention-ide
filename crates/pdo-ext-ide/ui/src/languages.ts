// The CodeMirror support of each language the editor colours, loaded on
// demand (one chunk each, served next to ide.js): a file opens at once, its
// colours follow.
import type { StreamParser } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import type { LanguageId } from "./model";

const LOADERS: Record<LanguageId, () => Promise<Extension>> = {
  rust: async () => (await import("@codemirror/lang-rust")).rust(),
  typescript: async () => (await import("@codemirror/lang-javascript")).javascript({ typescript: true }),
  tsx: async () => (await import("@codemirror/lang-javascript")).javascript({ typescript: true, jsx: true }),
  javascript: async () => (await import("@codemirror/lang-javascript")).javascript(),
  jsx: async () => (await import("@codemirror/lang-javascript")).javascript({ jsx: true }),
  json: async () => (await import("@codemirror/lang-json")).json(),
  markdown: async () => (await import("@codemirror/lang-markdown")).markdown(),
  python: async () => (await import("@codemirror/lang-python")).python(),
  css: async () => (await import("@codemirror/lang-css")).css(),
  html: async () => (await import("@codemirror/lang-html")).html(),
  yaml: async () => (await import("@codemirror/lang-yaml")).yaml(),
  sql: async () => (await import("@codemirror/lang-sql")).sql(),
  toml: async () => legacy((await import("@codemirror/legacy-modes/mode/toml")).toml),
  shell: async () => legacy((await import("@codemirror/legacy-modes/mode/shell")).shell),
  dockerfile: async () => legacy((await import("@codemirror/legacy-modes/mode/dockerfile")).dockerFile),
  text: async () => [],
};

async function legacy(mode: StreamParser<unknown>): Promise<Extension> {
  const { StreamLanguage } = await import("@codemirror/language");
  return StreamLanguage.define(mode);
}

/** The support of `language`; none when it fails to load (the text stays plain). */
export async function loadLanguage(language: LanguageId): Promise<Extension> {
  try {
    return await LOADERS[language]();
  } catch {
    return [];
  }
}
