import { createContext, use, useEffect, useRef, type ReactNode, type ComponentProps } from "react";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { registerThreadFindVimBridge } from "~/vim/vimActionsBridge";
import { BackgroundThreadContext } from "./backgroundThread";
import { useThreadFind } from "./useThreadFind";
import { ThreadFindBar } from "./ThreadFindBar";
import { ChatCanvas } from "./ChatCanvas";

type Find = ReturnType<typeof useThreadFind>;
export const ThreadFindTimelineContext = createContext<Find["timelineProps"] | null>(null);
const ThreadFindBarContext = createContext<Find["barProps"] | null>(null);

export function ThreadFindCanvas({
  embedded = false,
  findOptions,
  ...canvasProps
}: ComponentProps<typeof ChatCanvas> & {
  embedded?: boolean;
  findOptions: Parameters<typeof useThreadFind>[0];
}) {
  return (
    <ThreadFindProvider embedded={embedded} {...findOptions}>
      <ChatCanvas {...canvasProps} />
    </ThreadFindProvider>
  );
}

/** Owns search updates below the chat view so cycling does not rerender the composer and panels. */
function ThreadFindProvider({
  children,
  embedded = false,
  ...options
}: Parameters<typeof useThreadFind>[0] & { children: ReactNode; embedded?: boolean }) {
  const find = useThreadFind(options);
  const view = useOwnerWindow();
  const backgroundThread = use(BackgroundThreadContext);
  const barPropsRef = useRef(find.barProps);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- exposes active thread-find controls to the Vim key engine without re-registering listeners on every match step
  useEffect(() => {
    barPropsRef.current = find.barProps;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the foreground thread-find handle with the Vim actions bridge
  useEffect(() => {
    if (embedded || backgroundThread) return;
    return registerThreadFindVimBridge(
      {
        nextMatch: () => barPropsRef.current.onStep(1),
        previousMatch: () => barPropsRef.current.onStep(-1),
        hasMatches: () =>
          barPropsRef.current.open &&
          barPropsRef.current.matchCount > 0 &&
          barPropsRef.current.counting !== true,
        isOpen: () => barPropsRef.current.open,
        close: () => barPropsRef.current.onClose(),
      },
      view,
    );
  }, [embedded, backgroundThread, view]);
  return (
    <ThreadFindBarContext value={find.barProps}>
      <ThreadFindTimelineContext value={find.timelineProps}>{children}</ThreadFindTimelineContext>
    </ThreadFindBarContext>
  );
}

export function ThreadFind({
  onClose,
  stepRef,
}: Pick<ComponentProps<typeof ThreadFindBar>, "onClose" | "stepRef">) {
  const bar = use(ThreadFindBarContext);
  if (!bar) return null;
  return (
    <ThreadFindBar
      {...bar}
      stepRef={stepRef}
      onClose={() => {
        bar.onClose();
        onClose();
      }}
    />
  );
}
