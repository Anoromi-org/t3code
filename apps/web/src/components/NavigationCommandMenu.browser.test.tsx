// oxlint-disable t3code/no-mock-soup-in-tests -- pre-existing fork test preserved across rebase
import "../index.css";

import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";

const state = vi.hoisted(() => ({
  navigate: vi.fn(async () => undefined),
  newThread: vi.fn(async () => undefined),
  projects: [] as EnvironmentProject[],
  threads: [] as EnvironmentThreadShell[],
}));

vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: (() => state.navigate) as never,
}));
vi.mock(import("../keybindings"), async (original) => ({
  ...(await original()),
  resolveShortcutCommand: ((event: KeyboardEvent) =>
    event.ctrlKey && event.key.toLowerCase() === "e" ? "navigation.commandMenu" : null) as never,
}));
vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => state.projects) as never,
  useThreadShells: (() => state.threads) as never,
  useVisibleThreadShells: (() => state.threads) as never,
}));
vi.mock(import("../hooks/useHandleNewThread"), async (original) => ({
  ...(await original()),
  useNewThreadHandler: (() => state.newThread) as never,
}));
vi.mock(import("../hooks/useThreadRouteTarget"), async (original) => ({
  ...(await original()),
  useThreadRouteRef: (() => null) as never,
}));

import { NAVIGATION_COMMAND_SCOPE_STORAGE_KEY } from "./NavigationCommandMenu.logic";
import { NavigationCommandMenuControl } from "./NavigationCommandMenuControl";

const project = {
  id: "project-nav",
  environmentId: "environment-nav",
  title: "Navigation project",
  workspaceRoot: "/workspace/navigation",
  createdAt: "2026-07-10T00:00:00.000Z",
  updatedAt: "2026-07-10T00:00:00.000Z",
} as EnvironmentProject;

const thread = (
  id: string,
  title: string,
  updatedAt: string,
  extra: Partial<EnvironmentThreadShell> = {},
) =>
  ({
    id,
    environmentId: project.environmentId,
    projectId: project.id,
    title,
    branch: null,
    worktreePath: null,
    createdAt: "2026-07-10T00:00:00.000Z",
    updatedAt,
    latestUserMessageAt: null,
    archivedAt: null,
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    ...extra,
  }) as EnvironmentThreadShell;

const botConfig: NonNullable<EnvironmentThreadShell["bot"]> = {
  instructions: "Coordinate tasks",
  subscription: { kind: "none" },
  watchedThreadIds: [],
  ignoredThreadIds: [],
};

const botThread = (id: string, title: string, updatedAt: string) =>
  ({
    ...thread(id, title, updatedAt),
    bot: botConfig,
  }) as EnvironmentThreadShell;

const press = (key: string, init: KeyboardEventInit = {}, target: EventTarget = window) =>
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
    );
  });
const menu = () => document.querySelector('[data-command-surface="navigation"]');
const input = () => document.querySelector<HTMLInputElement>('[role="combobox"]')!;
const scopeOption = (scope: "threads" | "bots") =>
  document.querySelector<HTMLButtonElement>(`[data-scope-option="${scope}"]`)!;
const setQueryValue = (value: string) =>
  act(() => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setValue.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
// Closing plays the dialog's exit transition before the popup unmounts.
const waitForMenuClosed = () => vi.waitFor(() => expect(menu()).toBeNull());
const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];

async function renderMenu(options?: {
  readonly keepStoredScope?: boolean;
  readonly threads?: EnvironmentThreadShell[];
}) {
  vi.clearAllMocks();
  if (!options?.keepStoredScope) {
    window.localStorage.removeItem(NAVIGATION_COMMAND_SCOPE_STORAGE_KEY);
  }
  state.projects = [project];
  state.threads = options?.threads ?? [
    thread("thread-older", "Older thread", "2026-07-11T00:00:00.000Z"),
    thread("thread-newer", "Fix command hotkeys", "2026-07-12T00:00:00.000Z"),
    botThread("bot-older", "Bonsai bot", "2026-07-11T12:00:00.000Z"),
    botThread("bot-newer", "T3code bot", "2026-07-12T12:00:00.000Z"),
  ];
  return render(<NavigationCommandMenuControl />, { router: false });
}

describe("navigation command menu", () => {
  it("toggles with Ctrl+E, including from its own search input", async () => {
    await using _screen = await renderMenu();
    expect(menu()).toBeNull();
    await press("e", { ctrlKey: true });
    expect(menu()).not.toBeNull();
    expect(document.activeElement).toBe(input());

    await press("e", { ctrlKey: true }, input());
    await waitForMenuClosed();
  });

  it("opens the highlighted recent thread with the arrow keys and Enter", async () => {
    await using _screen = await renderMenu();
    await press("e", { ctrlKey: true });
    expect(options().map((option) => option.textContent)).toEqual([
      expect.stringContaining("Fix command hotkeys"),
      expect.stringContaining("Older thread"),
    ]);
    await press("ArrowDown", {}, input());
    await press("Enter", {}, input());

    expect(state.navigate).toHaveBeenCalledOnce();
    expect(state.navigate).toHaveBeenCalledWith({
      to: "/$environmentId/$threadId",
      params: { environmentId: "environment-nav", threadId: "thread-older" },
    });
    await waitForMenuClosed();
  });

  it("ignores Enter while an IME composition is active", async () => {
    await using _screen = await renderMenu();
    await press("e", { ctrlKey: true });
    await press("Enter", { isComposing: true }, input());
    expect(state.navigate).not.toHaveBeenCalled();
    expect(menu()).not.toBeNull();
  });

  it("starts a new thread for a searched project without a draft", async () => {
    await using _screen = await renderMenu();
    await press("e", { ctrlKey: true });
    await act(() => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setValue.call(input(), "Navigation project");
      input().dispatchEvent(new Event("input", { bubbles: true }));
    });
    const projectOption = options().find((option) =>
      option.textContent?.includes("/workspace/navigation"),
    );
    expect(projectOption?.textContent).toContain("New thread");
    await act(() => projectOption!.click());

    expect(state.newThread).toHaveBeenCalledWith({
      environmentId: "environment-nav",
      projectId: "project-nav",
    });
  });

  it("does not open over another command surface and keeps keys from global handlers", async () => {
    await using _screen = await renderMenu();
    const palette = document.createElement("div");
    palette.dataset.commandSurface = "command-palette";
    document.body.append(palette);
    await press("e", { ctrlKey: true });
    expect(menu()).toBeNull();
    palette.remove();

    await press("e", { ctrlKey: true });
    const globalHandler = vi.fn();
    window.addEventListener("keydown", globalHandler);
    await press("ArrowDown", {}, input());
    window.removeEventListener("keydown", globalHandler);
    expect(globalHandler).not.toHaveBeenCalled();

    await press("Escape", {}, input());
    await waitForMenuClosed();
  });

  it("switches between Threads and Bots with ArrowLeft/ArrowRight and respects caret bounds", async () => {
    await using _screen = await renderMenu();
    await press("e", { ctrlKey: true });

    expect(scopeOption("threads").getAttribute("aria-checked")).toBe("true");
    expect(input().placeholder).toBe("Search threads and projects");
    expect(options().map((option) => option.textContent)).toEqual([
      expect.stringContaining("Fix command hotkeys"),
      expect.stringContaining("Older thread"),
    ]);

    await press("ArrowDown", {}, input());
    expect(options()[1]?.getAttribute("data-highlighted")).toBe("true");

    await press("ArrowRight", {}, input());
    expect(scopeOption("bots").getAttribute("aria-checked")).toBe("true");
    expect(input().placeholder).toBe("Search bots");
    expect(options().map((option) => option.textContent)).toEqual([
      expect.stringContaining("T3code bot"),
      expect.stringContaining("Bonsai bot"),
    ]);
    expect(options()[0]?.getAttribute("data-highlighted")).toBe("true");

    await press("ArrowLeft", {}, input());
    expect(scopeOption("threads").getAttribute("aria-checked")).toBe("true");

    await setQueryValue("bot");
    input().setSelectionRange(1, 1);
    await press("ArrowRight", {}, input());
    expect(scopeOption("threads").getAttribute("aria-checked")).toBe("true");

    input().setSelectionRange(3, 3);
    await press("ArrowRight", {}, input());
    expect(scopeOption("bots").getAttribute("aria-checked")).toBe("true");

    input().setSelectionRange(1, 1);
    await press("ArrowLeft", {}, input());
    expect(scopeOption("bots").getAttribute("aria-checked")).toBe("true");

    input().setSelectionRange(0, 0);
    await press("ArrowLeft", {}, input());
    expect(scopeOption("threads").getAttribute("aria-checked")).toBe("true");
  });

  it("keeps focus in the search input when clicking a scope segment and opens the selected bot on Enter", async () => {
    await using _screen = await renderMenu();
    await press("e", { ctrlKey: true });

    await act(() => scopeOption("bots").click());
    expect(scopeOption("bots").getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(input());

    await press("ArrowDown", {}, input());
    await press("Enter", {}, input());

    expect(state.navigate).toHaveBeenCalledOnce();
    expect(state.navigate).toHaveBeenCalledWith({
      to: "/$environmentId/$threadId",
      params: { environmentId: "environment-nav", threadId: "bot-older" },
    });
    await waitForMenuClosed();
  });

  it("remembers the last selected scope across close/reopen and unmount/remount", async () => {
    {
      await using _first = await renderMenu();
      await press("e", { ctrlKey: true });
      await press("ArrowRight", {}, input());
      expect(scopeOption("bots").getAttribute("aria-checked")).toBe("true");

      await press("Escape", {}, input());
      await waitForMenuClosed();

      await press("e", { ctrlKey: true });
      expect(scopeOption("bots").getAttribute("aria-checked")).toBe("true");
    }

    await using _second = await renderMenu({ keepStoredScope: true });
    await press("e", { ctrlKey: true });
    expect(scopeOption("bots").getAttribute("aria-checked")).toBe("true");
    expect(options().map((option) => option.textContent)).toEqual([
      expect.stringContaining("T3code bot"),
      expect.stringContaining("Bonsai bot"),
    ]);
  });

  it("shows bot-specific empty states when no bots exist or match", async () => {
    await using _screen = await renderMenu({
      threads: [thread("thread-only", "Regular thread", "2026-07-12T00:00:00.000Z")],
    });
    await press("e", { ctrlKey: true });
    await press("ArrowRight", {}, input());
    expect(menu()?.textContent).toContain("No bots.");

    await setQueryValue("missing");
    expect(menu()?.textContent).toContain("No matching bots.");
  });
});
