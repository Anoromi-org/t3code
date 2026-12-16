// oxlint-disable t3code/no-mock-soup-in-tests -- pre-existing fork test preserved across rebase
import "../index.css";

import type { ProjectScript, ResolvedKeybindingsConfig } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useEffect, useState } from "react";
import { render } from "../../test/render";

const { openInEditorSpy, requestGitActionSpy, runProjectScriptSpy } = vi.hoisted(() => ({
  openInEditorSpy: vi.fn(async () => ({ _tag: "Success", value: undefined })),
  requestGitActionSpy: vi.fn(),
  runProjectScriptSpy: vi.fn(),
}));

vi.mock("../remoteOpen", () => ({
  useRemoteOpenState: () => ({ mode: "local-exec" }),
  useRemoteCapableEditors: () => [],
  openRemoteEditorUrl: vi.fn(),
}));

vi.mock("../lib/sourceControlActions", () => ({
  useSourceControlActionRunning: () => false,
}));
vi.mock("../state/query", () => ({
  useEnvironmentQuery: () => ({
    data: {
      isRepo: true,
      hasPrimaryRemote: true,
      isDefaultRef: false,
      refName: "feature/project-actions",
      hasWorkingTreeChanges: true,
      workingTree: { files: [], insertions: 0, deletions: 0 },
      hasUpstream: true,
      aheadCount: 0,
      behindCount: 0,
      pr: null,
    },
    error: null,
    isPending: false,
    refresh: vi.fn(),
  }),
}));
vi.mock("../state/use-atom-command", () => ({
  useAtomCommand: () => openInEditorSpy,
}));
vi.mock("./chat/OpenInPicker", () => ({
  resolveOpenInOptions: () => [
    {
      label: "VS Code",
      value: "vscode",
      kind: "brand",
      Icon: (props: { className?: string }) => <span {...props}>E</span>,
    },
  ],
}));

import { isAnyCommandSurfaceOpen, isCommandSurfaceOpen } from "../commandSurface";
import { resolveShortcutCommand } from "../keybindings";
import { isEditableFocused } from "../lib/editableFocus";
import { ProjectActionsPanel } from "./ProjectActionsPanel";
import { ProjectActionsPanelControl } from "./ProjectActionsPanelControl";
import { resolveOpenProjectActionsShortcutDisposition } from "./ProjectActionsPanel.logic";

const KEYBINDINGS: ResolvedKeybindingsConfig = [
  {
    command: "projectActions.toggle",
    shortcut: {
      key: "p",
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      modKey: true,
    },
    whenAst: { type: "not", node: { type: "identifier", name: "terminalFocus" } },
  },
  {
    command: "navigation.back",
    shortcut: {
      key: "[",
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      modKey: true,
    },
    whenAst: { type: "not", node: { type: "identifier", name: "terminalFocus" } },
  },
  {
    command: "thread.undo",
    shortcut: {
      key: "z",
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      modKey: true,
    },
    whenAst: {
      type: "and",
      left: { type: "not", node: { type: "identifier", name: "terminalFocus" } },
      right: { type: "not", node: { type: "identifier", name: "editableFocus" } },
    },
  },
  {
    command: "editor.openFavorite",
    shortcut: {
      key: "o",
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      modKey: true,
    },
  },
];

const SCRIPT: ProjectScript = {
  id: "verify",
  name: "Verify project",
  command: "vp check",
  icon: "test",
  runOnWorktreeCreate: false,
  autoOpenPreview: false,
};

/**
 * The app-level handlers for `navigation.back` and `thread.undo` (AppSidebarLayout,
 * routes/_chat.tsx) listen in the bubble phase and bail while any command surface
 * is open. Mirrors that guard so the panel is checked against it.
 */
function GlobalHistoryShortcuts(props: {
  readonly onBack: () => void;
  readonly onUndo: () => void;
}) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isAnyCommandSurfaceOpen()) return;
      const command = resolveShortcutCommand(event, KEYBINDINGS, {
        platform: "Linux",
        context: { terminalFocus: false, editableFocus: isEditableFocused(event.target) },
      });
      if (command === "navigation.back") props.onBack();
      if (command === "thread.undo") props.onUndo();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [props]);
  return null;
}

function Harness(props: { readonly onFavoriteEditor?: () => void } = {}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isCommandSurfaceOpen("project-actions")) {
        const command = resolveShortcutCommand(event, KEYBINDINGS, {
          platform: "Linux",
          context: { terminalFocus: false, editableFocus: isEditableFocused(event.target) },
        });
        const disposition = resolveOpenProjectActionsShortcutDisposition(command);
        if (disposition !== "ignore") {
          event.preventDefault();
          event.stopPropagation();
          if (disposition === "close") setOpen(false);
        }
        return;
      }
      if (isAnyCommandSurfaceOpen()) return;
      if (
        resolveShortcutCommand(event, KEYBINDINGS, {
          platform: "Linux",
          context: { terminalFocus: false },
        }) !== "projectActions.toggle"
      ) {
        return;
      }
      event.preventDefault();
      setOpen(true);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);
  const { onFavoriteEditor } = props;
  useEffect(() => {
    if (!onFavoriteEditor) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        resolveShortcutCommand(event, KEYBINDINGS, { platform: "Linux" }) === "editor.openFavorite"
      ) {
        onFavoriteEditor();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onFavoriteEditor]);
  return (
    <>
      <button type="button">Workspace</button>
      <ProjectActionsPanel
        availableEditors={["vscode"]}
        environmentId={"environment-test" as never}
        gitCwd="/workspace/project"
        keybindings={KEYBINDINGS}
        onOpenChange={setOpen}
        onRequestGitAction={requestGitActionSpy}
        onRunProjectScript={runProjectScriptSpy}
        open={open}
        scripts={[SCRIPT]}
      />
    </>
  );
}

describe("ProjectActionsPanel", () => {
  it("opens with Mod+P, searches, and runs a configured action once", async () => {
    vi.clearAllMocks();
    await using _screen = await render(<Harness />, { router: false });
    await page.getByRole("button", { name: "Workspace" }).click();
    await userEvent.keyboard("{Control>}p{/Control}");
    await expect.element(page.getByRole("dialog", { name: "Project actions" })).toBeVisible();
    const input = page.getByRole("combobox", { name: "Search project actions" });
    await expect.element(input).toHaveFocus();
    await input.fill("verify");
    await userEvent.keyboard("{Enter}");
    expect(runProjectScriptSpy).toHaveBeenCalledTimes(1);
    expect(runProjectScriptSpy).toHaveBeenCalledWith(SCRIPT);
  });

  it("routes commit through the existing Git action request flow", async () => {
    vi.clearAllMocks();
    await using _screen = await render(<Harness />, { router: false });
    await userEvent.keyboard("{Control>}p{/Control}");
    const input = page.getByRole("combobox", { name: "Search project actions" });
    await input.fill("commit");
    await page.getByRole("option", { name: /^Commit feature\/project-actions$/ }).click();
    expect(requestGitActionSpy).toHaveBeenCalledWith("commit");
    await expect
      .element(page.getByRole("dialog", { name: "Project actions" }))
      .not.toBeInTheDocument();
  });

  it("opens the selected editor and restores focus after Escape", async () => {
    vi.clearAllMocks();
    await using _screen = await render(<Harness />, { router: false });
    const workspace = page.getByRole("button", { name: "Workspace" });
    await workspace.click();
    await userEvent.keyboard("{Control>}p{/Control}");
    const input = page.getByRole("combobox", { name: "Search project actions" });
    await input.fill("VS Code");
    await page.getByRole("option", { name: /Open in VS Code/ }).click();
    expect(openInEditorSpy).toHaveBeenCalledWith({
      environmentId: "environment-test",
      input: { cwd: "/workspace/project", editor: "vscode" },
    });

    await workspace.click();
    await userEvent.keyboard("{Control>}p{/Control}");
    await userEvent.keyboard("{Escape}");
    await expect.element(workspace).toHaveFocus();
  });

  it("does not stack over another command surface", async () => {
    vi.clearAllMocks();
    await using _screen = await render(
      <>
        <div data-command-surface="command-palette" />
        <Harness />
      </>,
      { router: false },
    );
    await userEvent.keyboard("{Control>}p{/Control}");
    await expect
      .element(page.getByRole("dialog", { name: "Project actions" }))
      .not.toBeInTheDocument();
  });

  it("blocks unrelated global shortcuts while the panel is open", async () => {
    const onFavoriteEditor = vi.fn();
    vi.clearAllMocks();
    await using _screen = await render(<Harness onFavoriteEditor={onFavoriteEditor} />, {
      router: false,
    });
    await userEvent.keyboard("{Control>}p{/Control}");
    await expect.element(page.getByRole("dialog", { name: "Project actions" })).toBeVisible();
    await userEvent.keyboard("{Control>}o{/Control}");
    expect(onFavoriteEditor).not.toHaveBeenCalled();
    await expect.element(page.getByRole("dialog", { name: "Project actions" })).toBeVisible();
  });

  it("keeps back navigation and thread undo behind the open panel", async () => {
    const onBack = vi.fn();
    const onUndo = vi.fn();
    vi.clearAllMocks();
    await using _screen = await render(
      <>
        <GlobalHistoryShortcuts onBack={onBack} onUndo={onUndo} />
        <Harness />
      </>,
      { router: false },
    );
    const workspace = page.getByRole("button", { name: "Workspace" });
    await workspace.click();
    // Both reach the app while no command surface is open.
    await userEvent.keyboard("{Control>}[[{/Control}");
    await userEvent.keyboard("{Control>}z{/Control}");
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onUndo).toHaveBeenCalledTimes(1);
    onBack.mockClear();
    onUndo.mockClear();

    await userEvent.keyboard("{Control>}p{/Control}");
    const input = page.getByRole("combobox", { name: "Search project actions" });
    await expect.element(input).toHaveFocus();
    await userEvent.keyboard("{Control>}[[{/Control}");
    await userEvent.keyboard("{Control>}z{/Control}");
    expect(onBack).not.toHaveBeenCalled();
    expect(onUndo).not.toHaveBeenCalled();
    await expect.element(page.getByRole("dialog", { name: "Project actions" })).toBeVisible();

    // Mod+Z stays native text undo inside the search field.
    await userEvent.type(input, "verify");
    await expect.element(input).toHaveValue("verify");
    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.element(input).not.toHaveValue("verify");
    expect(onUndo).not.toHaveBeenCalled();
  });

  it("respects terminal focus when opening from ProjectActionsPanelControl", async () => {
    vi.clearAllMocks();
    await using _screen = await render(
      <>
        <div data-terminal-owner="drawer">
          <button type="button">Terminal</button>
        </div>
        <button type="button">Workspace</button>
        <ProjectActionsPanelControl
          availableEditors={["vscode"]}
          environmentId={"environment-test" as never}
          gitCwd="/workspace/project"
          keybindings={KEYBINDINGS}
          onRequestGitAction={requestGitActionSpy}
          onRunProjectScript={runProjectScriptSpy}
          scripts={[SCRIPT]}
        />
      </>,
      { router: false },
    );

    await page.getByRole("button", { name: "Terminal" }).click();
    await userEvent.keyboard("{Control>}p{/Control}");
    await expect
      .element(page.getByRole("dialog", { name: "Project actions" }))
      .not.toBeInTheDocument();

    await page.getByRole("button", { name: "Workspace" }).click();
    await userEvent.keyboard("{Control>}p{/Control}");
    await expect.element(page.getByRole("dialog", { name: "Project actions" })).toBeVisible();
  });
});
