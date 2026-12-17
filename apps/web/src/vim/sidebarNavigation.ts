export interface SidebarVimRow {
  readonly key: string;
  readonly element: HTMLElement;
  readonly isThread: boolean;
  readonly isCurrent: boolean;
}

function isSidebarElementVisible(element: HTMLElement): boolean {
  if (!element.isConnected) return false;
  if (
    element.closest(
      '[hidden], [inert], [aria-hidden="true"], [data-slot="sidebar"][data-state="collapsed"]',
    )
  ) {
    return false;
  }
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

export function findAppSidebarElement(doc: Document = document): HTMLElement | null {
  const sidebar = doc.querySelector<HTMLElement>("[data-app-sidebar]");
  if (!sidebar || !isSidebarElementVisible(sidebar)) return null;
  return sidebar;
}

export function discoverSidebarRows(doc: Document = document): SidebarVimRow[] {
  const sidebar = findAppSidebarElement(doc);
  if (!sidebar) return [];
  const elements = Array.from(sidebar.querySelectorAll<HTMLElement>("[data-sidebar-row]")).filter(
    isSidebarElementVisible,
  );
  return elements.map((element) => {
    const key = element.dataset.sidebarRow ?? "";
    const isThread =
      element.closest("[data-thread-item]") !== null ||
      key.startsWith("draft:") ||
      element.dataset.testid?.startsWith("sidebar-row-") === true;
    const isCurrent = element.getAttribute("aria-current") === "page";
    return { key, element, isThread, isCurrent };
  });
}

export function clearSidebarVimCursor(doc: Document = document): void {
  for (const node of doc.querySelectorAll<HTMLElement>("[data-vim-sidebar-cursor]")) {
    node.removeAttribute("data-vim-sidebar-cursor");
  }
}

export function paintSidebarVimCursor(
  row: SidebarVimRow | null,
  doc: Document = document,
  scroll = true,
): void {
  clearSidebarVimCursor(doc);
  if (!row) return;
  row.element.setAttribute("data-vim-sidebar-cursor", "true");
  if (scroll) {
    row.element.scrollIntoView({ block: "nearest", behavior: "auto" });
  }
}

export function focusSidebarSearchInput(doc: Document = document): boolean {
  const sidebar = findAppSidebarElement(doc);
  if (!sidebar) return false;
  const input = sidebar.querySelector<HTMLInputElement>(
    'input[type="search"], input[role="combobox"]',
  );
  if (!input || !isSidebarElementVisible(input)) return false;
  input.focus();
  input.select();
  return true;
}
