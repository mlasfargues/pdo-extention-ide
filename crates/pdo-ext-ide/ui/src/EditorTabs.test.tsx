import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import EditorTabs from "./EditorTabs";

function tabs(active = "src/lib.rs") {
  const onSelect = vi.fn();
  const onClose = vi.fn();
  render(
    <EditorTabs
      tabs={[{ path: "src/lib.rs" }, { path: "ui/src/IdePage.tsx" }, { path: "node_modules/x/index.js", ignored: true }]}
      active={active}
      onSelect={onSelect}
      onClose={onClose}
    />,
  );
  return { onSelect, onClose };
}

describe("the editor's tabs", () => {
  it("shows each open file by its name, the active one selected", () => {
    tabs();
    const all = screen.getAllByRole("tab");
    expect(all.map((tab) => tab.textContent)).toEqual(["lib.rs", "IdePage.tsx", "index.js"]);
    expect(all[0]).toHaveAttribute("aria-selected", "true");
    expect(all[0]).toHaveClass("ide-tab--active");
    expect(all[1]).toHaveAttribute("aria-selected", "false");
    expect(all[1]).toHaveAttribute("title", "ui/src/IdePage.tsx");
    expect(screen.getByLabelText("Ignoré, lecture seule")).toBeInTheDocument();
  });

  it("selects on click, closes on ✕ and on a middle click", async () => {
    const { onSelect, onClose } = tabs();
    await userEvent.click(screen.getAllByRole("tab")[1]);
    expect(onSelect).toHaveBeenCalledWith("ui/src/IdePage.tsx");
    await userEvent.click(screen.getByRole("button", { name: "Fermer lib.rs" }));
    expect(onClose).toHaveBeenCalledWith("src/lib.rs");
    expect(onSelect).toHaveBeenCalledTimes(1);
    fireEvent(screen.getAllByRole("tab")[2], new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    expect(onClose).toHaveBeenLastCalledWith("node_modules/x/index.js");
  });

  it("shows a dot in place of the ✕ of a tab modified and not saved", () => {
    render(<EditorTabs tabs={[{ path: "src/lib.rs", dirty: true }, { path: "src/main.rs" }]} active="src/main.rs" onSelect={vi.fn()} onClose={vi.fn()} />);
    const [dirty, clean] = screen.getAllByRole("tab");
    expect(dirty).toHaveAttribute("data-dirty", "true");
    expect(dirty).toHaveClass("ide-tab--dirty");
    expect(screen.getByLabelText("Non enregistré")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Fermer lib.rs" })).toHaveAttribute("title", "lib.rs : non enregistré. Fermer (Ctrl+W)");
    expect(clean).not.toHaveAttribute("data-dirty");
  });

  it("renders nothing without a tab", () => {
    const { container } = render(<EditorTabs tabs={[]} active={null} onSelect={vi.fn()} onClose={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});
