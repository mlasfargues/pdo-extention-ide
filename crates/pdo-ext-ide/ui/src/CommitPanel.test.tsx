import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import CommitPanel, { LOCKED_TEXT, type CommitPanelProps } from "./CommitPanel";
import { ApiError, type Committed } from "./api";
import { toasts } from "./test/extensionUi";

const FILES = [
  { path: "crates/pdo-ext-ide/src/lib.rs", status: "M" },
  { path: "crates/pdo-ext-ide/src/path_guard.rs", status: "A" },
  { path: "docs/legacy-notes.md", status: "D" },
  { path: "CONTEXT.md", status: "M" },
];

const committed = (paths: string[], message: string): Committed => ({
  sha: "abc1234def5678",
  short: "abc1234",
  branch: "pdo/run-r1",
  files: paths,
  message,
  author: { name: "Alice Martin", email: "alice@example.org" },
});

function panel(props: Partial<CommitPanelProps> = {}) {
  const all: CommitPanelProps = {
    files: FILES,
    dirty: new Set(),
    readOnlyReason: null,
    author: { name: "Alice Martin", email: "alice@example.org" },
    branch: "pdo/run-r1",
    onOpen: vi.fn(),
    onSaveAll: vi.fn(() => Promise.resolve()),
    commit: vi.fn((paths: string[], message: string) => Promise.resolve(committed(paths, message))),
    onCommitted: vi.fn(),
    ...props,
  };
  const view = render(<CommitPanel {...all} />);
  return { ...all, ...view };
}

const box = (path: string) => screen.getByRole("checkbox", { name: `Inclure ${path}` });
const submit = () => screen.getByRole("button", { name: /^Commit/ });

describe("the Commit panel", () => {
  it("lists the changed files, nothing checked, the button greyed with its reason", () => {
    panel();
    expect(screen.getByText("Modifications").nextSibling).toHaveTextContent("4");
    const rows = screen.getAllByRole("listitem");
    expect(rows.map((row) => row.getAttribute("data-path"))).toEqual(FILES.map((file) => file.path));
    expect(within(rows[0]).getByText("crates/pdo-ext-ide/src")).toBeInTheDocument();
    expect(within(rows[0]).getByTitle("Modifié")).toHaveTextContent("M");
    expect(within(rows[2]).getByRole("button", { name: "legacy-notes.md" })).toHaveClass("ide-commit__name--deleted");
    for (const file of FILES) expect(box(file.path)).not.toBeChecked();
    expect(submit()).toHaveTextContent("Commiter");
    expect(submit()).toHaveAttribute("aria-disabled", "true");
    expect(submit()).toHaveAttribute("title", "Cochez au moins un fichier");
    expect(screen.getByText("Auteur : Alice Martin")).toBeInTheDocument();
  });

  it("checks all with a mixed box, and needs a message", async () => {
    panel();
    const all = screen.getByRole("checkbox", { name: "Tout cocher" });
    await userEvent.click(box("CONTEXT.md"));
    expect(all).toHaveAttribute("aria-checked", "mixed");
    expect(submit()).toHaveTextContent("Commiter 1 fichier");
    expect(submit()).toHaveAttribute("title", "Saisissez un message");
    await userEvent.click(all);
    for (const file of FILES) expect(box(file.path)).toBeChecked();
    expect(submit()).toHaveTextContent("Commiter 4 fichiers");
    await userEvent.click(screen.getByRole("checkbox", { name: "Tout décocher" }));
    for (const file of FILES) expect(box(file.path)).not.toBeChecked();
  });

  it("commits the checked files alone, then clears the boxes and recalls the commit", async () => {
    const { commit, onCommitted } = panel();
    await userEvent.click(box("crates/pdo-ext-ide/src/lib.rs"));
    await userEvent.type(screen.getByRole("textbox", { name: "Message du commit" }), "Corrige le garde");
    expect(submit()).not.toHaveAttribute("aria-disabled");
    await userEvent.click(submit());
    expect(commit).toHaveBeenCalledWith(["crates/pdo-ext-ide/src/lib.rs"], "Corrige le garde");
    await waitFor(() => expect(onCommitted).toHaveBeenCalled());
    expect(toasts).toContainEqual({ text: "Commit abc1234 : 1 fichier sur pdo/run-r1", kind: "success", title: undefined });
    expect(box("crates/pdo-ext-ide/src/lib.rs")).not.toBeChecked();
    expect(screen.getByRole("textbox", { name: "Message du commit" })).toHaveValue("");
    expect(screen.getByLabelText("Dernier commit")).toHaveTextContent("abc1234Corrige le garde");
  });

  it("commits with Ctrl+Entrée", async () => {
    const { commit } = panel();
    await userEvent.click(box("CONTEXT.md"));
    await userEvent.type(screen.getByRole("textbox", { name: "Message du commit" }), "Doc{Control>}{Enter}{/Control}");
    expect(commit).toHaveBeenCalledWith(["CONTEXT.md"], "Doc");
  });

  it("warns when a checked file is not saved, and saves them all", async () => {
    const { onSaveAll } = panel({ dirty: new Set(["CONTEXT.md", "crates/pdo-ext-ide/src/lib.rs"]) });
    expect(screen.queryByText("Un fichier coché n'est pas enregistré")).toBeNull();
    await userEvent.click(box("CONTEXT.md"));
    expect(screen.getByText("Un fichier coché n'est pas enregistré")).toBeInTheDocument();
    expect(screen.getByText("Le commit prend la version du disque.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Tout enregistrer" }));
    expect(onSaveAll).toHaveBeenCalledWith(["CONTEXT.md"]);
  });

  it("says a locked repository, and tries again", async () => {
    const commit = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(409, "locked", "the index of the worktree is locked (index.lock)"))
      .mockImplementation((paths: string[], message: string) => Promise.resolve(committed(paths, message)));
    const { onCommitted } = panel({ commit });
    await userEvent.click(box("CONTEXT.md"));
    await userEvent.type(screen.getByRole("textbox", { name: "Message du commit" }), "m");
    await userEvent.click(submit());
    expect(await screen.findByText(LOCKED_TEXT)).toBeInTheDocument();
    expect(screen.getByText("Commit impossible")).toBeInTheDocument();
    expect(box("CONTEXT.md")).toBeChecked();
    await userEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(onCommitted).toHaveBeenCalled());
    expect(commit).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(LOCKED_TEXT)).toBeNull();
  });

  it("greys the boxes and the button for a Reader, with the reason", () => {
    const reason = "Lecture seule : vous pouvez lire ce Run, pas le modifier.";
    panel({ readOnlyReason: reason });
    expect(box("CONTEXT.md")).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Tout cocher" })).toBeDisabled();
    expect(submit()).toHaveAttribute("aria-disabled", "true");
    expect(submit()).toHaveAttribute("title", reason);
    expect(screen.getByRole("textbox", { name: "Message du commit" })).toBeDisabled();
  });

  it("opens a file by its name", async () => {
    const { onOpen } = panel();
    await userEvent.click(screen.getByRole("button", { name: "lib.rs" }));
    expect(onOpen).toHaveBeenCalledWith("crates/pdo-ext-ide/src/lib.rs");
  });

  it("says when nothing changed", () => {
    panel({ files: [] });
    expect(screen.getByText("Aucune modification")).toBeInTheDocument();
  });
});
