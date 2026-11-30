import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { cleanup, configure } from "@testing-library/react";
import { copied, toasts } from "./extensionUi";

// findBy* and waitFor wait 1 s by default: too short on a loaded machine
// (several runs in parallel).
configure({ asyncUtilTimeout: 5000 });

afterEach(() => {
  cleanup();
  toasts.length = 0;
  copied.length = 0;
});
