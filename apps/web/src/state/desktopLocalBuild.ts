import { useAtomValue } from "@effect/atom-react";
import type { DesktopBridge, DesktopLocalBuildState } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

type DesktopLocalBuildBridge = NonNullable<DesktopBridge["localBuild"]>;

function getDesktopLocalBuildBridge(): DesktopLocalBuildBridge | undefined {
  return typeof window === "undefined" ? undefined : window.desktopBridge?.localBuild;
}

function createDesktopLocalBuildStateAtom(getBridge: () => DesktopLocalBuildBridge | undefined) {
  const updates = Stream.callback<DesktopLocalBuildState | null>((queue) =>
    Effect.gen(function* () {
      const bridge = getBridge();
      if (!bridge) {
        Queue.offerUnsafe(queue, null);
        return yield* Effect.never;
      }

      let receivedUpdate = false;
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          bridge.onStateChange((state) => {
            receivedUpdate = true;
            Queue.offerUnsafe(queue, state);
          }),
        ),
        (unsubscribe) => Effect.sync(unsubscribe),
      );

      const initialState = yield* Effect.tryPromise({
        try: () => bridge.getState(),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));

      if (!receivedUpdate && initialState !== null) {
        Queue.offerUnsafe(queue, initialState);
      }

      return yield* Effect.never;
    }),
  );

  return Atom.make(updates, { initialValue: null }).pipe(
    Atom.keepAlive,
    Atom.withLabel("desktop:local-build-state"),
  );
}

export const desktopLocalBuildStateAtom = createDesktopLocalBuildStateAtom(
  getDesktopLocalBuildBridge,
);

export function useDesktopLocalBuildState(): DesktopLocalBuildState | null {
  return AsyncResult.getOrElse(useAtomValue(desktopLocalBuildStateAtom), () => null);
}
