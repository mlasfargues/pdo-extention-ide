// A file's text in CodeMirror 6: line numbers, the active line, the
// selection, undo history, the colours of its language, the theme of the
// tokens. Editable unless `readOnly` (the write refused, a Fichier ignoré);
// each change is handed to `onChange`. It says where the cursor is (the status
// bar's Ln, Col).
//
// The editor owns its document: `text` is only read when the view is built,
// that is when `path` or `docKey` changes (a reload from disk bumps it), so
// a keystroke never rebuilds the view.
import { useEffect, useRef } from "react";
import { Compartment, EditorState } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { ideTheme } from "./cmTheme";
import { loadLanguage } from "./languages";
import type { LanguageId } from "./model";

export interface Cursor {
  line: number;
  column: number;
}

export default function CodeView({
  path,
  text,
  language,
  readOnly = true,
  docKey = 0,
  onChange,
  onCursor,
}: {
  path: string;
  text: string;
  language: LanguageId;
  readOnly?: boolean;
  /** Bumped to replace the document by `text` (a reload from disk). */
  docKey?: number;
  onChange?: (text: string) => void;
  onCursor?: (cursor: Cursor) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const editable = useRef(new Compartment());
  const onCursorRef = useRef(onCursor);
  onCursorRef.current = onCursor;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const textRef = useRef(text);
  textRef.current = text;
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;

  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const languageSlot = new Compartment();
    const report = (state: EditorState) => {
      const head = state.selection.main.head;
      const line = state.doc.lineAt(head);
      onCursorRef.current?.({ line: line.number, column: head - line.from + 1 });
    };
    const built = new EditorView({
      parent,
      state: EditorState.create({
        doc: textRef.current,
        extensions: [
          lineNumbers(),
          highlightActiveLine(),
          highlightActiveLineGutter(),
          drawSelection(),
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
          editable.current.of(EditorState.readOnly.of(readOnlyRef.current)),
          EditorView.contentAttributes.of({ "aria-label": `Contenu de ${path}` }),
          languageSlot.of([]),
          ideTheme,
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current?.(update.state.doc.toString());
            if (update.selectionSet || update.docChanged) report(update.state);
          }),
        ],
      }),
    });
    view.current = built;
    report(built.state);
    let alive = true;
    void loadLanguage(language).then((support) => {
      if (alive) built.dispatch({ effects: languageSlot.reconfigure(support) });
    });
    return () => {
      alive = false;
      view.current = null;
      built.destroy();
    };
  }, [path, docKey, language]);

  useEffect(() => {
    view.current?.dispatch({ effects: editable.current.reconfigure(EditorState.readOnly.of(readOnly)) });
  }, [readOnly]);

  return <div ref={host} className="ide-code" data-testid="code-view" data-path={path} data-readonly={readOnly ? "true" : "false"} />;
}
