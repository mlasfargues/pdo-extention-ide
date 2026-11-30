// The CodeMirror theme of the IDE lite, painted with the core's tokens only
// (`/shared/tokens.css`): it follows PDO's Thème and mode without knowing them.
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import type { Extension } from "@codemirror/state";

const editorTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "var(--surface-0)",
    color: "var(--text)",
    fontSize: "var(--fs-sm, 12px)",
  },
  ".cm-scroller": { fontFamily: "var(--font-code)", lineHeight: "1.6" },
  ".cm-content": { caretColor: "var(--primary)", padding: "4px 0" },
  "&.cm-focused": { outline: "none" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--primary)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
    backgroundColor: "var(--selected)",
  },
  ".cm-activeLine": { backgroundColor: "var(--hover)" },
  ".cm-gutters": {
    backgroundColor: "var(--surface-0)",
    color: "var(--text-3)",
    border: "none",
    borderRight: "1px solid var(--line-soft)",
  },
  ".cm-activeLineGutter": { backgroundColor: "var(--hover)", color: "var(--text-2)" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 10px 0 8px", minWidth: "28px" },
});

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword, t.definitionKeyword, t.modifier], color: "var(--primary-hi)" },
  { tag: [t.string, t.special(t.string), t.regexp, t.character], color: "var(--color-st-done)" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "var(--color-st-await)" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "var(--text-3)", fontStyle: "italic" },
  { tag: [t.typeName, t.className, t.namespace, t.standard(t.typeName)], color: "var(--color-st-running)" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName], color: "var(--text)", fontWeight: "var(--w-medium, 500)" },
  { tag: [t.propertyName, t.attributeName], color: "var(--text-2)" },
  { tag: [t.tagName, t.heading], color: "var(--primary-hi)", fontWeight: "var(--w-strong, 600)" },
  { tag: [t.meta, t.annotation, t.processingInstruction], color: "var(--color-st-skipped)" },
  { tag: [t.invalid], color: "var(--color-st-failed)" },
  { tag: t.link, textDecoration: "underline" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strong, fontWeight: "var(--w-strong, 600)" },
]);

/** The theme and the colours of the syntax. */
export const ideTheme: Extension = [editorTheme, syntaxHighlighting(highlight)];
