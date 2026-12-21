import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId, type ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2BotSubscriptionScope } from "@t3tools/contracts/orchestrationV2";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ExternalLinkIcon, XIcon } from "lucide-react";
import { useId, useState, type FormEvent } from "react";

import { newThreadId } from "~/lib/utils";
import { useBotDialogStore } from "../botDialogStore";
import { useProjects } from "../state/entities";
import { useEnvironments } from "../state/environments";
import { environmentServerConfigsAtom } from "../state/server";
import { useEnvironmentScope } from "../state/session";
import { environmentThreadShells, threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { resolveThreadRouteRef } from "../threadRoutes";
import type { SidebarThreadSummary } from "../types";
import { ProjectFavicon } from "./ProjectFavicon";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "./ui/select";
import { Switch } from "./ui/switch";
import { Textarea } from "./ui/textarea";
import { toastManager } from "./ui/toast";
import { Toggle, ToggleGroup } from "./ui/toggle-group";

type SubscriptionKind = OrchestrationV2BotSubscriptionScope["kind"];

interface EnvironmentChoice {
  readonly id: EnvironmentId;
  readonly label: string;
}

interface BotConfigFormProps {
  readonly editingThread: SidebarThreadSummary | null;
  readonly initialEnvironmentId: EnvironmentId | null;
  readonly initialProjectId: ProjectId | null;
  readonly availableEnvironments: ReadonlyArray<EnvironmentChoice>;
  readonly allProjects: ReadonlyArray<EnvironmentProject>;
  readonly allThreads: ReadonlyArray<SidebarThreadSummary>;
  readonly onClose: () => void;
}

function BotConfigForm({
  editingThread,
  initialEnvironmentId,
  initialProjectId,
  availableEnvironments,
  allProjects,
  allThreads,
  onClose,
}: BotConfigFormProps) {
  const gt = useGT();
  const formId = useId();
  const navigate = useNavigate();
  const serverConfigs = useAtomValue(environmentServerConfigsAtom);

  const createThread = useOrchestrationCommand(threadEnvironment.create, { reportFailure: false });
  const setThreadBot = useOrchestrationCommand(threadEnvironment.setBot, { reportFailure: false });
  const updateBotWatchlist = useOrchestrationCommand(threadEnvironment.updateBotWatchlist);
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });

  const isEditing = editingThread !== null && editingThread.bot !== undefined;

  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState<EnvironmentId | null>(
    () => editingThread?.environmentId ?? initialEnvironmentId,
  );
  const targetEnvironmentId = editingThread?.environmentId ?? selectedEnvironmentId;
  const canOperate = useEnvironmentScope(targetEnvironmentId, AuthOrchestrationOperateScope);

  const envProjects =
    targetEnvironmentId === null
      ? []
      : allProjects.filter(
          (project) => !project.isScratch && project.environmentId === targetEnvironmentId,
        );

  const [name, setName] = useState(() => editingThread?.title ?? "");
  const [workspaceProjectId, setWorkspaceProjectId] = useState<ProjectId | null>(
    () => editingThread?.projectId ?? initialProjectId ?? envProjects[0]?.id ?? null,
  );
  const activeWorkspaceProject =
    envProjects.find((project) => project.id === workspaceProjectId) ?? envProjects[0] ?? null;
  const [instructions, setInstructions] = useState(() => editingThread?.bot?.instructions ?? "");
  const [triageQueueEnabled, setTriageQueueEnabled] = useState(
    () => editingThread?.bot?.triageQueueEnabled === true,
  );
  const [subscriptionKind, setSubscriptionKind] = useState<SubscriptionKind>(() => {
    if (editingThread?.bot) return editingThread.bot.subscription.kind;
    return envProjects.length > 0 ? "projects" : "all_projects";
  });
  const [selectedProjectIds, setSelectedProjectIds] = useState<ReadonlyArray<ProjectId>>(() => {
    if (editingThread?.bot) {
      return editingThread.bot.subscription.kind === "projects"
        ? [...editingThread.bot.subscription.projectIds]
        : [];
    }
    const defaultProjectId = initialProjectId ?? envProjects[0]?.id ?? null;
    return defaultProjectId !== null ? [defaultProjectId] : [];
  });
  const [isSaving, setIsSaving] = useState(false);

  const handleEnvironmentChange = (nextEnvironmentId: EnvironmentId) => {
    setSelectedEnvironmentId(nextEnvironmentId);
    const nextProjects = allProjects.filter(
      (project) => !project.isScratch && project.environmentId === nextEnvironmentId,
    );
    const nextDefaultProjectId = nextProjects[0]?.id ?? null;
    setWorkspaceProjectId(nextDefaultProjectId);
    setSelectedProjectIds(nextDefaultProjectId !== null ? [nextDefaultProjectId] : []);
    if (subscriptionKind === "projects" && nextProjects.length === 0) {
      setSubscriptionKind("all_projects");
    }
  };

  const handleWorkspaceProjectChange = (nextProjectId: ProjectId) => {
    const previousProjectId = activeWorkspaceProject?.id ?? null;
    setWorkspaceProjectId(nextProjectId);
    setSelectedProjectIds((current) =>
      current.length === 0 || (current.length === 1 && current[0] === previousProjectId)
        ? [nextProjectId]
        : current,
    );
  };

  const toggleProject = (projectId: ProjectId) => {
    setSelectedProjectIds((current) =>
      current.includes(projectId)
        ? current.filter((id) => id !== projectId)
        : [...current, projectId],
    );
  };

  const buildSubscription = (): OrchestrationV2BotSubscriptionScope => {
    if (subscriptionKind === "all_projects") return { kind: "all_projects" };
    if (subscriptionKind === "projects" && selectedProjectIds.length > 0) {
      return { kind: "projects", projectIds: [...selectedProjectIds] };
    }
    return { kind: "none" };
  };

  const missingProjectSelection =
    subscriptionKind === "projects" && selectedProjectIds.length === 0;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (isSaving || !canOperate || missingProjectSelection) return;

    const trimmedName = name.trim() || gt`New Bot`;
    const subscription = buildSubscription();

    if (isEditing && editingThread && editingThread.bot) {
      setIsSaving(true);
      const botResult = await setThreadBot({
        environmentId: editingThread.environmentId,
        input: {
          threadId: editingThread.id,
          instructions: instructions.trim(),
          subscription,
          triageQueueEnabled,
        },
      });
      if (botResult._tag === "Failure") {
        setIsSaving(false);
        if (!isAtomCommandInterrupted(botResult)) {
          const error = squashAtomCommandFailure(botResult);
          toastManager.add({
            type: "error",
            title: gt`Could not save bot`,
            description: error instanceof Error ? error.message : String(error),
          });
        }
        return;
      }
      if (trimmedName !== editingThread.title) {
        const metadataResult = await updateThreadMetadata({
          environmentId: editingThread.environmentId,
          input: {
            threadId: editingThread.id,
            title: trimmedName,
          },
        });
        if (metadataResult._tag === "Failure") {
          setIsSaving(false);
          if (!isAtomCommandInterrupted(metadataResult)) {
            const error = squashAtomCommandFailure(metadataResult);
            toastManager.add({
              type: "error",
              title: gt`Could not save bot`,
              description: error instanceof Error ? error.message : String(error),
            });
          }
          return;
        }
      }
      setIsSaving(false);
      onClose();
      return;
    }

    if (targetEnvironmentId === null) {
      toastManager.add({
        type: "error",
        title: gt`No connected environment`,
        description: gt`Connect an environment before creating a bot.`,
      });
      return;
    }

    const targetProject =
      activeWorkspaceProject ??
      allProjects.find((project) => project.environmentId === targetEnvironmentId);

    if (!targetProject) {
      toastManager.add({
        type: "error",
        title: gt`No project available`,
        description: gt`Add a project before creating a bot.`,
      });
      return;
    }

    const envConfig = serverConfigs.get(targetEnvironmentId);
    const envSettings = envConfig?.settings ?? null;
    const projectSettings = envSettings
      ? resolveProjectSettings(envSettings, targetProject.id, targetProject)
      : null;
    const providers = envConfig?.providers ?? [];
    const firstEnabledProvider =
      providers.find((provider) => provider.enabled && provider.models.length > 0) ?? providers[0];
    const modelSelection =
      projectSettings?.settings.defaultModelSelection ??
      envSettings?.defaultModelSelection ??
      (firstEnabledProvider?.models[0]
        ? {
            instanceId: firstEnabledProvider.instanceId,
            model: firstEnabledProvider.models[0].slug,
          }
        : null);

    if (!modelSelection) {
      toastManager.add({
        type: "error",
        title: gt`No provider available`,
        description: gt`Configure at least one provider before creating a bot.`,
      });
      return;
    }

    const threadId = ThreadId.make(newThreadId());
    setIsSaving(true);
    const createResult = await createThread({
      environmentId: targetEnvironmentId,
      input: {
        threadId,
        projectId: targetProject.id,
        title: trimmedName,
        modelSelection,
        runtimeMode: projectSettings?.settings.defaultRuntimeMode ?? "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        bot: {
          instructions: instructions.trim(),
          subscription,
          watchedThreadIds: [],
          ignoredThreadIds: [],
          ...(triageQueueEnabled ? { triageQueueEnabled: true } : {}),
        },
      },
    });
    setIsSaving(false);
    if (createResult._tag === "Failure") {
      if (!isAtomCommandInterrupted(createResult)) {
        const error = squashAtomCommandFailure(createResult);
        toastManager.add({
          type: "error",
          title: gt`Could not create bot`,
          description: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }
    onClose();
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: targetEnvironmentId, threadId },
    });
  };

  const handleRemoveWatched = async (watchedThreadId: ThreadId) => {
    if (!editingThread?.bot || !canOperate) return;
    await updateBotWatchlist({
      environmentId: editingThread.environmentId,
      input: {
        threadId: editingThread.id,
        action: "unwatch",
        targetThreadId: watchedThreadId,
      },
    });
  };

  const handleRestoreIgnored = async (ignoredThreadId: ThreadId) => {
    if (!editingThread?.bot || !canOperate) return;
    await updateBotWatchlist({
      environmentId: editingThread.environmentId,
      input: {
        threadId: editingThread.id,
        action: "unignore",
        targetThreadId: ignoredThreadId,
      },
    });
  };

  const threadById = new Map(
    allThreads
      .filter((thread) => thread.environmentId === editingThread?.environmentId)
      .map((thread) => [thread.id, thread] as const),
  );

  return (
    <>
      <DialogHeader>
        <DialogTitle>{isEditing ? gt`Configure bot` : gt`Add bot`}</DialogTitle>
        {!isEditing ? (
          <DialogDescription>{gt`Persistent thread with domain instructions.`}</DialogDescription>
        ) : null}
      </DialogHeader>

      <DialogPanel>
        <form id={formId} onSubmit={handleSubmit} className="min-w-0 w-full">
          <fieldset className="min-w-0 w-full space-y-4" disabled={isSaving || !canOperate}>
            {!isEditing && availableEnvironments.length > 1 ? (
              <div className="space-y-1.5">
                <Label>{gt`Environment`}</Label>
                <ToggleGroup
                  variant="segmented"
                  value={targetEnvironmentId ? [targetEnvironmentId] : []}
                  onValueChange={(values) => {
                    const next = values[0];
                    if (next) {
                      const matched = availableEnvironments.find((env) => env.id === next);
                      if (matched) handleEnvironmentChange(matched.id);
                    }
                  }}
                >
                  {availableEnvironments.map((env) => (
                    <Toggle key={env.id} value={env.id} data-testid={`bot-env-${env.id}`}>
                      {env.label}
                    </Toggle>
                  ))}
                </ToggleGroup>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <Label htmlFor="bot-config-name">{gt`Name`}</Label>
              <Input
                id="bot-config-name"
                data-testid="bot-config-name-input"
                value={name}
                onChange={(event) => setName(event.currentTarget.value)}
                placeholder={gt`e.g. Release Bot`}
                autoFocus
              />
            </div>

            {!isEditing && activeWorkspaceProject !== null ? (
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="bot-config-project">{gt`Project`}</Label>
                <Select
                  value={activeWorkspaceProject.id}
                  disabled={isSaving || !canOperate}
                  onValueChange={(nextValue) => {
                    const matched = envProjects.find((project) => project.id === nextValue);
                    if (matched) handleWorkspaceProjectChange(matched.id);
                  }}
                >
                  <SelectTrigger
                    id="bot-config-project"
                    data-testid="bot-config-project-select"
                    className="min-w-0"
                  >
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      <ProjectFavicon
                        project={activeWorkspaceProject}
                        className="size-4 shrink-0"
                      />
                      <span className="min-w-0 flex-1 truncate">
                        {activeWorkspaceProject.title}
                      </span>
                    </span>
                  </SelectTrigger>
                  <SelectPopup className="w-(--anchor-width)">
                    {envProjects.map((project) => (
                      <SelectItem
                        key={project.id}
                        value={project.id}
                        data-testid={`bot-config-project-option-${project.id}`}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <ProjectFavicon project={project} className="size-4 shrink-0" />
                          <span className="min-w-0 flex-1 truncate">{project.title}</span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <Label htmlFor="bot-config-instructions">{gt`Instructions`}</Label>
              <Textarea
                id="bot-config-instructions"
                data-testid="bot-config-instructions-input"
                value={instructions}
                onChange={(event) => setInstructions(event.currentTarget.value)}
                rows={4}
                placeholder={gt`What this bot manages, what it can steer on its own, and when to ask you.`}
              />
            </div>

            <div className="min-w-0 space-y-2">
              <Label>{gt`Scope`}</Label>
              <ToggleGroup
                variant="segmented"
                value={[subscriptionKind]}
                onValueChange={(values) => {
                  const next = values[0];
                  if (next === "projects" || next === "all_projects" || next === "none") {
                    setSubscriptionKind(next);
                  }
                }}
              >
                <Toggle value="projects" data-testid="bot-scope-projects">
                  {gt`Selected projects`}
                </Toggle>
                <Toggle value="all_projects" data-testid="bot-scope-all_projects">
                  {gt`All projects`}
                </Toggle>
                <Toggle value="none" data-testid="bot-scope-none">
                  {gt`Manual only`}
                </Toggle>
              </ToggleGroup>
              <p className="text-xs text-muted-foreground" data-testid="bot-scope-description">
                {subscriptionKind === "projects"
                  ? gt`Wakes for threads in the selected projects unless another bot already watches them, plus its waiting list.`
                  : subscriptionKind === "all_projects"
                    ? gt`Wakes for threads in any project unless another bot already watches them, plus its waiting list.`
                    : gt`Only wakes for threads on its waiting list, including threads it launches.`}
              </p>

              {subscriptionKind === "projects" && envProjects.length > 0 ? (
                <div className="min-w-0 divide-y divide-border/60 rounded-lg border border-border">
                  {envProjects.map((project) => {
                    const checked = selectedProjectIds.includes(project.id);
                    return (
                      <label
                        key={project.id}
                        className="flex min-w-0 cursor-pointer items-center gap-2.5 px-3 py-2 text-sm text-foreground transition-colors hover:bg-muted/40"
                      >
                        <Checkbox
                          checked={checked}
                          disabled={isSaving || !canOperate}
                          onCheckedChange={() => toggleProject(project.id)}
                        />
                        <ProjectFavicon project={project} className="size-4 shrink-0" />
                        <span className="min-w-0 flex-1 truncate">{project.title}</span>
                      </label>
                    );
                  })}
                </div>
              ) : null}
            </div>

            <div className="flex min-w-0 items-start justify-between gap-3">
              <div className="min-w-0 flex-1 space-y-0.5">
                <Label htmlFor="bot-config-triage-queue">{gt`Triage queue`}</Label>
                <p className="text-xs text-muted-foreground">
                  {gt`Show one topic of each wake at a time; the rest wait in Up next, highest priority first.`}
                </p>
              </div>
              <Switch
                id="bot-config-triage-queue"
                data-testid="bot-config-triage-queue"
                className="shrink-0"
                checked={triageQueueEnabled}
                disabled={isSaving || !canOperate}
                onCheckedChange={setTriageQueueEnabled}
              />
            </div>

            {isEditing && editingThread?.bot ? (
              <div className="min-w-0 space-y-2 border-t border-border pt-4">
                <div className="flex min-w-0 items-center justify-between gap-2">
                  <Label>{gt`Waiting list`}</Label>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {editingThread.bot.watchedThreadIds.length}
                  </span>
                </div>
                {editingThread.bot.watchedThreadIds.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {gt`No threads are currently on this bot's waiting list.`}
                  </p>
                ) : (
                  <div className="min-w-0 divide-y divide-border/60 rounded-lg border border-border">
                    {editingThread.bot.watchedThreadIds.map((watchedId) => {
                      const target = threadById.get(watchedId);
                      return (
                        <div
                          key={watchedId}
                          className="flex min-w-0 items-center justify-between gap-2 px-3 py-1.5 text-sm"
                        >
                          <span className="min-w-0 flex-1 truncate text-foreground">
                            {target?.title ?? watchedId}
                          </span>
                          <div className="flex shrink-0 items-center gap-0.5">
                            <Button
                              type="button"
                              size="icon-micro"
                              variant="ghost-muted"
                              aria-label={gt`Open thread`}
                              onClick={() => {
                                onClose();
                                void navigate({
                                  to: "/$environmentId/$threadId",
                                  params: {
                                    environmentId: editingThread.environmentId,
                                    threadId: watchedId,
                                  },
                                });
                              }}
                            >
                              <ExternalLinkIcon className="size-3.5" />
                            </Button>
                            <Button
                              type="button"
                              size="icon-micro"
                              variant="ghost-muted"
                              disabled={!canOperate}
                              aria-label={gt`Remove from waiting list`}
                              onClick={() => void handleRemoveWatched(watchedId)}
                            >
                              <XIcon className="size-3.5" />
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {editingThread.bot.ignoredThreadIds.length > 0 ? (
                  <div className="min-w-0 space-y-1.5 pt-2">
                    <span className="text-xs font-medium text-muted-foreground">
                      {gt`Ignored (${{ count: editingThread.bot.ignoredThreadIds.length }})`}
                    </span>
                    <div className="min-w-0 divide-y divide-border/60 rounded-lg border border-border/70">
                      {editingThread.bot.ignoredThreadIds.map((ignoredId) => {
                        const target = threadById.get(ignoredId);
                        return (
                          <div
                            key={ignoredId}
                            className="flex min-w-0 items-center justify-between gap-2 px-3 py-1.5 text-xs text-muted-foreground"
                          >
                            <span className="min-w-0 flex-1 truncate">
                              {target?.title ?? ignoredId}
                            </span>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              disabled={!canOperate}
                              onClick={() => void handleRestoreIgnored(ignoredId)}
                            >
                              {gt`Restore`}
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </fieldset>
        </form>
      </DialogPanel>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          {gt`Cancel`}
        </Button>
        <Button
          type="submit"
          form={formId}
          disabled={isSaving || !canOperate || missingProjectSelection}
          data-testid="bot-config-submit-button"
          data-slot="dialog-action"
        >
          {isEditing ? gt`Save` : gt`Add bot`}
        </Button>
      </DialogFooter>
    </>
  );
}

export function BotConfigDialog() {
  const addBotDialogOpen = useBotDialogStore((state) => state.addBotDialogOpen);
  const configBotRef = useBotDialogStore((state) => state.configBotRef);
  const closeAddBotDialog = useBotDialogStore((state) => state.closeAddBotDialog);
  const closeBotConfig = useBotDialogStore((state) => state.closeBotConfig);

  const projects = useProjects();
  const { environments } = useEnvironments();
  const allThreads = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const activeRouteRef = useRouterState({
    select: (state) => {
      for (let i = state.matches.length - 1; i >= 0; i -= 1) {
        const ref = resolveThreadRouteRef(state.matches[i]?.params ?? {});
        if (ref) return ref;
      }
      return null;
    },
  });
  const activeRouteEnvironmentId = activeRouteRef?.environmentId ?? null;

  const editingThread =
    configBotRef === null
      ? null
      : (allThreads.find(
          (thread) =>
            thread.environmentId === configBotRef.environmentId &&
            thread.id === configBotRef.threadId,
        ) ?? null);

  const isOpen = addBotDialogOpen || editingThread !== null;

  const labelByEnvId = new Map(environments.map((env) => [env.environmentId, env.label] as const));
  const availableEnvironments: EnvironmentChoice[] = [];
  const seenEnvironmentIds = new Set<EnvironmentId>();
  for (const project of projects) {
    if (seenEnvironmentIds.has(project.environmentId)) continue;
    seenEnvironmentIds.add(project.environmentId);
    availableEnvironments.push({
      id: project.environmentId,
      label: labelByEnvId.get(project.environmentId) ?? project.environmentId,
    });
  }

  const nonScratchProjects = projects.filter((project) => !project.isScratch);
  const initialEnvironmentId =
    editingThread?.environmentId ??
    (activeRouteEnvironmentId && seenEnvironmentIds.has(activeRouteEnvironmentId)
      ? activeRouteEnvironmentId
      : null) ??
    nonScratchProjects[0]?.environmentId ??
    projects[0]?.environmentId ??
    null;
  const activeRouteThread =
    activeRouteRef === null
      ? null
      : (allThreads.find(
          (thread) =>
            thread.environmentId === activeRouteRef.environmentId &&
            thread.id === activeRouteRef.threadId,
        ) ?? null);
  const initialProjectId =
    editingThread?.projectId ??
    (activeRouteThread &&
    activeRouteThread.environmentId === initialEnvironmentId &&
    nonScratchProjects.some(
      (project) =>
        project.environmentId === initialEnvironmentId &&
        project.id === activeRouteThread.projectId,
    )
      ? activeRouteThread.projectId
      : null) ??
    nonScratchProjects.find((project) => project.environmentId === initialEnvironmentId)?.id ??
    null;

  const handleClose = () => {
    closeAddBotDialog();
    closeBotConfig();
  };

  const formKey = editingThread
    ? `edit:${editingThread.environmentId}:${editingThread.id}`
    : `new:${initialEnvironmentId ?? "none"}`;

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) handleClose();
      }}
    >
      <DialogPopup>
        {isOpen ? (
          <BotConfigForm
            key={formKey}
            editingThread={editingThread}
            initialEnvironmentId={initialEnvironmentId}
            initialProjectId={initialProjectId}
            availableEnvironments={availableEnvironments}
            allProjects={projects}
            allThreads={allThreads}
            onClose={handleClose}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
