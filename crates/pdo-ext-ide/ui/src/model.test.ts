import { describe, expect, it } from "vitest";
import {
  closeTab,
  closeTabsUnder,
  dirName,
  formatSize,
  groupByFile,
  ideLink,
  isUnder,
  joinPath,
  languageOf,
  movedPath,
  nameProblem,
  NO_TABS,
  openTab,
  parentOf,
  plural,
  recentAndChanged,
  renameTabs,
  runOfPath,
  touch,
} from "./model";

describe("the page's rules", () => {
  it("reads the Run of its deep link and writes it back", () => {
    expect(runOfPath("20261130-150502-9977bab")).toBe("20261130-150502-9977bab");
    expect(runOfPath("/r%201/extra")).toBe("r 1");
    expect(runOfPath("")).toBeNull();
    expect(ideLink("r 1")).toBe("#/ext/ide/topbar/end/r%201");
  });

  it("names the language of a file for the status bar", () => {
    expect(languageOf("crates/pdo-ext-ide/src/lib.rs")).toEqual({ id: "rust", label: "Rust" });
    expect(languageOf("ui/src/IdePage.tsx").label).toBe("TSX");
    expect(languageOf("Cargo.toml").id).toBe("toml");
    expect(languageOf("Dockerfile").id).toBe("dockerfile");
    expect(languageOf(".gitignore").label).toBe("Texte brut");
    expect(languageOf("README").id).toBe("text");
  });

  it("writes a size as a person reads it", () => {
    expect(formatSize(512)).toBe("512 o");
    expect(formatSize(12 * 1024)).toBe("12 Ko");
    expect(formatSize(3.2 * 1024 * 1024)).toBe("3,2 Mo");
  });

  it("opens a tab once and closes towards its neighbour", () => {
    let tabs = openTab(openTab(openTab(NO_TABS, "a"), "b"), "c");
    expect(tabs).toEqual({ open: ["a", "b", "c"], active: "c" });
    tabs = openTab(tabs, "a");
    expect(tabs).toEqual({ open: ["a", "b", "c"], active: "a" });
    tabs = closeTab(tabs, "a");
    expect(tabs).toEqual({ open: ["b", "c"], active: "b" }); // the right neighbour
    tabs = closeTab(openTab(tabs, "c"), "c");
    expect(tabs).toEqual({ open: ["b"], active: "b" }); // the left one at the end
    expect(closeTab(openTab(tabs, "x"), "b")).toEqual({ open: ["x"], active: "x" });
    expect(closeTab({ open: ["b"], active: "b" }, "b")).toEqual(NO_TABS);
  });

  it("follows a rename and a deletion in the paths and the tabs", () => {
    expect(isUnder("src/lib.rs", "src")).toBe(true);
    expect(isUnder("src2/lib.rs", "src")).toBe(false);
    expect(movedPath("src/a/b.rs", "src/a", "src/z")).toBe("src/z/b.rs");
    expect(movedPath("other.rs", "src", "lib")).toBe("other.rs");
    expect(parentOf("src/lib.rs")).toBe("src");
    expect(parentOf("Cargo.toml")).toBe("");
    expect(joinPath("", "a.rs")).toBe("a.rs");
    expect(joinPath("src", "a.rs")).toBe("src/a.rs");
    const tabs = { open: ["src/a.rs", "src/b.rs", "Cargo.toml"], active: "src/b.rs" };
    expect(renameTabs(tabs, "src", "lib")).toEqual({ open: ["lib/a.rs", "lib/b.rs", "Cargo.toml"], active: "lib/b.rs" });
    expect(closeTabsUnder(tabs, "src")).toEqual({ open: ["Cargo.toml"], active: "Cargo.toml" });
  });

  it("refuses a name that is empty, leaves its folder or names .git", () => {
    expect(nameProblem("notes.md")).toBeNull();
    expect(nameProblem("docs/adr/0004.md")).toBeNull();
    expect(nameProblem("  ")).toBe("Nom vide");
    expect(nameProblem("/etc/passwd")).toBe("Chemin relatif attendu");
    expect(nameProblem("../out")).toBe("Nom invalide");
    expect(nameProblem("a//b")).toBe("Nom invalide");
    expect(nameProblem(".git")).toBe(".git est réservé");
  });

  it("keeps the files opened lately, the last first", () => {
    expect(touch(["a", "b", "c"], "b")).toEqual(["b", "a", "c"]);
    expect(touch(["a", "b"], "c", 2)).toEqual(["c", "a"]);
    expect(dirName("src/lib.rs")).toBe("src");
    expect(dirName("Cargo.toml")).toBe("");
  });

  it("lists the recent files then the changed ones, each once, for Ctrl+P", () => {
    const changed = [
      { path: "b.rs", status: "M" },
      { path: "c.rs", status: "U" },
    ];
    expect(recentAndChanged(["a.rs", "b.rs"], changed, 12)).toEqual([
      { path: "a.rs", status: null },
      { path: "b.rs", status: "M" },
      { path: "c.rs", status: "U" },
    ]);
    expect(recentAndChanged(["a.rs", "b.rs"], changed, 2).map((item) => item.path)).toEqual(["a.rs", "b.rs"]);
  });

  it("groups the search's lines by file and counts in French", () => {
    const groups = groupByFile([{ path: "a", line: 1 }, { path: "b", line: 2 }, { path: "a", line: 3 }]);
    expect(groups.map((group) => [group.path, group.matches.length])).toEqual([["a", 2], ["b", 1]]);
    expect(plural(1, "résultat", "résultats")).toBe("1 résultat");
    expect(plural(0, "résultat", "résultats")).toBe("0 résultats");
  });
});
