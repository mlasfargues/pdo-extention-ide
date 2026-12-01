import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import FileTree from "./FileTree";
import { FakeApi } from "./test/fakeApi";

const WORKTREE = {
  ".gitignore": { content: "node_modules/\n" },
  "Cargo.toml": { content: "[package]\n" },
  "src/lib.rs": { content: "pub fn a() {}\n" },
  "src/main.rs": { content: "fn main() {}\n" },
  "node_modules/left-pad/index.js": { content: "module.exports = 1;\n" },
};

function tree(api: FakeApi, props: Partial<Parameters<typeof FileTree>[0]> = {}) {
  const onOpen = vi.fn();
  const load = (path: string, ignored: boolean) => api.tree("r1", path, ignored);
  const view = render(<FileTree load={load} showIgnored={false} activePath={null} onOpen={onOpen} collapseKey={0} {...props} />);
  return { onOpen, load, ...view };
}

const names = () => screen.getAllByRole("treeitem").map((item) => item.textContent);

describe("the tree of the worktree", () => {
  it("lists the worktree, folders first, without the ignored files", async () => {
    tree(new FakeApi(WORKTREE, ["node_modules"]));
    expect(await screen.findByRole("treeitem", { name: /src/ })).toBeInTheDocument();
    expect(names()).toEqual(["src", ".gitignore", "Cargo.toml"]);
  });

  it("opens a folder on demand and a file on click", async () => {
    const api = new FakeApi(WORKTREE, ["node_modules"]);
    const { onOpen } = tree(api);
    const src = await screen.findByRole("treeitem", { name: /src/ });
    expect(src).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(src);
    expect(src).toHaveAttribute("aria-expanded", "true");
    const lib = await screen.findByRole("treeitem", { name: /lib\.rs/ });
    expect(lib).toHaveAttribute("aria-level", "2");
    expect(api.calls).toEqual(["tree  false", "tree src false"]);
    await userEvent.click(lib);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ path: "src/lib.rs", kind: "file" }));
    // Closed again by a click, by keyboard reopened.
    await userEvent.click(src);
    expect(screen.queryByRole("treeitem", { name: /lib\.rs/ })).toBeNull();
    src.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(await screen.findByRole("treeitem", { name: /lib\.rs/ })).toBeInTheDocument();
  });

  it("shows the ignored files with the toggle, in italics with a lock, and reloads the open folders", async () => {
    const api = new FakeApi(WORKTREE, ["node_modules"]);
    const { rerender, load, onOpen } = tree(api);
    await userEvent.click(await screen.findByRole("treeitem", { name: /src/ }));
    await screen.findByRole("treeitem", { name: /lib\.rs/ });
    rerender(<FileTree load={load} showIgnored activePath={null} onOpen={onOpen} collapseKey={0} />);
    const ignored = await screen.findByRole("treeitem", { name: /node_modules/ });
    expect(ignored).toHaveAttribute("data-ignored", "true");
    expect(ignored).toHaveClass("ide-tree__row--ignored");
    expect(within(ignored).getByLabelText("Ignoré, lecture seule")).toBeInTheDocument();
    expect(api.calls).toContain("tree  true");
    expect(api.calls).toContain("tree src true");
    expect(names()).toEqual(["node_modules", "src", "lib.rs", "main.rs", ".gitignore", "Cargo.toml"]);
  });

  it("highlights the file on screen and folds everything on « Tout replier »", async () => {
    const api = new FakeApi(WORKTREE);
    const { rerender, load, onOpen } = tree(api, { activePath: "src/lib.rs" });
    await userEvent.click(await screen.findByRole("treeitem", { name: /src/ }));
    expect(await screen.findByRole("treeitem", { name: /lib\.rs/ })).toHaveAttribute("aria-selected", "true");
    rerender(<FileTree load={load} showIgnored={false} activePath="src/lib.rs" onOpen={onOpen} collapseKey={1} />);
    expect(screen.queryByRole("treeitem", { name: /lib\.rs/ })).toBeNull();
  });

  it("says why a folder could not be read", async () => {
    tree(new FakeApi(WORKTREE), {
      load: () => Promise.reject(new Error("Run archivé : worktree supprimé à l'archivage")),
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("worktree supprimé à l'archivage");
  });
});

describe("the git markers of the tree", () => {
  it("marks a changed file with its letter, its name in the marker's colour", async () => {
    const api = new FakeApi(WORKTREE, ["node_modules"]);
    tree(api, { statuses: new Map([["Cargo.toml", "M"], ["src/lib.rs", "U"]]) });
    const cargo = await screen.findByRole("treeitem", { name: /Cargo\.toml/ });
    expect(cargo).toHaveAttribute("data-git", "M");
    expect(within(cargo).getByTitle("Modifié")).toHaveTextContent("M");
    expect(cargo.querySelector(".ide-tree__name")).toHaveClass("ide-git-name--M");
    await userEvent.click(screen.getByRole("treeitem", { name: /^src$/ }));
    const lib = await screen.findByRole("treeitem", { name: /lib\.rs/ });
    expect(within(lib).getByTitle("Non suivi")).toHaveTextContent("U");
    expect(screen.getByRole("treeitem", { name: /main\.rs/ })).not.toHaveAttribute("data-git");
    expect(screen.getByRole("treeitem", { name: /^src$/ })).not.toHaveAttribute("data-git");
  });
});
