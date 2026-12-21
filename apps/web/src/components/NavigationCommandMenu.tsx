import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react";
import { FolderIcon, MessageSquareTextIcon, SearchIcon } from "lucide-react";
import { threadSearchMatchKey } from "@t3tools/client-runtime/state/thread-search";
import {
  useDeferredValue,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";

import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { buildNavigationCommandResults } from "./NavigationCommandMenu.logic";
import { ThreadRowLeadingStatus, ThreadRowTrailingStatus } from "./ThreadStatusIndicators";
import {
  CommandDialog,
  CommandDialogPopup,
  CommandFooter,
  CommandPanel,
  CommandShortcut,
} from "./ui/command";
import { Input } from "./ui/input";
import { ScrollArea } from "./ui/scroll-area";
import { useEnvironments } from "../state/environments";
import { useThreadSearch } from "../state/queries";
import { effectiveThreadBot } from "@t3tools/contracts/orchestrationV2";
import { BotIcon } from "lucide-react";
import { cn } from "~/lib/utils";
import {
  readNavigationCommandScope,
  resolveNavigationScopeArrowKey,
  writeNavigationCommandScope,
  type NavigationCommandScope,
} from "./NavigationCommandMenu.logic";

interface NavigationCommandMenuProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly projects: readonly EnvironmentProject[];
  readonly threads: readonly EnvironmentThreadShell[];
  readonly draftProjectKeys?: ReadonlySet<string>;
  readonly onSelectThread: (ref: ScopedThreadRef) => void | Promise<void>;
  readonly onSelectProject: (ref: ScopedProjectRef) => void | Promise<void>;
}

export function NavigationCommandMenu(props: NavigationCommandMenuProps) {
  const gt = useGT();
  const [scope, setScope] = useState<NavigationCommandScope>(readNavigationCommandScope);
  const handleScopeChange = (nextScope: NavigationCommandScope) => {
    setScope(nextScope);
    writeNavigationCommandScope(nextScope);
  };
  return (
    <CommandDialog open={props.open} onOpenChange={props.onOpenChange}>
      <CommandDialogPopup
        aria-label={gt`Navigation command menu`}
        className="h-[min(32rem,72vh)] max-h-[min(32rem,72vh)]"
        data-command-surface="navigation"
      >
        {/* Mounted only while open, so closing resets the query and highlight
            and a closed menu never ranks thread updates. */}
        {props.open ? (
          <NavigationCommandMenuBody {...props} onScopeChange={handleScopeChange} scope={scope} />
        ) : null}
      </CommandDialogPopup>
    </CommandDialog>
  );
}

interface NavigationCommandMenuBodyProps extends NavigationCommandMenuProps {
  readonly scope: NavigationCommandScope;
  readonly onScopeChange: (scope: NavigationCommandScope) => void;
}

function NavigationCommandMenuBody(props: NavigationCommandMenuBodyProps) {
  const gt = useGT();
  const messages = useMessages();
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [highlightedIndexState, setHighlightedIndex] = useState(0);
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef(new Map<number, HTMLButtonElement>());
  const { environments } = useEnvironments();
  const threadSearch = useThreadSearch(
    environments
      .filter((environment) => environment.connection.phase === "connected")
      .map((environment) => environment.environmentId),
    deferredQuery,
    { botFilter: props.scope === "bots" ? "only" : "exclude" },
  );
  const contentSnippetByThreadKey = new Map(
    threadSearch.matches.flatMap((match) =>
      match.source === "user" || match.source === "assistant"
        ? [[threadSearchMatchKey(match), match.snippet] as const]
        : [],
    ),
  );
  const results = buildNavigationCommandResults({
    query: deferredQuery,
    scope: props.scope,
    projects: props.projects,
    threads: props.threads,
    contentSnippetByThreadKey,
    ...(props.draftProjectKeys ? { draftProjectKeys: props.draftProjectKeys } : {}),
  });
  const lastIndex = Math.max(0, results.length - 1);
  const highlightedIndex = Math.min(highlightedIndexState, lastIndex);
  const isSearching = query.trim().length > 0;
  const activeOptionId = results.length > 0 ? `${listId}-option-${highlightedIndex}` : undefined;
  const emptyMessage =
    props.scope === "bots"
      ? isSearching
        ? gt`No matching bots.`
        : gt`No bots.`
      : isSearching
        ? gt`No matching threads or projects.`
        : gt`No recent threads.`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the highlighted DOM option scrolled into view
  useLayoutEffect(() => {
    optionRefs.current.get(highlightedIndex)?.scrollIntoView({ block: "nearest" });
  }, [highlightedIndex]);

  const selectScope = (
    nextScope: NavigationCommandScope,
    options?: { readonly focusInput?: boolean },
  ) => {
    if (nextScope !== props.scope) {
      props.onScopeChange(nextScope);
      setHighlightedIndex(0);
    }
    if (options?.focusInput) {
      inputRef.current?.focus();
    }
  };

  const selectItem = (item: (typeof results)[number]) => {
    props.onOpenChange(false);
    if (item.type === "thread") void props.onSelectThread(item.ref);
    else void props.onSelectProject(item.ref);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // IME Enter confirms the composition; it must not open a result.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (
      (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey
    ) {
      const resolution = resolveNavigationScopeArrowKey({
        key: event.key,
        scope: props.scope,
        queryLength: query.length,
        selectionStart: event.currentTarget.selectionStart,
        selectionEnd: event.currentTarget.selectionEnd,
      });
      if (resolution.handled) {
        event.preventDefault();
        selectScope(resolution.nextScope);
      }
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlightedIndex(Math.min(highlightedIndex + 1, lastIndex));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlightedIndex(Math.max(0, highlightedIndex - 1));
    } else if (event.key === "Home") {
      event.preventDefault();
      setHighlightedIndex(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setHighlightedIndex(lastIndex);
    } else if (event.key === "Enter") {
      const item = results[highlightedIndex];
      if (!item) return;
      event.preventDefault();
      selectItem(item);
    } else if (event.key === "Escape") {
      event.preventDefault();
      props.onOpenChange(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col" onKeyDown={(event) => event.stopPropagation()}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-2.5 py-1.5">
        <div className="flex min-w-40 flex-1 items-center gap-1 ps-3 text-foreground">
          <SearchIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <Input
            ref={inputRef}
            aria-activedescendant={activeOptionId}
            aria-autocomplete="list"
            aria-controls={listId}
            aria-expanded={props.open}
            autoFocus
            className="min-w-0 flex-1"
            nativeInput
            onChange={(event) => {
              setQuery(event.target.value);
              setHighlightedIndex(0);
            }}
            onKeyDown={onKeyDown}
            placeholder={props.scope === "bots" ? gt`Search bots` : gt`Search threads and projects`}
            role="combobox"
            size="lg"
            type="search"
            unstyled
            value={query}
          />
        </div>
        <div
          aria-label={gt`Search scope`}
          className="relative me-1 grid shrink-0 grid-cols-2 items-center rounded-lg bg-foreground/[0.06] p-0.5 dark:bg-foreground/[0.08]"
          data-scope={props.scope}
          data-slot="navigation-scope-slider"
          role="radiogroup"
        >
          <span
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute inset-y-0.5 start-0.5 w-[calc(50%-0.125rem)] rounded-md bg-background shadow-xs/10 ring-1 ring-foreground/[0.06] transition-transform duration-150 ease-out motion-reduce:transition-none dark:bg-foreground/[0.14] dark:ring-foreground/[0.08]",
              props.scope === "bots"
                ? "ltr:translate-x-full rtl:-translate-x-full"
                : "translate-x-0",
            )}
            data-slot="navigation-scope-thumb"
          />
          <button
            aria-checked={props.scope === "threads"}
            className={cn(
              "relative z-10 flex h-6.5 cursor-pointer select-none items-center justify-center rounded-md px-2.5 text-xs font-medium whitespace-nowrap outline-none transition-colors",
              props.scope === "threads"
                ? "text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
            data-active={props.scope === "threads" || undefined}
            data-scope-option="threads"
            onClick={() => selectScope("threads", { focusInput: true })}
            onMouseDown={(event) => event.preventDefault()}
            role="radio"
            tabIndex={-1}
            type="button"
          >
            {gt({ context: "search scope tab for regular threads and projects" })`Threads`}
          </button>
          <button
            aria-checked={props.scope === "bots"}
            className={cn(
              "relative z-10 flex h-6.5 cursor-pointer select-none items-center justify-center rounded-md px-2.5 text-xs font-medium whitespace-nowrap outline-none transition-colors",
              props.scope === "bots"
                ? "text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
            data-active={props.scope === "bots" || undefined}
            data-scope-option="bots"
            onClick={() => selectScope("bots", { focusInput: true })}
            onMouseDown={(event) => event.preventDefault()}
            role="radio"
            tabIndex={-1}
            type="button"
          >
            {gt({ context: "search scope tab for bot threads" })`Bots`}
          </button>
        </div>
      </div>
      <CommandPanel className="min-h-0 flex-1">
        <ScrollArea scrollbarGutter scrollFade>
          <div id={listId} className="h-full p-2" role="listbox">
            {results.length === 0 ? (
              <div className="flex min-h-24 items-center justify-center text-sm text-muted-foreground">
                {emptyMessage}
              </div>
            ) : null}
            {results.map((item, index) => {
              const highlighted = index === highlightedIndex;
              return (
                <button
                  key={`${item.type}:${item.ref.environmentId}:${item.type === "thread" ? item.ref.threadId : item.ref.projectId}`}
                  ref={(element) => {
                    if (element) optionRefs.current.set(index, element);
                    else optionRefs.current.delete(index);
                  }}
                  id={`${listId}-option-${index}`}
                  aria-selected={highlighted}
                  className="flex min-h-10 w-full cursor-pointer items-center gap-3 rounded-sm px-2 py-1.5 text-left outline-none transition-colors hover:bg-accent/70 data-[highlighted=true]:bg-accent"
                  data-highlighted={highlighted}
                  onClick={() => selectItem(item)}
                  onMouseDown={(event) => event.preventDefault()}
                  role="option"
                  type="button"
                >
                  {item.type === "thread" ? (
                    effectiveThreadBot(item.thread) !== undefined ? (
                      <BotIcon className="size-4 shrink-0 text-muted-foreground" />
                    ) : (
                      <MessageSquareTextIcon className="size-4 shrink-0 text-muted-foreground" />
                    )
                  ) : (
                    <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
                      {item.type === "thread" ? (
                        <ThreadRowLeadingStatus thread={item.thread} />
                      ) : null}
                      <span className="truncate">{item.title}</span>
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {item.type === "thread" ? item.projectTitle : item.workspaceRoot}
                    </span>
                  </span>
                  {item.type === "thread" ? (
                    <span className="flex shrink-0 items-center gap-2">
                      <ThreadRowTrailingStatus thread={item.thread} />
                      <span className="text-xs text-muted-foreground">
                        {formatRelativeTimeLabel(item.recencyAt, messages)}
                      </span>
                    </span>
                  ) : (
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {item.hasDraft ? gt`Open draft` : gt`New thread`}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </ScrollArea>
      </CommandPanel>
      <CommandFooter>
        <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="flex items-center gap-1.5">
            <CommandShortcut>Enter</CommandShortcut>
            {gt({ context: "verb, opens the highlighted result" })`Open`}
          </span>
          <span className="flex items-center gap-1.5">
            <CommandShortcut>←+→</CommandShortcut>
            {gt({ context: "verb, switches the search scope between Threads and Bots" })`Switch`}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          <CommandShortcut>Esc</CommandShortcut>
          {gt({ context: "verb, closes the menu" })`Close`}
        </span>
      </CommandFooter>
    </div>
  );
}
