import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import SearchPanel from "./SearchPanel";
import { FakeApi } from "./test/fakeApi";

const WORKTREE = {
  "src/lib.rs": { content: "pub fn answer() -> u32 {\n    let needle = Needle::new();\n}\n" },
  "docs/notes.md": { content: "# Notes\n\nA needle here.\n" },
  "assets/logo.png": { binary: true },
  "node_modules/dep/index.js": { content: "needle\n" },
};

function panel(api = new FakeApi(WORKTREE, ["node_modules"])) {
  const onOpen = vi.fn();
  render(<SearchPanel search={(query, options) => api.search("r", query, options)} onOpen={onOpen} />);
  return { api, onOpen };
}

const field = () => screen.getByRole("searchbox", { name: "Rechercher dans les fichiers" });

describe("the Recherche panel", () => {
  it("waits for 2 characters", async () => {
    const { api } = panel();
    expect(screen.getByTestId("empty-state")).toHaveTextContent("Tapez au moins 2 caractères");
    await userEvent.type(field(), "n");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(api.calls).toEqual([]);
    expect(screen.getByTestId("empty-state")).toHaveTextContent("Tapez au moins 2 caractères");
  });

  it("groups the lines by file, their occurrences highlighted, and opens one on click", async () => {
    const { onOpen } = panel();
    await userEvent.type(field(), "needle");
    expect(await screen.findByText("2 résultats dans 2 fichiers · fichiers ignorés exclus")).toBeInTheDocument();
    const groups = within(screen.getByRole("list", { name: "Résultats de la recherche" }));
    const lines = groups.getAllByRole("button");
    expect(lines.map((line) => line.getAttribute("aria-label"))).toEqual(["docs/notes.md, ligne 3", "src/lib.rs, ligne 2"]);
    expect(lines[1]).toHaveTextContent(/^2\s*let needle = Needle::new\(\);$/);
    expect([...lines[1].querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual(["needle", "Needle"]);
    expect(screen.getAllByLabelText("1 résultat").map((count) => count.textContent)).toEqual(["1", "1"]);

    await userEvent.click(lines[1]);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ path: "src/lib.rs", line: 2, column: 9, length: 6 }));
  });

  it("respects the case and reads a regular expression on demand", async () => {
    const { api } = panel();
    await userEvent.type(field(), "Needle");
    await screen.findByText(/2 résultats/);
    await userEvent.click(screen.getByRole("button", { name: "Respecter la casse" }));
    expect(screen.getByRole("button", { name: "Respecter la casse" })).toHaveAttribute("aria-pressed", "true");
    expect(await screen.findByText("1 résultat dans 1 fichier · fichiers ignorés exclus")).toBeInTheDocument();

    await userEvent.clear(field());
    await userEvent.type(field(), "fn \\w+\\(");
    await userEvent.click(screen.getByRole("button", { name: "Expression régulière" }));
    expect(await screen.findByText("1 résultat dans 1 fichier · fichiers ignorés exclus")).toBeInTheDocument();
    expect(api.calls.at(-1)).toBe("search fn \\w+\\( case regex");
  });

  it("says when nothing matches, and when the pattern is invalid", async () => {
    panel();
    await userEvent.type(field(), "absent");
    expect(await screen.findByText("Aucun résultat")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Expression régulière" }));
    await userEvent.clear(field());
    await userEvent.type(field(), "(oops");
    const banner = await screen.findByRole("status");
    expect(banner).toHaveTextContent("Expression régulière invalide");
    expect(field()).toHaveAttribute("aria-invalid", "true");
  });

  it("says only the first results are shown past the cap", async () => {
    const api = new FakeApi({ "src/many.txt": { content: "hit\n".repeat(30) } });
    api.textLimit = 20;
    panel(api);
    await userEvent.type(field(), "hit");
    expect(await screen.findByText("20 résultats dans 1 fichier · fichiers ignorés exclus")).toBeInTheDocument();
    const banner = screen.getAllByRole("status").find((element) => element.dataset.tone === "skipped");
    expect(banner).toHaveTextContent("Seuls les 20 premiers résultats sont montrés : précisez la recherche");
  });
});
