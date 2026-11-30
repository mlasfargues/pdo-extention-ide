// A file's text in CodeMirror 6, read-only at this stage (IIP-3): line
// numbers, the active line, the selection, the colours of its language, the
// theme of the tokens. It says where the cursor is (the status bar's Ln, Col).
import { useEffect, useRef } from "react";
import { Compartment, EditorState } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  lineNumbers,
} from "@codemirror/view";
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
  onCursor,
}: {
  path: string;
  text: string;
  language: LanguageId;
  onCursor?: (cursor: Cursor) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const onCursorRef = useRef(onCursor);
  onCursorRef.current = onCursor;

  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const languageSlot = new Compartment();
    const report = (state: EditorState) => {
      const head = state.selection.main.head;
      const line = state.doc.lineAt(head);
      onCursorRef.current?.({ line: line.number, column: head - line.from + 1 });
    };
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: text,
        extensions: [
          lineNumbers(),
          highlightActiveLine(),
          highlightActiveLineGutter(),
          drawSelection(),
          EditorState.readOnly.of(true),
          EditorView.contentAttributes.of({ "aria-label": `Contenu de ${path}` }),
          languageSlot.of([]),
          ideTheme,
          EditorView.updateListener.of((update) => {
            if (update.selectionSet || update.docChanged) report(update.state);
          }),
        ],
      }),
    });
    report(view.state);
    let alive = true;
    void loadLanguage(language).then((support) => {
      if (alive) view.dispatch({ effects: languageSlot.reconfigure(support) });
    });
    return () => {
      alive = false;
      view.destroy();
    };
  }, [path, text, language]);

  return <div ref={host} className="ide-code" data-testid="code-view" data-path={path} />;
}
