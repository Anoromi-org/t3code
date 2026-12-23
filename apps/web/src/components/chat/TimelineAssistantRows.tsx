import { htmlRenderCitation } from "@t3tools/client-runtime/html-render-citation";
import { ReadAloudButton, toastReadAloudError } from "./ReadAloudButton";
import {
  clearReadAloudHover,
  hoverReadAloudWord,
  jumpReadAloudOnClick,
  readAloudHighlightRoot,
} from "../../speech/readAloudHighlight";
import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/assistantInsights";
import { botHighlightId, parseBotHighlights, stripBotMarkers } from "@t3tools/shared/botHighlights";
import { MessageId, type TurnItemId } from "@t3tools/contracts/baseSchemas";
import { canForkProjectedAssistantItem } from "@t3tools/client-runtime/state/thread-workflows";
import {
  agentDelegateWorktrees,
  agentGitDirectories,
  agentWorkingDirectories,
} from "@t3tools/client-runtime/workspace-basename-lookup";
import { T, useGT, useMessages } from "gt-react";
import { use, useRef, useState, type ReactNode } from "react";
import { type ChatMessage } from "../../types";
import ChatMarkdown from "../ChatMarkdown";
import { CheckIcon, GitForkIcon, LayoutGridIcon, ReplyIcon } from "lucide-react";
import { captureAssistantMessageOpening } from "~/lib/assistantTextSelection";
import { responseContextRecord } from "~/lib/composerContextRecords";
import { Button } from "../ui/button";
import { ProposedPlanCard } from "./ProposedPlanCard";
import { ThreadFindTimelineContext } from "./ThreadFindProvider";
import { HtmlRenderFrame } from "./HtmlRenderFrame";
import { McpAppFrame } from "./McpAppFrame";
import { readResponseSubagents, useAssistantMessageText } from "../../state/entities";
import { MessageCopyButton } from "./MessageCopyButton";
import { AssistantCitationSource } from "./AssistantCitationSource";
import { resolveAssistantMessageCopyState } from "./MessagesTimeline.logic";
import { cn } from "~/lib/utils";
import { formatChatTimestampTooltip, formatDayAwareTimestamp } from "../../timestampFormat";
import { readEnvironmentThreadsWithFamily, readThreadTurnItems } from "../../state/entities";
import { useV2ItemSupport } from "../../state/v2ItemSupport";
import { TimelineRowCtx, TimelineRowActivityCtx, type TimelineRow } from "./timelineRowContext";
import { useActiveBotHighlightId } from "./botHighlightStore";
import { MESSAGE_HEADING_LEVEL, MessageAuthorHeading } from "./TimelineRowParts";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function AssistantTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "message" }> }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  // The timeline holds a streaming message's row while only its text grows.
  const liveText = useAssistantMessageText(
    row.message.streaming ? ctx.threadRef : null,
    row.projectedItem?.item.id,
  );
  const text = liveText ?? row.message.text;
  const readAloudId = `${ctx.routeThreadKey}:${row.message.id}`;
  const emptyResponse = !row.message.streaming && text.trim().length === 0;
  const messageText = emptyResponse && !row.suppressEmptyResponse ? gt`(empty response)` : text;

  const renderMarkdown = (markdownText: string, streamingId: string) => (
    <ChatMarkdown
      text={markdownText}
      // Adding offsets only at completion replaces static list HTML and clears selections.
      speechOffsets={ctx.readAloudEnabled && !emptyResponse}
      renderInsights
      previewMarkdownFences
      cwd={ctx.markdownCwd}
      agentDirectories={() => {
        const { threadRef, markdownCwd } = ctx;
        const reply = row.projectedItem;
        if (!threadRef || !reply || !markdownCwd) return { worked: [] };
        const items = readThreadTurnItems(threadRef);
        const visited = agentWorkingDirectories(items, reply, markdownCwd);
        return {
          git: () => agentGitDirectories(items, reply, markdownCwd, [markdownCwd, ...visited]),
          worked: [
            () => visited,
            async () =>
              agentDelegateWorktrees(
                items,
                reply,
                [markdownCwd, ...visited],
                await readEnvironmentThreadsWithFamily(
                  threadRef.environmentId,
                  reply.sourceThreadId,
                ),
              ),
          ],
        };
      }}
      threadRef={ctx.threadRef ?? undefined}
      isStreaming={Boolean(row.message.streaming)}
      streamingId={streamingId}
      lineBreaks={shouldPreserveAssistantLineBreaks(markdownText)}
      skills={ctx.skills}
      headingLevelOffset={MESSAGE_HEADING_LEVEL}
      onUseArtifactTemplate={ctx.onUseArtifactTemplate}
      onRunShellCommand={ctx.onRunShellCommand}
      onImageExpand={ctx.onImageExpand}
      mediaSizes={row.message.mediaSizes}
    />
  );
  const parsedHighlights = parseBotHighlights(messageText);
  const openHighlightIds = ctx.openBotHighlightIds ?? null;
  const renderHighlightedContent = () => {
    if (!parsedHighlights.hadMarkers) {
      return renderMarkdown(messageText, row.message.id);
    }
    if (parsedHighlights.segments.length === 0) {
      return !row.message.streaming && !row.suppressEmptyResponse
        ? renderMarkdown(gt`(empty response)`, row.message.id)
        : null;
    }
    return parsedHighlights.segments.map((segment, segmentIndex) => {
      if (segment.kind === "plain") {
        const plainKey = `${row.message.id}:p${segmentIndex}`;
        return (
          <div key={plainKey} className="bot-highlight-plain-segment">
            {renderMarkdown(segment.text, plainKey)}
          </div>
        );
      }
      const highlightId = botHighlightId(row.message.id, segment.index);
      const isActive =
        openHighlightIds !== null &&
        (Boolean(row.message.streaming) || openHighlightIds.has(highlightId));
      if (!isActive) {
        return (
          <div key={highlightId} className="bot-highlight-plain-segment">
            {renderMarkdown(segment.text, highlightId)}
          </div>
        );
      }
      return (
        <BotHighlightBlock
          key={highlightId}
          highlightId={highlightId}
          messageId={row.message.id}
          index={segment.index}
          snippet={segment.snippet}
          messageText={messageText}
          isStreaming={Boolean(row.message.streaming)}
        >
          {renderMarkdown(segment.text, highlightId)}
        </BotHighlightBlock>
      );
    });
  };
  return (
    <>
      <div className="relative min-w-0 px-1 py-0.5">
        <MessageAuthorHeading>T3 Code</MessageAuthorHeading>
        <div
          data-thread-find-text="true"
          ref={readAloudHighlightRoot(readAloudId)}
          onMouseMove={(event) => hoverReadAloudWord(readAloudId, event.nativeEvent)}
          onMouseLeave={() => clearReadAloudHover(readAloudId)}
          onClick={(event) => {
            const reading = jumpReadAloudOnClick(
              readAloudId,
              stripBotMarkers(text),
              event.nativeEvent,
            );
            if (reading)
              void reading.then(() => toastReadAloudError(readAloudId, gt`Could not read aloud`));
          }}
        >
          <AssistantCitationSource
            messageId={row.message.id}
            {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
            itemKey={row.id}
            request={ctx.citationRequest}
            listRef={ctx.listRef}
          >
            {renderHighlightedContent()}
          </AssistantCitationSource>
        </div>
        {!row.showAssistantMeta &&
        !row.assistantMetaBelow &&
        row.projectedItem?.item.status === "interrupted" ? (
          <div className="mt-1.5 flex">
            <AssistantStatusBadge status="interrupted" />
          </div>
        ) : null}
        {row.showAssistantMeta ? (
          <AssistantMessageMeta
            className="mt-1.5"
            projectedItem={row.projectedItem}
            message={row.message}
            showCopyButton={row.showAssistantCopyButton}
            copyStreaming={row.assistantCopyStreaming}
          />
        ) : null}
      </div>
    </>
  );
}

/** A phone Home Screen widget an agent saved; only the mobile app can place it. */
export function HomeWidgetTimelineRow() {
  return (
    <div className="mx-1 flex items-center gap-3 rounded-xl border border-border bg-card px-3 py-2.5 text-sm">
      <LayoutGridIcon className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0">
        <p className="font-medium">
          <T>Home Screen widget</T>
        </p>
        <p className="text-muted-foreground text-xs">
          <T>
            Home Screen widgets aren't supported on this platform. The next version of the T3 Code
            phone app can add this widget.
          </T>
        </p>
      </div>
    </div>
  );
}

function BotHighlightBlock({
  highlightId,
  messageId,
  index,
  snippet,
  messageText,
  isStreaming,
  children,
}: {
  readonly highlightId: string;
  readonly messageId: MessageId;
  readonly index: number;
  readonly snippet: string;
  readonly messageText: string;
  readonly isStreaming: boolean;
  readonly children: ReactNode;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const blockRef = useRef<HTMLDivElement>(null);
  const activeHighlightId = useActiveBotHighlightId(ctx.routeThreadKey);
  const [dismissing, setDismissing] = useState(false);

  const isStepped = !isStreaming && activeHighlightId === highlightId;
  const onDismiss = ctx.onDismissBotHighlight;
  const onReply = ctx.onReplyToBotHighlight;
  const showActions = !isStreaming && (onDismiss !== undefined || onReply !== undefined);

  return (
    <div
      ref={blockRef}
      data-bot-highlight-id={highlightId}
      data-bot-highlight-active="true"
      data-bot-highlight-stepped={isStepped ? "true" : undefined}
      className="bot-highlight-block group/bot-highlight relative rounded-e-md border-s-2 border-warning py-0.5 ps-3 pe-13 transition-colors duration-140 motion-reduce:transition-none data-[bot-highlight-stepped=true]:bg-warning/8"
    >
      {children}
      {showActions ? (
        <div
          data-bot-highlight-actions="true"
          data-thread-find-ignore="true"
          className={cn(
            "pointer-events-none absolute top-0.5 right-0.5 z-10 inline-flex select-none items-center gap-0.5 rounded-md border border-border/70 bg-background/95 p-0.5 opacity-0 transition-opacity duration-120",
            "group-hover/bot-highlight:pointer-events-auto group-hover/bot-highlight:opacity-100",
            "group-focus-within/bot-highlight:pointer-events-auto group-focus-within/bot-highlight:opacity-100",
            "group-data-[bot-highlight-stepped=true]/bot-highlight:pointer-events-auto group-data-[bot-highlight-stepped=true]/bot-highlight:opacity-100",
          )}
        >
          {onDismiss !== undefined ? (
            <SharedTooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon-micro"
                  variant="ghost-muted"
                  disabled={!ctx.canOperateThread || dismissing}
                  aria-label={gt`Dismiss highlight`}
                  data-testid={`bot-highlight-dismiss-${highlightId}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (!ctx.canOperateThread || dismissing) return;
                    setDismissing(true);
                    void onDismiss(highlightId).finally(() => setDismissing(false));
                  }}
                />
              }
              label={<T>Dismiss highlight</T>}
              side="top"
            >
              <CheckIcon aria-hidden />
            </SharedTooltipTrigger>
          ) : null}
          {onReply !== undefined ? (
            <SharedTooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon-micro"
                  variant="ghost-muted"
                  aria-label={gt`Reply to highlight`}
                  data-testid={`bot-highlight-reply-${highlightId}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onReply({
                      highlightId,
                      messageId,
                      index,
                      snippet,
                      blockElement: blockRef.current,
                      messageText,
                    });
                  }}
                />
              }
              label={<T>Cite highlight in composer</T>}
              side="top"
            >
              <ReplyIcon aria-hidden />
            </SharedTooltipTrigger>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Text an agent sent with `send_to_user`, shown as its own words. */
export function SentMessageTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "sent-message" }>;
}) {
  const ctx = use(TimelineRowCtx);

  return (
    <div className="min-w-0 px-1 py-0.5">
      <MessageAuthorHeading>T3 Code</MessageAuthorHeading>
      {/* Sent messages have no message id; citations name their turn item instead. */}
      <AssistantCitationSource
        messageId={MessageId.make(row.id)}
        {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
        itemKey={row.id}
        request={ctx.citationRequest}
        listRef={ctx.listRef}
      >
        <ChatMarkdown
          text={row.text}
          previewMarkdownFences
          cwd={ctx.markdownCwd}
          threadRef={ctx.threadRef ?? undefined}
          lineBreaks={shouldPreserveAssistantLineBreaks(row.text)}
          skills={ctx.skills}
          headingLevelOffset={MESSAGE_HEADING_LEVEL}
          onUseArtifactTemplate={ctx.onUseArtifactTemplate}
          onRunShellCommand={ctx.onRunShellCommand}
          onImageExpand={ctx.onImageExpand}
        />
      </AssistantCitationSource>
    </div>
  );
}

function AssistantForkButton({
  projectedItem,
}: {
  readonly projectedItem: NonNullable<Extract<TimelineRow, { kind: "message" }>["projectedItem"]>;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const support = useV2ItemSupport({
    environmentId: ctx.activeThreadEnvironmentId,
    sourceThreadId: projectedItem.sourceThreadId,
    sourceItemId: projectedItem.sourceItemId,
  });
  const canFork = canForkProjectedAssistantItem({
    projectedItem,
    capabilities: support.providerSession?.capabilities,
  });

  const onForkFromRun = ctx.onForkFromRun;
  if (!canFork || onForkFromRun === undefined || projectedItem.item.runId === null) return null;
  const runId = projectedItem.item.runId;

  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void onForkFromRun({ sourceThreadId: projectedItem.sourceThreadId, runId }).finally(
              () => setBusy(false),
            );
          }}
          aria-label={gt`Fork from this response`}
        />
      }
      label={
        <>
          <T>Fork from this response</T>
        </>
      }
    >
      <GitForkIcon className={cn("size-3", busy && "motion-safe:animate-pulse")} />
    </SharedTooltipTrigger>
  );
}

export function AssistantMetaTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "assistant-meta" }>;
}) {
  return (
    <div className="px-1">
      <AssistantMessageMeta
        className="mt-0.5"
        projectedItem={row.projectedItem}
        message={row.message}
        showCopyButton={row.showAssistantCopyButton}
        copyStreaming={row.assistantCopyStreaming}
        alwaysVisible
      />
    </div>
  );
}

function AssistantMessageMeta({
  className,
  projectedItem,
  message,
  showCopyButton,
  copyStreaming,
  alwaysVisible = false,
}: {
  className?: string;
  projectedItem?: Extract<TimelineRow, { kind: "message" }>["projectedItem"];
  message: ChatMessage;
  showCopyButton: boolean;
  copyStreaming: boolean;
  alwaysVisible?: boolean;
}) {
  const ctx = use(TimelineRowCtx);
  const m = useMessages();

  return (
    <div
      className={cn(
        "flex items-center gap-2 text-xs tabular-nums transition-opacity duration-200",
        alwaysVisible
          ? "opacity-100"
          : "opacity-0 pointer-coarse:opacity-100 focus-within:opacity-100 group-hover/assistant:opacity-100 has-[[aria-describedby]]:opacity-100",
        className,
      )}
    >
      {projectedItem && projectedItem.item.status !== "completed" ? (
        <AssistantStatusBadge status={projectedItem.item.status} />
      ) : null}
      <AssistantCopyButton
        message={message}
        showCopyButton={showCopyButton}
        streaming={copyStreaming}
      />
      {projectedItem?.item.type === "assistant_message" ? (
        <AssistantForkButton projectedItem={projectedItem} />
      ) : null}
      {!message.streaming && projectedItem ? (
        <AssistantReplyButton message={message} itemId={projectedItem.sourceItemId} />
      ) : null}
      {!copyStreaming && stripBotMarkers(message.text ?? "").trim() && (
        <ReadAloudButton
          id={`${ctx.routeThreadKey}:${message.id}`}
          text={stripBotMarkers(message.text)}
          environmentId={ctx.activeThreadEnvironmentId}
          windowsDrivePaths={ctx.windowsDrivePaths}
        />
      )}
      {!message.streaming && (
        <SharedTooltipTrigger
          render={<p className="text-muted-foreground text-xs tabular-nums" />}
          label={formatChatTimestampTooltip(message.updatedAt, ctx.timestampFormat, m)}
        >
          {formatDayAwareTimestamp(message.updatedAt, ctx.timestampFormat, undefined, undefined, m)}
        </SharedTooltipTrigger>
      )}
    </div>
  );
}

function AssistantReplyButton({ message, itemId }: { message: ChatMessage; itemId: TurnItemId }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const { threadRef, onReplyToResponse } = ctx;
  if (!threadRef || !onReplyToResponse || !message.text.trim()) return null;

  const reply = (ownerDocument: Document) => {
    // The meta row can sit below trailing tool rows, so the message may be virtualized away.
    const source = [
      ...ownerDocument.querySelectorAll<HTMLElement>("[data-assistant-citation-source]"),
    ].find(
      (element) =>
        element.dataset.assistantCitationSource === message.id &&
        element.dataset.assistantCitationThread === threadRef.threadId &&
        element.dataset.assistantCitationEnvironment === threadRef.environmentId,
    );
    const opening = captureAssistantMessageOpening(source ?? null, stripBotMarkers(message.text));
    if (!opening) return;
    onReplyToResponse(
      responseContextRecord({
        citation: { version: 1, ...threadRef, messageId: message.id, ...opening },
        itemId,
        subagents: readResponseSubagents(threadRef, itemId),
      }),
    );
  };

  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          onClick={(event) => reply(event.currentTarget.ownerDocument)}
          aria-label={gt`Reply to this response`}
        />
      }
      label={
        <>
          <T>Reply to this response</T>
        </>
      }
    >
      <ReplyIcon className="size-3" />
    </SharedTooltipTrigger>
  );
}

function AssistantStatusBadge({ status }: { status: string }) {
  return (
    <span className="rounded-full border border-border/70 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
      {status}
    </span>
  );
}

function AssistantCopyButton({
  message,
  showCopyButton,
  streaming,
}: {
  message: ChatMessage;
  showCopyButton: boolean;
  streaming: boolean;
}) {
  const assistantCopyState = resolveAssistantMessageCopyState({
    text: message.text ?? null,
    showCopyButton,
    streaming,
  });

  if (!assistantCopyState.visible) {
    return null;
  }

  return <MessageCopyButton text={assistantCopyState.text ?? ""} variant="ghost" />;
}

export function ProposedPlanTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "proposed-plan" }>;
}) {
  const ctx = use(TimelineRowCtx);

  return (
    <div className="min-w-0 px-1 py-0.5">
      <ProposedPlanCard
        planMarkdown={row.proposedPlan.planMarkdown}
        environmentId={ctx.activeThreadEnvironmentId}
        threadRef={ctx.threadRef ?? undefined}
        cwd={ctx.markdownCwd}
        workspaceRoot={ctx.workspaceRoot}
        findActive={ctx.findActive}
        citationSource={{
          messageId: MessageId.make(row.id),
          ...(ctx.threadRef ? { threadRef: ctx.threadRef } : {}),
          itemKey: row.id,
          request: ctx.citationRequest,
          listRef: ctx.listRef,
        }}
      />
    </div>
  );
}

export function HtmlRenderTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "html-render" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const active = use(ThreadFindTimelineContext)?.activeFindMatch?.entryId === row.id;
  const { onAppFullscreenChange } = ctx;
  const onFullscreenChange = (fullscreen: boolean) => onAppFullscreenChange(row.id, fullscreen);
  const { threadRef } = ctx;
  const selectionAction = (action: typeof ctx.onCiteAssistantText) =>
    threadRef && action
      ? (text: string) => action(htmlRenderCitation(threadRef, row.id, text))
      : undefined;

  if (ctx.renderHtmlRender) {
    return <div className="min-w-0 px-1">{ctx.renderHtmlRender(row)}</div>;
  }
  return (
    <div className="html-preview-lane relative min-w-0 px-1">
      <AssistantCitationSource
        messageId={MessageId.make(row.id)}
        itemKey={row.id}
        {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
        request={ctx.citationRequest}
        listRef={ctx.listRef}
        textInFrame
      >
        <HtmlRenderFrame
          onCite={selectionAction(ctx.onCiteAssistantText)}
          onAskInSideChat={selectionAction(ctx.onAskAssistantTextInSideChat)}
          key={row.htmlRender.attachmentId}
          environmentId={ctx.activeThreadEnvironmentId}
          htmlRender={row.htmlRender}
          threadRef={ctx.threadRef ?? undefined}
          onFullscreenChange={onFullscreenChange}
        />
      </AssistantCitationSource>
      {/* The highlight observer needs a data-thread-find-text node to notice this row mounting. */}
      <span
        aria-hidden
        data-thread-find-text
        data-thread-find-visual
        className={cn(
          "pointer-events-none absolute inset-0 rounded-md",
          active &&
            "outline-2 outline-(color:--app-theme-search-match-active-background,oklch(0.774202_0.151946_74.331))",
        )}
      />
    </div>
  );
}

export function McpAppTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "mcp-app" }> }) {
  const ctx = use(TimelineRowCtx);
  const { awaitingUser } = use(TimelineRowActivityCtx);

  return (
    <div className="min-w-0 px-1">
      <McpAppFrame
        key={row.mcpApp.attachmentId}
        environmentId={ctx.activeThreadEnvironmentId}
        threadId={row.sourceThreadId}
        conversationThreadId={ctx.threadRef?.threadId ?? row.sourceThreadId}
        itemId={row.itemId}
        revision={row.revision}
        app={row.mcpApp}
        onSendMessage={ctx.onSendAppMessage}
        awaitingUser={awaitingUser}
        onFullscreenChange={(fullscreen) => ctx.onAppFullscreenChange(row.id, fullscreen)}
      />
    </div>
  );
}
