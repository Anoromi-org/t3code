import { describe, expect, it } from "vite-plus/test";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";

import {
  deriveThreadRelationshipGraph,
  immediateThreadRelationships,
  resolveMergeBackTargetThreadId,
  resolveThreadShellLiveStatus,
  selectLatestSubagentsByChildThread,
  threadRelationshipRowStatus,
} from "./threadRelationships.ts";

describe("thread relationships", () => {
  it.each([["running", "completed"]])(
    "keeps parent %s independent of child %s",
    (parentStatus, childStatus) => {
      const parent = ThreadId.make("parent");
      const child = ThreadId.make("child");
      const graph = deriveThreadRelationshipGraph({
        threads: [
          {
            id: parent,
            activityRunStatus: parentStatus,
            status: "cancelled",
            lineage: { parentThreadId: null },
          },
          {
            id: child,
            activityRunStatus: childStatus,
            lineage: { parentThreadId: parent, relationshipToParent: "fork" },
          },
        ] as never,
        projection: null,
      });
      expect(
        threadRelationshipRowStatus(graph, immediateThreadRelationships(graph, child)[0]!),
      ).toBe(parentStatus);
      expect(
        threadRelationshipRowStatus(graph, immediateThreadRelationships(graph, parent)[0]!),
      ).toBe(childStatus);
    },
  );

  it.each(["fork", "subagent"] as const)(
    "keeps the parent edge of an opened %s omitted from the shell",
    (relationshipToParent) => {
      const parent = ThreadId.make("parent");
      const child = ThreadId.make("omitted-child");
      const projection = {
        thread: {
          id: child,
          forkedFrom:
            relationshipToParent === "fork"
              ? { type: "run", threadId: parent, runId: "source-run" }
              : null,
          lineage: { rootThreadId: parent, parentThreadId: parent, relationshipToParent },
        },
        subagents: [],
        contextTransfers: [],
      } as never;
      const graph = deriveThreadRelationshipGraph({ threads: [], projection });
      expect(immediateThreadRelationships(graph, child)).toEqual([
        expect.objectContaining({
          threadId: parent,
          edge: expect.objectContaining({
            sourceThreadId: parent,
            targetThreadId: child,
            kind: relationshipToParent,
          }),
        }),
      ]);
      expect(resolveMergeBackTargetThreadId(projection)).toBe(
        relationshipToParent === "fork" ? parent : null,
      );
    },
  );

  it("combines subagent and transfer edges with archived shell state", () => {
    const parent = ThreadId.make("thread-parent");
    const child = ThreadId.make("thread-child");
    const transferTarget = ThreadId.make("thread-transfer");
    const graph = deriveThreadRelationshipGraph({
      threads: [
        {
          id: parent,
          title: "Parent",
          status: "completed",
          archivedAt: null,
          forkedFrom: null,
          lineage: { rootThreadId: parent, parentThreadId: null, relationshipToParent: null },
        },
        {
          id: child,
          title: "Subagent",
          status: "completed",
          archivedAt: "2026-06-24T00:00:00.000Z",
          forkedFrom: null,
          lineage: {
            rootThreadId: parent,
            parentThreadId: parent,
            relationshipToParent: "subagent",
          },
        },
      ] as never,
      projection: {
        thread: { id: parent },
        subagents: [{ childThreadId: child, status: "completed" }],
        contextTransfers: [
          {
            sourceThreadId: child,
            targetThreadId: transferTarget,
            status: "completed",
          },
        ],
      } as never,
    });

    expect(graph.nodes.get(child)?.thread?.archivedAt).not.toBeNull();
    expect(graph.nodes.get(transferTarget)?.missing).toBe(true);
    expect(graph.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceThreadId: parent,
          targetThreadId: child,
          kind: "subagent",
        }),
        expect.objectContaining({
          sourceThreadId: child,
          targetThreadId: transferTarget,
          kind: "transfer",
        }),
      ]),
    );
  });

  it("resolves merge-back only for forks and prefers the recorded fork source", () => {
    const source = ThreadId.make("thread-source");
    const fallbackParent = ThreadId.make("thread-parent");
    const fork = ThreadId.make("thread-fork");

    expect(
      resolveMergeBackTargetThreadId({
        thread: {
          id: fork,
          forkedFrom: { type: "run", threadId: source, runId: "run-source" },
          lineage: {
            rootThreadId: source,
            parentThreadId: fallbackParent,
            relationshipToParent: "fork",
          },
        },
      } as never),
    ).toBe(source);
    expect(
      resolveMergeBackTargetThreadId({
        thread: {
          id: fork,
          forkedFrom: null,
          lineage: {
            rootThreadId: source,
            parentThreadId: fallbackParent,
            relationshipToParent: "fork",
          },
        },
      } as never),
    ).toBe(fallbackParent);
    expect(
      resolveMergeBackTargetThreadId({
        thread: {
          id: fork,
          forkedFrom: null,
          lineage: {
            rootThreadId: source,
            parentThreadId: fallbackParent,
            relationshipToParent: "subagent",
          },
        },
      } as never),
    ).toBeNull();
  });
});

const current = ThreadId.make("thread-current");

describe("web thread lineage ordering", () => {
  it("prefers a newer pending follow-up over a completed task, but keeps a running task over a queued follow-up stamped later", () => {
    const childA = ThreadId.make("thread-child-followup");
    const childB = ThreadId.make("thread-child-running");
    const earlier = DateTime.makeUnsafe("2026-06-01T10:00:00.000Z");
    const later = DateTime.makeUnsafe("2026-06-01T10:05:00.000Z");

    const selected = selectLatestSubagentsByChildThread([
      {
        id: "pending-after-completed",
        childThreadId: childA,
        status: "pending",
        startedAt: null,
        updatedAt: later,
      },
      {
        id: "completed-older",
        childThreadId: childA,
        status: "completed",
        startedAt: earlier,
        updatedAt: earlier,
      },
      {
        id: "queued-behind-running",
        childThreadId: childB,
        status: "pending",
        startedAt: later,
        updatedAt: later,
      },
      {
        id: "still-running",
        childThreadId: childB,
        status: "running",
        startedAt: earlier,
        updatedAt: earlier,
      },
    ]);

    expect(selected.get(childA)?.id).toBe("pending-after-completed");
    expect(selected.get(childB)?.id).toBe("still-running");

    const graph = deriveThreadRelationshipGraph({
      threads: [],
      projection: {
        thread: {
          id: current,
          forkedFrom: null,
          lineage: { rootThreadId: current, parentThreadId: null, relationshipToParent: null },
        },
        subagents: [
          {
            childThreadId: childA,
            status: "pending",
            startedAt: null,
            updatedAt: later,
          },
          {
            childThreadId: childA,
            status: "completed",
            startedAt: earlier,
            updatedAt: earlier,
          },
          {
            childThreadId: childB,
            status: "pending",
            startedAt: later,
            updatedAt: later,
          },
          {
            childThreadId: childB,
            status: "running",
            startedAt: earlier,
            updatedAt: earlier,
          },
        ],
        contextTransfers: [],
      } as never,
    });
    expect(graph.edges).toEqual([
      {
        sourceThreadId: current,
        targetThreadId: childA,
        kind: "subagent",
        status: "pending",
      },
      {
        sourceThreadId: current,
        targetThreadId: childB,
        kind: "subagent",
        status: "running",
      },
    ]);
  });

  it("keeps threads with completion-holding background work or thread-wait active and excludes non-holding or settled ones", () => {
    const parent = ThreadId.make("thread-parent");
    const waitingSubagent = ThreadId.make("thread-sub-waiting");
    const daemonSubagent = ThreadId.make("thread-sub-daemon");
    const settledSubagent = ThreadId.make("thread-sub-settled");
    const blockedSubagent = ThreadId.make("thread-sub-blocked");

    expect(
      resolveThreadShellLiveStatus({
        status: "completed",
        pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent" }],
      }),
    ).toBe("waiting");
    expect(
      resolveThreadShellLiveStatus({
        status: "completed",
        pendingBackgroundTasks: [{ taskId: "cmd-1", kind: "command" }],
      }),
    ).toBeNull();
    expect(
      resolveThreadShellLiveStatus({
        status: "completed",
        pendingBackgroundTasks: [{ taskId: "mon-1", kind: "monitor" }],
      }),
    ).toBeNull();
    expect(
      resolveThreadShellLiveStatus({
        status: "completed",
        pendingBackgroundTasks: [{ taskId: "mon-awaited", kind: "monitor", awaited: true }],
      }),
    ).toBe("waiting");
    expect(
      resolveThreadShellLiveStatus({
        status: "completed",
        archivedAt: DateTime.makeUnsafe("2026-06-24T00:00:00.000Z"),
        pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent" }],
      }),
    ).toBeNull();
    expect(
      resolveThreadShellLiveStatus({
        status: "completed",
        settledOverride: "settled",
        pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent" }],
      }),
    ).toBeNull();
    expect(
      resolveThreadShellLiveStatus({
        status: "running",
        activityRunStatus: "running",
        blockedOnThreadWait: true,
      }),
    ).toBe("waiting");

    const graph = deriveThreadRelationshipGraph({
      threads: [
        {
          id: parent,
          status: "completed",
          activityRunStatus: null,
          pendingBackgroundTasks: [{ taskId: "parent-bg", kind: "subagent" }],
          archivedAt: null,
          settledOverride: null,
          forkedFrom: null,
          lineage: { rootThreadId: parent, parentThreadId: null, relationshipToParent: null },
        },
        {
          id: waitingSubagent,
          status: "completed",
          activityRunStatus: null,
          latestRunId: "run-w",
          pendingBackgroundTasks: [{ taskId: "nested-sub", kind: "subagent" }],
          archivedAt: null,
          settledOverride: null,
          forkedFrom: null,
          lineage: {
            rootThreadId: parent,
            parentThreadId: parent,
            relationshipToParent: "subagent",
          },
        },
        {
          id: daemonSubagent,
          status: "completed",
          activityRunStatus: null,
          latestRunId: "run-d",
          pendingBackgroundTasks: [{ taskId: "dev-server", kind: "command" }],
          archivedAt: null,
          settledOverride: null,
          forkedFrom: null,
          lineage: {
            rootThreadId: parent,
            parentThreadId: parent,
            relationshipToParent: "subagent",
          },
        },
        {
          id: settledSubagent,
          status: "completed",
          activityRunStatus: null,
          latestRunId: "run-s",
          pendingBackgroundTasks: [{ taskId: "nested-settled", kind: "subagent" }],
          archivedAt: null,
          settledOverride: "settled",
          forkedFrom: null,
          lineage: {
            rootThreadId: parent,
            parentThreadId: parent,
            relationshipToParent: "subagent",
          },
        },
        {
          id: blockedSubagent,
          status: "running",
          activityRunStatus: "running",
          blockedOnThreadWait: true,
          latestRunId: "run-b",
          pendingBackgroundTasks: [],
          archivedAt: null,
          settledOverride: null,
          forkedFrom: null,
          lineage: {
            rootThreadId: parent,
            parentThreadId: parent,
            relationshipToParent: "subagent",
          },
        },
      ] as never,
      projection: {
        thread: {
          id: parent,
          forkedFrom: null,
          lineage: { rootThreadId: parent, parentThreadId: null, relationshipToParent: null },
        },
        subagents: [
          {
            childThreadId: waitingSubagent,
            status: "completed",
            startedAt: null,
            updatedAt: DateTime.makeUnsafe("2026-06-01T10:00:00.000Z"),
          },
          {
            childThreadId: daemonSubagent,
            status: "completed",
            startedAt: null,
            updatedAt: DateTime.makeUnsafe("2026-06-01T10:00:00.000Z"),
          },
          {
            childThreadId: settledSubagent,
            status: "completed",
            startedAt: null,
            updatedAt: DateTime.makeUnsafe("2026-06-01T10:00:00.000Z"),
          },
          {
            childThreadId: blockedSubagent,
            status: "running",
            startedAt: null,
            updatedAt: DateTime.makeUnsafe("2026-06-01T10:00:00.000Z"),
          },
        ],
        contextTransfers: [],
      } as never,
    });

    const byTarget = new Map(
      immediateThreadRelationships(graph, parent).map((row) => [row.threadId, row.edge.status]),
    );
    expect(byTarget.get(waitingSubagent)).toBe("waiting");
    expect(byTarget.get(daemonSubagent)).toBe("completed");
    expect(byTarget.get(settledSubagent)).toBe("completed");
    expect(byTarget.get(blockedSubagent)).toBe("waiting");
    // Viewing the parent from a child also reports waiting when the parent holds background work.
    expect(
      threadRelationshipRowStatus(graph, immediateThreadRelationships(graph, waitingSubagent)[0]!),
    ).toBe("waiting");
  });
});
