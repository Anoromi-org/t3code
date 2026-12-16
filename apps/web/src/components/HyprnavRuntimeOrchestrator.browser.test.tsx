// oxlint-disable t3code/no-mock-soup-in-tests -- pre-existing fork test preserved across rebase
import type { DesktopBridge } from "@t3tools/contracts";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { render, stubGlobal } from "../../test/render";

const state = vi.hoisted(() => ({
  primaryEnvironmentId: "55d399e3-b31f-4111-b7dd-09ff93d9bb77",
  sync: vi.fn(),
}));

const projectId = ProjectId.make("project-1");
const firstThreadId = ThreadId.make("thread-1");
const secondThreadId = ThreadId.make("thread-2");
const project = {
  environmentId: EnvironmentId.make(state.primaryEnvironmentId),
  id: projectId,
  workspaceRoot: "/repo",
  hyprnav: null,
};
const threads = new Map([
  [
    firstThreadId,
    {
      environmentId: EnvironmentId.make(state.primaryEnvironmentId),
      id: firstThreadId,
      projectId,
      title: "First thread",
      worktreePath: "/repo/worktrees/first",
    },
  ],
  [
    secondThreadId,
    {
      environmentId: EnvironmentId.make(state.primaryEnvironmentId),
      id: secondThreadId,
      projectId,
      title: "Second thread",
      worktreePath: "/repo/worktrees/second",
    },
  ],
]);

vi.mock("@effect/atom-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@effect/atom-react")>()),
  useAtomValue: () => [],
}));
vi.mock("../editorPreferences", () => ({
  resolveAndPersistPreferredEditor: () => null,
  usePreferredEditor: () => [null, () => undefined],
}));
vi.mock("../env", () => ({ isElectron: true }));
vi.mock("../hooks/useSettings", () => ({
  useClientSettings: (select: (settings: unknown) => unknown) =>
    select({
      defaultProjectHyprnavSettings: { bindings: [] },
      sidebarProjectGroupingMode: "repository",
      sidebarProjectGroupingOverrides: {},
      hyprnavBrowserSlots: [],
      hyprnavPublishLock: true,
    }),
}));
vi.mock("../state/environments", () => ({
  usePrimaryEnvironmentId: () => EnvironmentId.make(state.primaryEnvironmentId),
}));
vi.mock("../state/entities", () => ({
  useProject: () => project,
  useProjects: () => [project],
  useThreadShell: (ref: { readonly threadId: string }) =>
    threads.get(ref.threadId as never) ?? null,
}));
vi.mock("../state/server", () => ({ primaryServerAvailableEditorsAtom: {} }));
vi.mock("./ui/toast", () => ({ toastManager: { add: vi.fn() } }));

import { hyprnavPublicationHistory } from "../hyprnavRuntime";
import { HyprnavRuntimeOrchestrator } from "./HyprnavRuntimeOrchestrator";

function stubDesktopBridge(): Disposable {
  state.sync.mockReset();
  state.sync.mockResolvedValue({ status: "ok", message: null, appliedScopes: ["thread"] });
  hyprnavPublicationHistory.clear();
  window.localStorage.clear();
  const bridge = stubGlobal("desktopBridge", {
    syncHyprnavEnvironment: state.sync,
  } as unknown as DesktopBridge);
  return {
    [Symbol.dispose]() {
      bridge[Symbol.dispose]();
      hyprnavPublicationHistory.clear();
      window.localStorage.clear();
    },
  };
}

describe("HyprnavRuntimeOrchestrator", () => {
  it("publishes and locks the final UUID-scoped thread after rerendering", async () => {
    using _bridge = stubDesktopBridge();
    const environmentId = EnvironmentId.make(state.primaryEnvironmentId);
    await using screen = await render(
      <HyprnavRuntimeOrchestrator threadRef={{ environmentId, threadId: firstThreadId }} />,
      { router: false },
    );
    await vi.waitFor(() => expect(state.sync).toHaveBeenCalledTimes(1));

    await screen.rerender(
      <HyprnavRuntimeOrchestrator threadRef={{ environmentId, threadId: secondThreadId }} />,
    );
    await vi.waitFor(() => expect(state.sync).toHaveBeenCalledTimes(2));

    expect(state.sync.mock.calls.at(-1)?.[0]).toMatchObject({
      threadId: secondThreadId,
      worktreePath: "/repo/worktrees/second",
      lock: true,
    });
  });
});
