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
