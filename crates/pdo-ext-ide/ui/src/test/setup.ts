import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { cleanup, configure } from "@testing-library/react";
import { copied, toasts } from "./extensionUi";

// CodeMirror measures text ranges to scroll a position into view: jsdom has
// no layout, an empty measure will do.
if (typeof Range !== "undefined" && !Range.prototype.getClientRects) {
  const none = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
  Range.prototype.getClientRects = none;
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
}

// findBy* and waitFor wait 1 s by default: too short on a loaded machine
// (several runs in parallel).
configure({ asyncUtilTimeout: 5000 });

afterEach(() => {
  cleanup();
  toasts.length = 0;
  copied.length = 0;
});

// jsdom lays nothing out: CodeMirror measures text ranges (the selection, the
// cursor), which jsdom's Range does not implement.
if (typeof Range !== "undefined") {
  const empty = () => ({ x: 0, y: 0, top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0, toJSON: () => ({}) }) as DOMRect;
  Range.prototype.getClientRects ??= function getClientRects() {
    return Object.assign([], { item: () => null }) as unknown as DOMRectList;
  };
  Range.prototype.getBoundingClientRect ??= empty;
}
