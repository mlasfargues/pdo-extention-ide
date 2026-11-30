import { describe, expect, it } from "vitest";
import { closeTab, formatSize, ideLink, languageOf, NO_TABS, openTab, runOfPath } from "./model";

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
});
