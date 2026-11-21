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
  return (
    <CommandDialog open={props.open} onOpenChange={props.onOpenChange}>
      <CommandDialogPopup
        aria-label={gt`Navigation command menu`}
        className="h-[min(32rem,72vh)] max-h-[min(32rem,72vh)]"
        data-command-surface="navigation"
      >
        {/* Mounted only while open, so closing resets the query and highlight
            and a closed menu never ranks thread updates. */}
        {props.open ? <NavigationCommandMenuBody {...props} /> : null}
      </CommandDialogPopup>
    </CommandDialog>
  );
}

function NavigationCommandMenuBody(props: NavigationCommandMenuProps) {
  const gt = useGT();
  const messages = useMessages();
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [highlightedIndexState, setHighlightedIndex] = useState(0);
  const listId = useId();
  const optionRefs = useRef(new Map<number, HTMLButtonElement>());
  const { environments } = useEnvironments();
  const threadSearch = useThreadSearch(
    environments
      .filter((environment) => environment.connection.phase === "connected")
      .map((environment) => environment.environmentId),
    deferredQuery,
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
    projects: props.projects,
    threads: props.threads,
    contentSnippetByThreadKey,
    ...(props.draftProjectKeys ? { draftProjectKeys: props.draftProjectKeys } : {}),
  });
  const lastIndex = Math.max(0, results.length - 1);
  const highlightedIndex = Math.min(highlightedIndexState, lastIndex);
  const isSearching = query.trim().length > 0;
  const activeOptionId = results.length > 0 ? `${listId}-option-${highlightedIndex}` : undefined;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the highlighted DOM option scrolled into view
  useLayoutEffect(() => {
    optionRefs.current.get(highlightedIndex)?.scrollIntoView({ block: "nearest" });
  }, [highlightedIndex]);

  const selectItem = (item: (typeof results)[number]) => {
    props.onOpenChange(false);
    if (item.type === "thread") void props.onSelectThread(item.ref);
    else void props.onSelectProject(item.ref);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // IME Enter confirms the composition; it must not open a result.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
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
      <div className="px-2.5 py-1.5">
        <div className="flex items-center gap-1 ps-3 text-foreground">
          <SearchIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <Input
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
            placeholder={gt`Search threads and projects`}
            role="combobox"
            size="lg"
            type="search"
            unstyled
            value={query}
          />
        </div>
      </div>
      <CommandPanel className="min-h-0 flex-1">
        <ScrollArea scrollbarGutter scrollFade>
          <div id={listId} className="h-full p-2" role="listbox">
            {results.length === 0 ? (
              <div className="flex min-h-24 items-center justify-center text-sm text-muted-foreground">
                {isSearching ? gt`No matching threads or projects.` : gt`No recent threads.`}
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
                    <MessageSquareTextIcon className="size-4 shrink-0 text-muted-foreground" />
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
        <span className="flex items-center gap-1.5">
          <CommandShortcut>Enter</CommandShortcut>
          {gt({ context: "verb, opens the highlighted result" })`Open`}
        </span>
        <span className="flex items-center gap-1.5">
          <CommandShortcut>Esc</CommandShortcut>
          {gt({ context: "verb, closes the menu" })`Close`}
        </span>
      </CommandFooter>
    </div>
  );
}
