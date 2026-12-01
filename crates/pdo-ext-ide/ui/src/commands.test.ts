import { describe, expect, it, vi } from "vitest";
import { openIde } from "./commands";
import type { CommandContext } from "./contract";

const context = (run: string | null): CommandContext => ({
  location: "run/toolbar",
  run: run ? { id: run, name: "Demo", pipeline: "implement", status: "completed", attributes: {} } : null,
  project: null,
  extension: { id: "ide", name: "IDE lite" },
  contribution: "open",
});

describe("the Run toolbar's button", () => {
  it("opens the IDE lite of the Run on the canvas by its deep link", () => {
    const host = { notify: vi.fn(), open: vi.fn() };
    openIde(context("20261130-150502-9977bab"), host);
    expect(host.open).toHaveBeenCalledWith("#/ext/ide/topbar/end/20261130-150502-9977bab");
    expect(host.notify).not.toHaveBeenCalled();
  });

  it("says so without a Run", () => {
    const host = { notify: vi.fn(), open: vi.fn() };
    openIde(context(null), host);
    expect(host.open).not.toHaveBeenCalled();
    expect(host.notify).toHaveBeenCalledWith(expect.any(String), "error");
  });
});
