import { act, render, screen, waitFor, within } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import IdePage from "./IdePage";
import { FakeApi, fakeFingerprint } from "./test/fakeApi";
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
  const { shell, header, closeGuard } = fakeShell();
  render(
    <IdePage
      api={api}
      extension={{ id: "ide", name: "IDE lite" }}
      context={{ location: "topbar/end", run: null, project: null, path: RUN }}
      navigate={() => undefined}
      shell={shell}
    />,
  );
  return { api, shell, header, closeGuard };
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
    expect(status).toHaveTextContent("Enregistré");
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

/** Type at the end of the editor on screen, as a keystroke would. */
function typeInEditor(text: string) {
  const element = document.querySelector<HTMLElement>(".cm-editor");
  if (!element) throw new Error("no editor on screen");
  const view = EditorView.findFromDOM(element);
  if (!view) throw new Error("no CodeMirror view");
  act(() => {
    view.dispatch({ changes: { from: view.state.doc.length, insert: text } });
  });
}

const tab = (name: RegExp) => within(screen.getByRole("tablist", { name: "Fichiers ouverts" })).getByRole("tab", { name });

describe("editing in the IDE lite", () => {
  it("marks a modified file and saves it with Ctrl+S and its Empreinte", async () => {
    const api = new FakeApi(structuredClone(WORKTREE), ["node_modules"]);
    page(api);
    await openFile("src", /lib\.rs/);
    await waitFor(() => expect(editorLines()[1]).toBe("pub struct Ide;"));
    expect(screen.getByRole("button", { name: "Enregistrer" })).toHaveAttribute("aria-disabled", "true");

    typeInEditor("// ma correction locale\n");
    expect(tab(/lib\.rs/)).toHaveAttribute("data-dirty", "true");
    expect(screen.getByRole("treeitem", { name: "lib.rs" })).toHaveAttribute("data-dirty", "true");
    expect(screen.getByLabelText("Barre d'état")).toHaveTextContent("Non enregistré · Ctrl+S");
    expect(screen.getByRole("button", { name: "Enregistrer" })).not.toHaveAttribute("aria-disabled");

    await userEvent.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(screen.getByLabelText("Barre d'état")).toHaveTextContent("Enregistré"));
    expect(api.calls).toContain("save src/lib.rs false");
    expect(api.files["src/lib.rs"].content).toBe("//! L'extension IDE lite.\npub struct Ide;\n// ma correction locale\n");
    expect(tab(/lib\.rs/)).not.toHaveAttribute("data-dirty");
    expect(screen.getByRole("treeitem", { name: "lib.rs" })).not.toHaveAttribute("data-dirty");

    // Saved again by the path bar's button, with the new Empreinte.
    typeInEditor("// encore\n");
    await userEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(api.files["src/lib.rs"].content).toContain("// encore"));
    expect(api.calls.filter((call) => call.startsWith("save"))).toEqual(["save src/lib.rs false", "save src/lib.rs false"]);
  });

  it("offers to reload or overwrite when the file changed on disk", async () => {
    const api = new FakeApi(structuredClone(WORKTREE), ["node_modules"]);
    page(api);
    await openFile("src", /lib\.rs/);
    await waitFor(() => expect(editorLines()[1]).toBe("pub struct Ide;"));
    const readWith = fakeFingerprint(WORKTREE["src/lib.rs"].content);
    typeInEditor("// ma correction locale\n");
    api.files["src/lib.rs"] = { content: "// écrit par l'agent\n" };

    await userEvent.keyboard("{Control>}s{/Control}");
    const modal = await screen.findByTestId("conflict-modal");
    expect(modal).toHaveTextContent("Le fichier a changé sur le disque");
    expect(modal).toHaveTextContent("src/lib.rs a été modifié depuis que vous l'avez ouvert");
    // Wide enough for the note beside the three buttons.
    expect(modal).toHaveAttribute("data-size", "l");
    expect(modal).toHaveTextContent(`Empreinte lue ${readWith.replace("sha256:", "").slice(0, 8)}`);
    expect(within(modal).getByRole("button", { name: "Annuler" })).toBeInTheDocument();
    expect(within(modal).getByRole("button", { name: "Écraser avec ma version" })).toHaveAttribute("data-tone", "danger");
    expect(api.files["src/lib.rs"].content).toBe("// écrit par l'agent\n");

    // « Recharger la version du disque »: the agent's text, nothing left to save.
    await userEvent.click(within(modal).getByRole("button", { name: "Recharger la version du disque" }));
    await waitFor(() => expect(screen.queryByTestId("conflict-modal")).toBeNull());
    await waitFor(() => expect(editorLines()).toEqual(["// écrit par l'agent", ""]));
    expect(tab(/lib\.rs/)).not.toHaveAttribute("data-dirty");

    // Again, then « Écraser avec ma version »: mine on disk.
    typeInEditor("// la mienne\n");
    api.files["src/lib.rs"] = { content: "// l'agent encore\n" };
    await userEvent.keyboard("{Control>}s{/Control}");
    await userEvent.click(within(await screen.findByTestId("conflict-modal")).getByRole("button", { name: "Écraser avec ma version" }));
    await waitFor(() => expect(screen.queryByTestId("conflict-modal")).toBeNull());
    expect(api.files["src/lib.rs"].content).toBe("// écrit par l'agent\n// la mienne\n");
    expect(api.calls).toContain("save src/lib.rs true");
    await waitFor(() => expect(screen.getByLabelText("Barre d'état")).toHaveTextContent("Enregistré"));
  });

  it("is read-only when the server refuses the writes: banner, editor, greyed gestures", async () => {
    const api = new FakeApi(structuredClone(WORKTREE), ["node_modules"]);
    api.writeRefusal = "Lecture seule : votre rôle Reader permet de lire ce Run, pas de le modifier";
    page(api);
    await openFile("src", /lib\.rs/);
    await waitFor(() => expect(editorLines()[1]).toBe("pub struct Ide;"));

    const banner = screen.getAllByRole("status").find((element) => element.textContent?.includes("Lecture seule"));
    expect(banner).toHaveAttribute("data-tone", "skipped");
    expect(banner).toHaveTextContent("votre rôle Reader permet de lire ce Run");
    expect(screen.getByTestId("code-view")).toHaveAttribute("data-readonly", "true");
    expect(screen.getByLabelText("Barre d'état")).toHaveTextContent("Lecture seule");
    expect(screen.getByRole("button", { name: "Enregistrer" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "Nouveau fichier" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "Nouveau dossier" })).toHaveAttribute("aria-disabled", "true");

    await userEvent.click(screen.getByRole("button", { name: "Actions sur lib.rs" }));
    const menu = screen.getByRole("menu", { name: "Actions sur lib.rs" });
    expect(within(menu).getByRole("menuitem", { name: "Renommer" })).toHaveAttribute("aria-disabled", "true");
    expect(within(menu).getByRole("menuitem", { name: "Supprimer" })).toHaveAttribute("aria-disabled", "true");
    expect(within(menu).getByRole("menuitem", { name: "Copier le chemin" })).not.toHaveAttribute("aria-disabled");
    expect(within(menu).getByTestId("menu-reason")).toHaveTextContent("votre rôle Reader");
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Supprimer" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();

    await userEvent.keyboard("{Control>}s{/Control}");
    expect(api.calls.some((call) => call.startsWith("save"))).toBe(false);
  });

  it("shows a Fichier ignoré read-only", async () => {
    page();
    await userEvent.click(screen.getByRole("button", { name: "Afficher les fichiers ignorés" }));
    await openFile("node_modules", /left-pad/);
    await userEvent.click(await screen.findByRole("treeitem", { name: "index.js" }));
    await waitFor(() => expect(editorLines()[0]).toBe("module.exports = 1;"));
    const banner = screen.getAllByRole("status").find((element) => element.textContent?.includes("Fichier ignoré"));
    expect(banner).toHaveTextContent("Montré en lecture seule.");
    expect(screen.getByTestId("code-view")).toHaveAttribute("data-readonly", "true");
    expect(screen.getByRole("button", { name: "Enregistrer" })).toHaveAttribute("aria-disabled", "true");
  });

  it("creates a file from the tree, renames it, and deletes another", async () => {
    const api = new FakeApi(structuredClone(WORKTREE), ["node_modules"]);
    page(api);
    const src = await screen.findByRole("treeitem", { name: "src" });

    // « Nouveau fichier ici » on src: a field in place, Enter creates and opens.
    await userEvent.click(within(src).getByRole("button", { name: "Actions sur src" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Nouveau fichier ici" }));
    const field = await screen.findByRole("textbox", { name: "Nom du nouveau fichier dans src" });
    await userEvent.type(field, "notes.md{Enter}");
    await waitFor(() => expect(api.calls).toContain("create src/notes.md file"));
    expect(await screen.findByRole("treeitem", { name: "notes.md" })).toBeInTheDocument();
    await waitFor(() => expect(tab(/notes\.md/)).toHaveAttribute("aria-selected", "true"));

    // Renamed by F2: the tab follows.
    screen.getByRole("treeitem", { name: "notes.md" }).focus();
    await userEvent.keyboard("{F2}");
    const rename = await screen.findByRole("textbox", { name: "Nouveau nom de src/notes.md" });
    await userEvent.clear(rename);
    await userEvent.type(rename, "README.md{Enter}");
    await waitFor(() => expect(api.calls).toContain("rename src/notes.md src/README.md"));
    expect(await screen.findByRole("treeitem", { name: "README.md" })).toBeInTheDocument();
    expect(screen.queryByRole("treeitem", { name: "notes.md" })).toBeNull();
    expect(tab(/README\.md/)).toHaveAttribute("title", "src/README.md");

    // Another deleted, once confirmed.
    const main = screen.getByRole("treeitem", { name: "main.rs" });
    await userEvent.click(within(main).getByRole("button", { name: "Actions sur main.rs" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Supprimer" }));
    const confirm = screen.getByRole("alertdialog", { name: "Supprimer main.rs ?" });
    expect(within(confirm).getByRole("button", { name: "Annuler" })).toBeInTheDocument();
    expect(confirm).toHaveTextContent("src/main.rs");
    await userEvent.click(within(confirm).getByRole("button", { name: "Supprimer" }));
    await waitFor(() => expect(screen.queryByRole("treeitem", { name: "main.rs" })).toBeNull());
    expect(api.calls).toContain("remove src/main.rs");
    expect(api.files["src/main.rs"]).toBeUndefined();
    expect(Object.keys(api.files)).toContain("src/README.md");
  });

  it("says why a creation is refused, and keeps the field", async () => {
    const api = new FakeApi(structuredClone(WORKTREE), ["node_modules"]);
    page(api);
    await screen.findByRole("treeitem", { name: "src" });
    await userEvent.click(screen.getByRole("button", { name: "Nouveau fichier" }));
    const field = await screen.findByRole("textbox", { name: "Nom du nouveau fichier dans le worktree" });
    await userEvent.type(field, "Cargo.toml{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("something is already at this path");
    expect(field).toHaveAttribute("aria-invalid", "true");
    await userEvent.clear(field);
    await userEvent.type(field, "../out{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("Nom invalide");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("asks before closing a modified tab", async () => {
    const api = new FakeApi(structuredClone(WORKTREE), ["node_modules"]);
    page(api);
    await openFile("src", /lib\.rs/);
    await waitFor(() => expect(editorLines()[1]).toBe("pub struct Ide;"));
    typeInEditor("// pas enregistré\n");

    await userEvent.click(screen.getByRole("button", { name: "Fermer lib.rs" }));
    const confirm = screen.getByRole("alertdialog", { name: "Fermer lib.rs sans enregistrer ?" });
    await userEvent.click(within(confirm).getByRole("button", { name: "Annuler" }));
    expect(tab(/lib\.rs/)).toBeInTheDocument();
  });
});

describe("leaving the IDE lite with files not saved (IIP-11)", () => {
  /** The guard's answer, while « Fermer l'IDE lite sans enregistrer ? » is up. */
  async function ask(guard: () => boolean | Promise<boolean>) {
    let answer!: boolean | Promise<boolean>;
    act(() => {
      answer = guard();
    });
    const leave = await screen.findByRole("alertdialog", { name: "Fermer l'IDE lite sans enregistrer ?" });
    return { answer, leave };
  }

  it("poses the close guard only while a file is not saved", async () => {
    const api = new FakeApi(structuredClone(WORKTREE), ["node_modules"]);
    const { closeGuard } = page(api);
    await openFile("src", /lib\.rs/);
    await waitFor(() => expect(editorLines()[1]).toBe("pub struct Ide;"));
    expect(closeGuard.current).toBeNull();

    typeInEditor("// pas enregistré\n");
    await waitFor(() => expect(closeGuard.current).not.toBeNull());

    await userEvent.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(closeGuard.current).toBeNull());
  });

  it("Annuler keeps the page, its tabs and its changes: the guard answers false", async () => {
    const api = new FakeApi(structuredClone(WORKTREE), ["node_modules"]);
    const { shell, closeGuard } = page(api);
    await openFile("src", /lib\.rs/);
    await waitFor(() => expect(editorLines()[1]).toBe("pub struct Ide;"));
    typeInEditor("// pas enregistré\n");
    await waitFor(() => expect(closeGuard.current).not.toBeNull());

    const { answer, leave } = await ask(closeGuard.current!);
    expect(within(leave).getByRole("list", { name: "Fichiers non enregistrés" })).toHaveTextContent("src/lib.rs");
    await userEvent.click(within(leave).getByRole("button", { name: "Annuler" }));
    await expect(answer).resolves.toBe(false);

    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(tab(/lib\.rs/)).toBeInTheDocument();
    expect(editorLines()).toContain("// pas enregistré");
    expect(closeGuard.current).not.toBeNull();
    expect(shell.close).not.toHaveBeenCalled();
  });

  it("Fermer sans enregistrer lets the gesture go on: the guard answers true", async () => {
    const api = new FakeApi(structuredClone(WORKTREE), ["node_modules"]);
    const { shell, closeGuard } = page(api);
    await openFile("src", /lib\.rs/);
    await waitFor(() => expect(editorLines()[1]).toBe("pub struct Ide;"));
    typeInEditor("// pas enregistré\n");
    await waitFor(() => expect(closeGuard.current).not.toBeNull());

    const { answer, leave } = await ask(closeGuard.current!);
    await userEvent.click(within(leave).getByRole("button", { name: "Fermer sans enregistrer" }));
    await expect(answer).resolves.toBe(true);
    // The core closes the page (or opens Settings…): the page does not close itself.
    expect(shell.close).not.toHaveBeenCalled();
  });

  it("leaves Escape to the shell: the page no longer asks on its own", async () => {
    const api = new FakeApi(structuredClone(WORKTREE), ["node_modules"]);
    const { closeGuard } = page(api);
    await openFile("src", /lib\.rs/);
    await waitFor(() => expect(editorLines()[1]).toBe("pub struct Ide;"));
    typeInEditor("// pas enregistré\n");
    await waitFor(() => expect(closeGuard.current).not.toBeNull());

    const shellSawIt = vi.fn((event: KeyboardEvent) => event.defaultPrevented);
    window.addEventListener("keydown", shellSawIt);
    try {
      await userEvent.keyboard("{Escape}");
    } finally {
      window.removeEventListener("keydown", shellSawIt);
    }
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(shellSawIt).toHaveReturnedWith(false);
  });
});

describe("git in the IDE lite", () => {
  it("marks the changed files, commits the checked one, the other stays marked", async () => {
    const api = new FakeApi(WORKTREE, ["node_modules"]);
    api.changes = { "src/lib.rs": "M", "src/main.rs": "M" };
    page(api);
    await openFile("src", /lib\.rs/);
    expect(screen.getByRole("treeitem", { name: /lib\.rs/ })).toHaveAttribute("data-git", "M");
    expect(screen.getByRole("treeitem", { name: /main\.rs/ })).toHaveAttribute("data-git", "M");

    const tab = screen.getByRole("tab", { name: /Commit/ });
    expect(tab).toHaveTextContent("Commit2");
    await userEvent.click(tab);
    expect(screen.getByText("Auteur : Alice Martin")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("checkbox", { name: "Inclure src/lib.rs" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Message du commit" }), "Une correction");
    await userEvent.click(screen.getByRole("button", { name: "Commiter 1 fichier" }));

    await waitFor(() => expect(api.commits).toHaveLength(1));
    expect(api.commits[0].files).toEqual(["src/lib.rs"]);
    await waitFor(() => expect(screen.getByRole("tab", { name: /Commit/ })).toHaveTextContent("Commit1"));
    await userEvent.click(screen.getByRole("tab", { name: /Fichiers/ }));
    expect(screen.getByRole("treeitem", { name: /lib\.rs/ })).not.toHaveAttribute("data-git");
    expect(screen.getByRole("treeitem", { name: /main\.rs/ })).toHaveAttribute("data-git", "M");
  });

  it("reads the git state again after a save", async () => {
    const api = new FakeApi(WORKTREE, ["node_modules"]);
    page(api);
    await openFile("src", /lib\.rs/);
    await waitFor(() => expect(api.calls).toContain("status"));
    const before = api.calls.filter((call) => call === "status").length;
    api.changes = { "src/lib.rs": "M" };
    const editor = document.querySelector(".cm-content") as HTMLElement;
    await act(async () => {
      const view = EditorView.findFromDOM(editor)!;
      view.dispatch({ changes: { from: 0, insert: "// edited\n" } });
    });
    await userEvent.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(api.calls.filter((call) => call === "status").length).toBeGreaterThan(before));
    await waitFor(() => expect(screen.getByRole("treeitem", { name: /lib\.rs/ })).toHaveAttribute("data-git", "M"));
  });
});
