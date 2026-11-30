import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import IdePage from "./IdePage";
import { FakeApi } from "./test/fakeApi";
import { copied, toasts } from "./test/extensionUi";
import { fakeShell } from "./test/shell";

const RUN = "20261130-102633-a8868cd";

const WORKTREE = {
  "src/lib.rs": { content: "//! L'extension IDE lite.\npub struct Ide;\n" },
  "src/path_guard.rs": { content: "// The guard.\n\n\nfn guard() {\n    let needle = 1;\n}\n" },
  "docs/notes.md": { content: "# Notes\n\nA needle here.\n" },
  "src/main.rs": { content: "fn main() {}\n" },
  "Cargo.toml": { content: "[package]\nname = \"demo\"\n" },
  "assets/logo.png": { binary: true, size: 12 * 1024 },
  "fixtures/big.json": { tooLarge: true, size: 3.2 * 1024 * 1024 },
  "node_modules/left-pad/index.js": { content: "module.exports = 1;\n" },
};

function page(api = new FakeApi(WORKTREE, ["node_modules"])) {
  const { shell, header } = fakeShell();
  render(
    <IdePage
      api={api}
      extension={{ id: "ide", name: "IDE lite" }}
      context={{ location: "topbar/end", run: null, project: null, path: RUN }}
      navigate={() => undefined}
      shell={shell}
    />,
  );
  return { api, shell, header };
}

async function openFile(folder: string, name: RegExp) {
  const dir = await screen.findByRole("treeitem", { name: new RegExp(`^${folder}$`) });
  if (dir.getAttribute("aria-expanded") === "false") await userEvent.click(dir);
  await userEvent.click(await screen.findByRole("treeitem", { name }));
}

/** The text CodeMirror shows, line by line. */
function editorLines(): string[] {
  return [...document.querySelectorAll(".cm-content .cm-line")].map((line) => line.textContent ?? "");
}

describe("the IDE lite of a Run", () => {
  it("names the Run in the shell's header, with its branch and the Node at work", async () => {
    const { header } = page();
    await waitFor(() => expect(header.breadcrumb).toEqual(["› IDE lite : arbre et onglets"]));
    expect(header.title).toBe("IDE lite");
    render(<>{header.actions}</>);
    const chips = screen.getAllByTestId("chip").map((chip) => chip.textContent);
    expect(chips).toEqual([`pdo/run-${RUN}`, "Node implement en cours"]);
  });

  it("shows the tree, and the ignored folders with the toggle", async () => {
    page();
    expect(await screen.findByRole("treeitem", { name: /^src$/ })).toBeInTheDocument();
    expect(screen.queryByRole("treeitem", { name: /node_modules/ })).toBeNull();
    const toggle = screen.getByRole("button", { name: "Afficher les fichiers ignorés" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(toggle);
    expect(await screen.findByRole("treeitem", { name: /node_modules/ })).toHaveAttribute("data-ignored", "true");
    expect(screen.getByRole("button", { name: "Masquer les fichiers ignorés" })).toHaveAttribute("aria-pressed", "true");
  });

  it("opens two files in two tabs, their text coloured as on disk", async () => {
    const { api } = page();
    expect(screen.getByTestId("empty-state")).toHaveTextContent("Aucun fichier ouvert");

    await openFile("src", /lib\.rs/);
    await waitFor(() => expect(editorLines()).toEqual(["//! L'extension IDE lite.", "pub struct Ide;", ""]));
    expect(screen.getByRole("navigation", { name: "Chemin du fichier" })).toHaveTextContent("src›lib.rs");
    const status = screen.getByLabelText("Barre d'état");
    expect(status).toHaveTextContent("Ln 1, Col 1");
    expect(status).toHaveTextContent("Rust");
    expect(status).toHaveTextContent("UTF-8");
    expect(status).toHaveTextContent("Lecture seule");
    // Coloured: the Rust support loads, then tokens carry classes.
    await waitFor(() => expect(document.querySelector(".cm-content span[class]")).not.toBeNull());

    await userEvent.click(await screen.findByRole("treeitem", { name: /Cargo\.toml/ }));
    await waitFor(() => expect(editorLines()).toEqual(["[package]", 'name = "demo"', ""]));
    const tabs = within(screen.getByRole("tablist", { name: "Fichiers ouverts" })).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["lib.rs", "Cargo.toml"]);
    expect(tabs[1]).toHaveAttribute("aria-selected", "true");
    expect(screen.getByLabelText("Barre d'état")).toHaveTextContent("TOML");

    // Back to the first: not read again.
    await userEvent.click(tabs[0]);
    await waitFor(() => expect(editorLines()[1]).toBe("pub struct Ide;"));
    expect(api.calls.filter((call) => call.startsWith("file"))).toEqual(["file src/lib.rs", "file Cargo.toml"]);
  });

  it("says why a binary file and one over 1 Mo are not shown", async () => {
    page();
    await openFile("assets", /logo\.png/);
    expect(await screen.findByText("Fichier binaire (12 Ko), non affiché")).toBeInTheDocument();
    await openFile("fixtures", /big\.json/);
    expect(await screen.findByText("Fichier de 3,2 Mo, au-delà de 1 Mo : non ouvert")).toBeInTheDocument();
    expect(document.querySelector(".cm-editor")).toBeNull();
  });

  it("closes the tab on screen with Ctrl+W and its ✕", async () => {
    page();
    await openFile("src", /lib\.rs/);
    await userEvent.click(await screen.findByRole("treeitem", { name: /main\.rs/ }));
    await waitFor(() => expect(screen.getAllByRole("tab", { name: /\.rs/ })).toHaveLength(2));
    await userEvent.keyboard("{Control>}w{/Control}");
    await waitFor(() => expect(within(screen.getByRole("tablist", { name: "Fichiers ouverts" })).getAllByRole("tab")).toHaveLength(1));
    await userEvent.click(screen.getByRole("button", { name: "Fermer lib.rs" }));
    expect(screen.queryByRole("tablist", { name: "Fichiers ouverts" })).toBeNull();
    expect(screen.getByTestId("empty-state")).toHaveTextContent("Aucun fichier ouvert");
  });

  it("copies the path of the file on screen", async () => {
    page();
    await openFile("src", /lib\.rs/);
    await userEvent.click(await screen.findByRole("button", { name: "Copier le chemin" }));
    await waitFor(() => expect(toasts).toEqual([{ text: "Chemin copié", kind: "success" }]));
    expect(copied).toEqual(["src/lib.rs"]);
  });

  it("says why when the Run's files are refused (an archived Run)", async () => {
    const api = new FakeApi(WORKTREE);
    api.refusal = "Run archivé : worktree supprimé à l'archivage";
    page(api);
    const banner = await screen.findByRole("status");
    expect(banner).toHaveTextContent("IDE lite indisponible");
    expect(banner).toHaveTextContent("worktree supprimé à l'archivage");
    expect(screen.queryByRole("tree")).toBeNull();
  });

  it("opens a file by part of its name with Ctrl+P", async () => {
    const { api } = page();
    await screen.findByRole("treeitem", { name: /^src$/ });
    await userEvent.keyboard("{Control>}p{/Control}");
    const palette = await screen.findByRole("dialog", { name: "Ouvrir un fichier" });
    await userEvent.type(within(palette).getByRole("combobox"), "guard");
    await waitFor(() => expect(within(palette).getAllByRole("option")[0]).toHaveTextContent("path_guard.rssrc"));
    await userEvent.keyboard("{Enter}");
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(editorLines()[0]).toBe("// The guard."));
    const tabs = within(screen.getByRole("tablist", { name: "Fichiers ouverts" })).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["path_guard.rs"]);
    expect(api.calls).toContain("find guard");

    // Without a query, the file just opened comes first.
    await userEvent.keyboard("{Control>}p{/Control}");
    const again = await screen.findByRole("dialog", { name: "Ouvrir un fichier" });
    expect(within(again).getByText("Récents et modifiés")).toBeInTheDocument();
    expect(within(again).getAllByRole("option")[0]).toHaveTextContent("path_guard.rs");
  });

  it("finds a text with Ctrl+Shift+F and opens the second occurrence at its line", async () => {
    page();
    await screen.findByRole("treeitem", { name: /^src$/ });
    await userEvent.keyboard("{Control>}{Shift>}F{/Shift}{/Control}");
    const field = screen.getByRole("searchbox", { name: "Rechercher dans les fichiers" });
    await waitFor(() => expect(field).toHaveFocus());
    expect(screen.getByRole("tab", { name: /Recherche/ })).toHaveAttribute("aria-selected", "true");
    await userEvent.type(field, "needle");
    expect(await screen.findByText("2 résultats dans 2 fichiers · fichiers ignorés exclus")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "src/path_guard.rs, ligne 5" }));
    await waitFor(() => expect(document.querySelector(".ide-code__target")?.textContent).toBe("    let needle = 1;"));
    expect(screen.getByLabelText("Barre d'état")).toHaveTextContent("Ln 5, Col 9");
    expect(screen.getByRole("navigation", { name: "Chemin du fichier" })).toHaveTextContent("src›path_guard.rs");
  });
});
