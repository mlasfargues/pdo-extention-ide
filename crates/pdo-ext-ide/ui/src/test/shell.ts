// The core's page shell, recorded: what the page set in its header, and the
// close guard it poses (`closeGuard.current`, `null` when none).
import type { ReactNode } from "react";
import { vi } from "vitest";
import type { CloseGuard, PageShell } from "../contract";

export function fakeShell() {
  const closeGuard: { current: CloseGuard | null } = { current: null };
  const header: { title: string | null; breadcrumb: string[]; actions: ReactNode } = { title: null, breadcrumb: [], actions: null };
  const shell: PageShell = {
    setTitle: vi.fn((title: string | null) => {
      header.title = title;
    }),
    setBreadcrumb: vi.fn((items: string[]) => {
      header.breadcrumb = items;
    }),
    setActions: vi.fn((node: ReactNode) => {
      header.actions = node;
    }),
    close: vi.fn(),
    setCloseGuard: vi.fn((guard: CloseGuard | null) => {
      closeGuard.current = guard;
    }),
  };
  return { shell, header, closeGuard };
}
