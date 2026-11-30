import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// jsdom lays nothing out: the sheet itself is checked. The shell's <main> is
// a flex row, and a page without `flex: 1` is as wide as its content. Read
// from disk: `css: false` empties every CSS import, `?raw` included.
const sheet = readFileSync(resolve(__dirname, "../index.css"), "utf8");

function rule(selector: string): string {
  const match = new RegExp(`(^|\\n)${selector.replace(/[.-]/g, "\\$&")}\\s*\\{([^}]*)\\}`).exec(sheet);
  if (!match) throw new Error(`no rule for ${selector}`);
  return match[2];
}

describe("layout", () => {
  it("the page fills the whole width of the shell", () => {
    const page = rule(".ide-page");
    expect(page).toMatch(/flex:\s*1 1 0/);
    expect(page).toMatch(/width:\s*100%/);
    expect(page).toMatch(/min-width:\s*0/);
  });
});
