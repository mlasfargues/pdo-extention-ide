// The live view of the Écritures d'agent (IIP-5): the page holds the live
// view of its Run while it is open; a batch updates the tree, reloads an open
// file without local change, puts a banner over one with local changes (only
// « Garder la mienne » lets Ctrl+S overwrite the agent's version), and a red
// one over a file deleted.
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { batchOf } from "./api";
import IdePage, { clockOf } from "./IdePage";
import { FakeApi } from "./test/fakeApi";
import { fakeShell } from "./test/shell";

const RUN = "20261130-102633-a8868cd";
const AT = Date.UTC(2026, 10, 30, 11, 47);

const WORKTREE = {
  "src/lib.rs": { content: "pub struct Ide;\n" },
  "src/main.rs": { content: "fn main() {}\n" },
  "Cargo.toml": { content: "[package]\n" },
  "node_modules/left-pad/index.js": { content: "module.exports = 1;\n" },
};

function page() {
  const api = new FakeApi(structuredClone(WORKTREE), ["node_modules", "build.log"]);
  const { shell, header } = fakeShell();
  const view = render(
    <IdePage
      api={api}
      extension={{ id: "ide", name: "IDE lite" }}
      context={{ location: "topbar/end", run: null, project: null, path: RUN }}
      navigate={() => undefined}
      shell={shell}
    />,
  );
  return { api, header, view };
}

async function openFile(folder: string, name: RegExp) {
  const dir = await screen.findByRole("treeitem", { name: new RegExp(`^${folder}$`) });
  if (dir.getAttribute("aria-expanded") === "false") await userEvent.click(dir);
  await userEvent.click(await screen.findByRole("treeitem", { name }));
}

function editorLines(): string[] {
  return [...document.querySelectorAll(".cm-content .cm-line")].map((line) => line.textContent ?? "");
}

function typeInEditor(text: string) {
  const element = document.querySelector<HTMLElement>(".cm-editor");
  const view = element && EditorView.findFromDOM(element);
  if (!view) throw new Error("no editor on screen");
  act(() => {
    view.dispatch({ changes: { from: view.state.doc.length, insert: text } });
  });
}

const tab = (name: RegExp) => within(screen.getByRole("tablist", { name: "Fichiers ouverts" })).getByRole("tab", { name });

/** The feed is open once the Run was read. */
async function live(api: FakeApi) {
  await waitFor(() => expect(api.feeds.length).toBe(1));
}

describe("the live view of the agents' writes", () => {
  it("holds the live view while the page is open, with its toggle of the ignored files", async () => {
    const { api, view } = page();
    await live(api);
    expect(api.feeds[0].ignored).toEqual([false]);
    await userEvent.click(await screen.findByRole("button", { name: "Afficher les fichiers ignorés" }));
    expect(api.feeds[0].ignored).toEqual([false, true]);
    view.unmount();
    expect(api.feeds[0].closed).toBe(true);
  });

  it("shows a file an agent created in the tree, without refreshing, with the robot", async () => {
    const { api, header } = page();
    await screen.findByRole("treeitem", { name: /^src$/ });
    await live(api);
    act(() => {
      api.agent({ "NOTES.md": "# Notes\n" });
    });
    const row = await screen.findByRole("treeitem", { name: "NOTES.md" });
    expect(row).toHaveAttribute("data-live", "true");
    expect(within(row).getByLabelText("Écrit par un agent")).toBeInTheDocument();
    await waitFor(() => {
      render(<>{header.actions}</>);
      expect(screen.getByTestId("live-signal")).toHaveTextContent("écrit 1 fichier");
    });
  });

  it("signals a write inside a folded folder on the folder", async () => {
    const { api } = page();
    const src = await screen.findByRole("treeitem", { name: /^src$/ });
    await live(api);
    act(() => {
      api.agent({ "src/main.rs": "fn main() { run(); }\n" });
    });
    await waitFor(() => expect(src).toHaveAttribute("data-live", "true"));
    expect(within(src).getByLabelText("Un fichier écrit par un agent à l'intérieur")).toBeInTheDocument();
  });

  it("leaves out the ignored files while the toggle is closed", async () => {
    const { api } = page();
    await screen.findByRole("treeitem", { name: /^src$/ });
    await live(api);
    const before = api.calls.filter((call) => call.startsWith("tree")).length;
    act(() => {
      api.agent({ "build.log": "ok\n" });
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.calls.filter((call) => call.startsWith("tree")).length).toBe(before);
  });

  it("reloads an open file without local change, with a flash and who wrote it", async () => {
    const { api } = page();
    await openFile("src", /lib\.rs/);
    await waitFor(() => expect(editorLines()).toEqual(["pub struct Ide;", ""]));
    await live(api);

    act(() => {
      api.agent({ "src/lib.rs": "pub struct Ide;\npub fn agent() {}\n" }, AT);
    });
    await waitFor(() => expect(editorLines()).toEqual(["pub struct Ide;", "pub fn agent() {}", ""]));
    expect(await screen.findByText(`Rechargé : écrit par implement à ${clockOf(AT)}`)).toBeInTheDocument();
    expect(screen.getByTestId("reload-flash")).toBeInTheDocument();
    expect(screen.queryByText("Modifié par un agent pendant votre édition")).toBeNull();
    expect(tab(/lib\.rs/)).not.toHaveAttribute("data-dirty");
    expect(within(tab(/lib\.rs/)).getByLabelText("Écrit par un agent")).toBeInTheDocument();
  });

  it("puts a banner over a file with local changes; « Garder la mienne » then Ctrl+S keeps the IDE's version", async () => {
    const { api } = page();
    await openFile("src", /lib\.rs/);
    await waitFor(() => expect(editorLines()[0]).toBe("pub struct Ide;"));
    await live(api);
    typeInEditor("// ma correction locale\n");

    act(() => {
      api.agent({ "src/lib.rs": "pub struct Agent;\n" }, AT);
    });
    expect(await screen.findByText("Modifié par un agent pendant votre édition")).toBeInTheDocument();
    expect(screen.getByText(`Node implement, ${clockOf(AT)}. Votre version n'est pas enregistrée.`)).toBeInTheDocument();
    expect(editorLines()).toEqual(["pub struct Ide;", "// ma correction locale", ""]);

    await userEvent.click(screen.getByRole("button", { name: "Garder la mienne" }));
    expect(screen.getByText("Votre version remplacera celle de l'agent à l'enregistrement (Ctrl+S)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Recharger la sienne" })).toBeInTheDocument();

    await userEvent.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(api.files["src/lib.rs"].content).toBe("pub struct Ide;\n// ma correction locale\n"));
    expect(api.calls).toContain("save src/lib.rs false");
    expect(screen.queryByTestId("conflict-modal")).toBeNull();
    await waitFor(() => expect(screen.queryByText(/Votre version remplacera/)).toBeNull());
  });

  it("without « Garder la mienne », Ctrl+S is a conflict, not an overwrite", async () => {
    const { api } = page();
    await openFile("src", /lib\.rs/);
    await waitFor(() => expect(editorLines()[0]).toBe("pub struct Ide;"));
    await live(api);
    typeInEditor("// mine\n");
    act(() => {
      api.agent({ "src/lib.rs": "pub struct Agent;\n" });
    });
    await screen.findByText("Modifié par un agent pendant votre édition");
    await userEvent.keyboard("{Control>}s{/Control}");
    expect(await screen.findByTestId("conflict-modal")).toBeInTheDocument();
    expect(api.files["src/lib.rs"].content).toBe("pub struct Agent;\n");
  });

  it("« Recharger la sienne » drops the local changes for the agent's version", async () => {
    const { api } = page();
    await openFile("src", /lib\.rs/);
    await waitFor(() => expect(editorLines()[0]).toBe("pub struct Ide;"));
    await live(api);
    typeInEditor("// mine\n");
    act(() => {
      api.agent({ "src/lib.rs": "pub struct Agent;\n" });
    });
    await userEvent.click(await screen.findByRole("button", { name: "Recharger la sienne" }));
    await waitFor(() => expect(editorLines()).toEqual(["pub struct Agent;", ""]));
    expect(screen.queryByText("Modifié par un agent pendant votre édition")).toBeNull();
    expect(tab(/lib\.rs/)).not.toHaveAttribute("data-dirty");
  });

  it("says a file deleted by an agent, its name struck; recreated with my version", async () => {
    const { api } = page();
    await openFile("src", /lib\.rs/);
    await waitFor(() => expect(editorLines()[0]).toBe("pub struct Ide;"));
    await live(api);
    typeInEditor("// mine\n");
    act(() => {
      api.agent({ "src/lib.rs": null }, AT);
    });
    expect(await screen.findByText("Supprimé par un agent")).toBeInTheDocument();
    expect(tab(/lib\.rs/)).toHaveAttribute("data-gone", "true");
    await userEvent.click(screen.getByRole("button", { name: "Recréer avec ma version" }));
    await waitFor(() => expect(api.files["src/lib.rs"]?.content).toBe("pub struct Ide;\n// mine\n"));
    expect(api.calls).toContain("save src/lib.rs true");
    await waitFor(() => expect(screen.queryByText("Supprimé par un agent")).toBeNull());
  });

  it("closes the tab of a file deleted without local change", async () => {
    const { api } = page();
    await openFile("src", /main\.rs/);
    await waitFor(() => expect(editorLines()[0]).toBe("fn main() {}"));
    await live(api);
    act(() => {
      api.agent({ "src/main.rs": null });
    });
    expect(await screen.findByText("Supprimé par un agent")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Recréer avec ma version" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Fermer l'onglet" }));
    expect(screen.queryByRole("tablist", { name: "Fichiers ouverts" })).toBeNull();
  });

  it("takes the echo of its own save for no agent's write", async () => {
    const { api } = page();
    await openFile("src", /lib\.rs/);
    await waitFor(() => expect(editorLines()[0]).toBe("pub struct Ide;"));
    await live(api);
    typeInEditor("// mine\n");
    await userEvent.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(api.files["src/lib.rs"].content).toContain("// mine"));
    act(() => {
      api.agent({ "src/lib.rs": "pub struct Ide;\n// mine\n" });
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText(/Rechargé/)).toBeNull();
    expect(screen.queryByText("Modifié par un agent pendant votre édition")).toBeNull();
    expect(within(tab(/lib\.rs/)).queryByLabelText("Écrit par un agent")).toBeNull();
  });
});

describe("a batch on /ws", () => {
  it("is the extension event of the Run's worktree", () => {
    const payload = { run: RUN, changes: [], truncated: false, at: AT };
    expect(batchOf({ type: "extension_event", extension: "ide", name: "worktree_changed", payload }, RUN)).toEqual(payload);
    expect(batchOf({ type: "extension_event", extension: "ide", name: "worktree_changed", payload }, "other")).toBeNull();
    expect(batchOf({ type: "extension_event", extension: "pm", name: "worktree_changed", payload }, RUN)).toBeNull();
    expect(batchOf({ type: "heartbeat" }, RUN)).toBeNull();
  });
});
