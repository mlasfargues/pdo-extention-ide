import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { NameResults } from "./api";
import QuickOpen, { PALETTE_ROWS } from "./QuickOpen";

const result = (query: string, paths: [string, string | null][], truncated = false): NameResults => ({
  query,
  files: paths.map(([path, status]) => ({ path, status })),
  truncated,
  limit: 12,
});

function palette(find: (query: string) => Promise<NameResults>, recents: string[] = []) {
  const onOpen = vi.fn();
  const onClose = vi.fn();
  render(<QuickOpen find={find} recents={recents} onOpen={onOpen} onClose={onClose} />);
  return { onOpen, onClose };
}

const rows = () =>
  within(screen.getByRole("listbox", { name: "Fichiers" }))
    .getAllByRole("option")
    .map((row) => row.textContent);

describe("the Ctrl+P palette", () => {
  it("shows the recent files then the changed ones, with their git state, without a query", async () => {
    const find = vi.fn(() => Promise.resolve(result("", [["src/lib.rs", "M"], ["docs/legacy.md", "D"]])));
    palette(find, ["src/main.rs", "src/lib.rs"]);
    expect(screen.getByRole("combobox", { name: "Nom de fichier" })).toHaveFocus();
    await waitFor(() => expect(rows()).toEqual(["main.rssrc", "lib.rssrcM", "legacy.mddocsD"]));
    expect(screen.getByText("Récents et modifiés")).toBeInTheDocument();
    expect(find).toHaveBeenCalledWith("");
    expect(screen.getAllByRole("option")[0]).toHaveAttribute("aria-selected", "true");
  });

  it("asks the server for the typed name and opens the chosen file with Enter", async () => {
    const find = vi.fn((query: string) =>
      Promise.resolve(query ? result(query, [["crates/ide/src/path_guard.rs", "A"], ["docs/guard.md", null]]) : result("", [])),
    );
    const { onOpen, onClose } = palette(find);
    await userEvent.type(screen.getByRole("combobox"), "guard");
    await waitFor(() => expect(rows()).toEqual(["path_guard.rscrates/ide/srcA", "guard.mddocs"]));
    expect(find).toHaveBeenLastCalledWith("guard");
    expect(screen.queryByText("Récents et modifiés")).toBeNull();

    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getAllByRole("option")[1]).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getAllByRole("option")[0]).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{ArrowUp}{Enter}");
    expect(onClose).toHaveBeenCalled();
    expect(onOpen).toHaveBeenCalledWith("docs/guard.md");
  });

  it("opens a file on click", async () => {
    const { onOpen } = palette(() => Promise.resolve(result("", [["src/lib.rs", "M"]])));
    await userEvent.click(await screen.findByRole("option", { name: /lib\.rs/ }));
    expect(onOpen).toHaveBeenCalledWith("src/lib.rs");
  });

  it("lists 12 files at most and says when the server cut", async () => {
    const many = Array.from({ length: 20 }, (_, i) => [`src/widget_${i}.rs`, null] as [string, null]);
    palette((query) => Promise.resolve(result(query, many, query !== "")));
    await userEvent.type(screen.getByRole("combobox"), "widget");
    expect(await screen.findByText("12 premiers résultats : précisez le nom")).toBeInTheDocument();
    expect(screen.getAllByRole("option")).toHaveLength(PALETTE_ROWS);
  });

  it("points to the full-text search when no file matches", async () => {
    palette((query) => Promise.resolve(result(query, [])));
    await userEvent.type(screen.getByRole("combobox"), "zzz");
    const empty = await screen.findByText(/Aucun fichier de ce nom/);
    expect(empty).toHaveTextContent("Pour chercher dans le contenu : Ctrl+Shift+F");
  });

  it("closes on Escape without letting the page's shell close the page", async () => {
    const { onClose } = palette(() => Promise.resolve(result("", [])));
    const shell = vi.fn((event: KeyboardEvent) => {
      if (!event.defaultPrevented) throw new Error("the shell would close the page");
    });
    window.addEventListener("keydown", shell);
    try {
      fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
    } finally {
      window.removeEventListener("keydown", shell);
    }
    expect(onClose).toHaveBeenCalled();
  });

  it("closes on a click on the scrim, not in the panel", async () => {
    const { onClose } = palette(() => Promise.resolve(result("", [])));
    await userEvent.click(screen.getByRole("dialog"));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseDown(screen.getByRole("dialog").parentElement!);
    expect(onClose).toHaveBeenCalled();
  });
});
