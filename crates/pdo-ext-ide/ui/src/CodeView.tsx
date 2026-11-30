// A file's text in CodeMirror 6, read-only at this stage (IIP-3): line
// numbers, the active line, the selection, the colours of its language, the
// theme of the tokens. It says where the cursor is (the status bar's Ln, Col).
// Given a target (an occurrence of the Recherche panel), it puts the cursor
// on it, selects it, scrolls it to the middle and highlights its line.
import { useEffect, useRef } from "react";
import { Compartment, EditorSelection, EditorState, StateEffect, StateField } from "@codemirror/state";
import {
  Decoration,
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  lineNumbers,
  type DecorationSet,
} from "@codemirror/view";
import { ideTheme } from "./cmTheme";
import { loadLanguage } from "./languages";
import type { LanguageId } from "./model";

export interface Cursor {
  line: number;
  column: number;
}

/** Where to go in the file: a line, and the occurrence on it (1-based
 *  column, length, in UTF-16 code units). A new `key` goes there again. */
export interface Target {
  line: number;
  column: number;
  length: number;
  key: number;
}

/** The line of the target, highlighted until the next target. */
const setTargetLine = StateEffect.define<number | null>();
const targetLineMark = Decoration.line({ class: "ide-code__target" });
const targetLine = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, transaction) {
    marks = marks.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (effect.is(setTargetLine)) {
        marks = effect.value === null ? Decoration.none : Decoration.set([targetLineMark.range(effect.value)]);
      }
    }
    return marks;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** Cursor and selection on `target`, its line highlighted, scrolled into view. */
function goTo(view: EditorView, target: Target) {
  const doc = view.state.doc;
  const line = doc.line(Math.min(Math.max(target.line, 1), doc.lines));
  const from = Math.min(line.from + Math.max(target.column - 1, 0), line.to);
  const to = Math.min(from + Math.max(target.length, 0), line.to);
  view.dispatch({
    // The cursor at the start of the occurrence, which is selected.
    selection: EditorSelection.single(to, from),
    effects: [setTargetLine.of(line.from), EditorView.scrollIntoView(from, { y: "center" })],
  });
}

export default function CodeView({
  path,
  text,
  language,
  onCursor,
  target,
}: {
  path: string;
  text: string;
  language: LanguageId;
  onCursor?: (cursor: Cursor) => void;
  target?: Target | null;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const onCursorRef = useRef(onCursor);
  onCursorRef.current = onCursor;
  const targetRef = useRef(target);
  targetRef.current = target;

  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const languageSlot = new Compartment();
    const report = (state: EditorState) => {
      const head = state.selection.main.head;
      const line = state.doc.lineAt(head);
      onCursorRef.current?.({ line: line.number, column: head - line.from + 1 });
    };
    const editor = new EditorView({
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
          targetLine,
          EditorView.updateListener.of((update) => {
            if (update.selectionSet || update.docChanged) report(update.state);
          }),
        ],
      }),
    });
    view.current = editor;
    if (targetRef.current) goTo(editor, targetRef.current);
    report(editor.state);
    let alive = true;
    void loadLanguage(language).then((support) => {
      if (alive) editor.dispatch({ effects: languageSlot.reconfigure(support) });
    });
    return () => {
      alive = false;
      view.current = null;
      editor.destroy();
    };
  }, [path, text, language]);

  // A new target in the file already on screen.
  useEffect(() => {
    if (target && view.current) {
      goTo(view.current, target);
      view.current.focus();
    }
  }, [target]);

  return <div ref={host} className="ide-code" data-testid="code-view" data-path={path} />;
}
