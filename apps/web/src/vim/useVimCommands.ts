import { useEffect, useRef, useSyncExternalStore } from "react";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { registerVimCommandScope, type VimCommand, type VimStore } from "./vimEngine";

export function useVimStore<T>(store: VimStore<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

/** Registers scoped Vim commands while mounted and active. Later scopes take precedence. */
export function useVimCommands(commands: ReadonlyArray<VimCommand>, active = true): void {
  const view = useOwnerWindow();
  const scopeRef = useRef<ReturnType<typeof registerVimCommandScope> | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this component's Vim command scope at the top of the LIFO stack whenever active
  useEffect(() => {
    if (!active) return;
    const scope = registerVimCommandScope([], view);
    scopeRef.current = scope;
    return () => {
      scope.dispose();
      if (scopeRef.current === scope) scopeRef.current = null;
    };
  }, [active, view]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the registered Vim command handlers synchronized with the latest render closures
  useEffect(() => {
    if (active) {
      scopeRef.current?.update(commands);
    }
  });
}
