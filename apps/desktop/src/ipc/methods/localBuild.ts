import {
  DesktopLocalBuildRestartResultSchema,
  DesktopLocalBuildStateSchema,
} from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopLocalSupervisor from "../../app/DesktopLocalSupervisor.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const getLocalBuildState = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.LOCAL_BUILD_GET_STATE_CHANNEL,
  payload: Schema.Void,
  result: DesktopLocalBuildStateSchema,
  handler: Effect.fn("desktop.ipc.localBuild.getState")(function* () {
    const supervisor = yield* DesktopLocalSupervisor.DesktopLocalSupervisor;
    return yield* supervisor.getState;
  }),
});

export const checkLocalBuildChanges = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.LOCAL_BUILD_CHECK_CHANGES_CHANNEL,
  payload: Schema.Void,
  result: DesktopLocalBuildStateSchema,
  handler: Effect.fn("desktop.ipc.localBuild.checkChanges")(function* () {
    const supervisor = yield* DesktopLocalSupervisor.DesktopLocalSupervisor;
    return yield* supervisor.checkForChanges;
  }),
});

export const restartAndApplyLocalBuild = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.LOCAL_BUILD_RESTART_AND_APPLY_CHANNEL,
  payload: Schema.Void,
  result: DesktopLocalBuildRestartResultSchema,
  handler: Effect.fn("desktop.ipc.localBuild.restartAndApply")(function* () {
    const supervisor = yield* DesktopLocalSupervisor.DesktopLocalSupervisor;
    return yield* supervisor.restartAndApply;
  }),
});

export const dismissLocalBuildRollback = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.LOCAL_BUILD_DISMISS_ROLLBACK_CHANNEL,
  payload: Schema.Void,
  result: DesktopLocalBuildStateSchema,
  handler: Effect.fn("desktop.ipc.localBuild.dismissRollback")(function* () {
    const supervisor = yield* DesktopLocalSupervisor.DesktopLocalSupervisor;
    return yield* supervisor.dismissRollback;
  }),
});
