import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { RotateCwIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { memo, useState } from "react";

import { isElectron } from "../../env";
import { m } from "../../i18n/messages";
import { useDesktopLocalBuildState } from "../../state/desktopLocalBuild";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";

export const SidebarLocalRebuildControl = memo(function SidebarLocalRebuildControl() {
  if (!isElectron) return null;
  return <SidebarLocalRebuildControlContent />;
});

function SidebarLocalRebuildControlContent() {
  const state = useDesktopLocalBuildState();
  const gt = useGT();
  const [isPending, setIsPending] = useState(false);

  if (!state || !state.supervised) return null;

  const showBuildControl =
    state.status === "changes-available" ||
    state.status === "building" ||
    state.status === "restarting" ||
    state.status === "build-failed";
  const rollback = state.rollback;

  if (!showBuildControl && rollback === null) return null;

  const isBusy = isPending || state.status === "building" || state.status === "restarting";

  const handleRestart = async () => {
    const localBuild = window.desktopBridge?.localBuild;
    if (!localBuild || isBusy) return;
    setIsPending(true);
    const settled = await settlePromise(() => localBuild.restartAndApply());
    setIsPending(false);
    if (settled._tag === "Failure") {
      const error = squashAtomCommandFailure(settled);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not restart local build`,
          description: thrownErrorMessage(error, m) ?? gt`An unexpected error occurred.`,
        }),
      );
      return;
    }
    if (!settled.value.accepted) {
      const errorMessage = settled.value.state.errorMessage ?? gt`Local build failed.`;
      const detail = settled.value.state.errorLogPath
        ? gt`${{ message: errorMessage }} (Log: ${{ logPath: settled.value.state.errorLogPath }})`
        : errorMessage;
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Local rebuild failed`,
          description: detail,
        }),
      );
    }
  };

  const handleDismissRollback = () => {
    const localBuild = window.desktopBridge?.localBuild;
    if (!localBuild) return;
    void localBuild.dismissRollback();
  };

  const fallbackBuildError = gt`Local build failed.`;
  const buildErrorMessage = state.errorMessage ?? fallbackBuildError;
  const buildTooltip =
    state.status === "build-failed"
      ? state.errorLogPath
        ? gt`${{ message: buildErrorMessage }} (Log: ${{ logPath: state.errorLogPath }})`
        : (state.errorMessage ?? gt`Local build failed. Click to retry.`)
      : gt`Rebuild and restart T3 Code from the local checkout. Rolls back automatically if startup fails.`;

  const rollbackLabel = gt`Rolled back to previous build`;

  return (
    <>
      {rollback !== null ? (
        <Popover>
          <div className="group/local-rollback relative mx-(--sidebar-row-content-inset) shrink-0">
            <SharedTooltipTrigger
              render={
                <PopoverTrigger
                  render={
                    <Button
                      variant="warning-outline"
                      size="compact"
                      className="w-full justify-start"
                    />
                  }
                />
              }
              label={rollbackLabel}
              align="start"
            >
              <TriangleAlertIcon />
              <span className="mr-5 min-w-0 truncate">{rollbackLabel}</span>
            </SharedTooltipTrigger>
            <span className="absolute inset-y-0 right-1 flex items-center opacity-0 transition-opacity focus-within:opacity-100 group-hover/local-rollback:opacity-100 pointer-coarse:opacity-100">
              <Button
                variant="ghost-warning"
                size="icon-tiny"
                aria-label={gt`Dismiss rollback notice`}
                onClick={handleDismissRollback}
              >
                <XIcon className="size-3" />
              </Button>
            </span>
          </div>
          <PopoverPopup side="top" align="start" padding="compact" width="sm">
            <div className="flex flex-col gap-1.5 text-xs">
              <PopoverTitle>
                <T>Rolled back to previous build</T>
              </PopoverTitle>
              <p className="break-words text-muted-foreground">{rollback.reason}</p>
              {rollback.logPath ? (
                <p className="break-all font-mono text-2xs text-muted-foreground">
                  {rollback.logPath}
                </p>
              ) : null}
              <div className="mt-1 flex justify-end">
                <Button size="xs" variant="outline" onClick={handleDismissRollback}>
                  <T>Dismiss</T>
                </Button>
              </div>
            </div>
          </PopoverPopup>
        </Popover>
      ) : null}

      {showBuildControl ? (
        <div className="mx-(--sidebar-row-content-inset) shrink-0">
          <SharedTooltipTrigger
            render={
              <Button
                variant={state.status === "build-failed" ? "destructive-outline" : "outline"}
                size="compact"
                className="w-full justify-start"
                disabled={isBusy}
                onClick={() => void handleRestart()}
              />
            }
            label={buildTooltip}
            align="start"
          >
            {isBusy ? (
              <Spinner size="sm" />
            ) : state.status === "build-failed" ? (
              <TriangleAlertIcon />
            ) : (
              <RotateCwIcon />
            )}
            <span className="min-w-0 truncate">
              {state.status === "restarting" ? (
                <T>Restarting…</T>
              ) : state.status === "building" || isPending ? (
                <T>Building local changes…</T>
              ) : state.status === "build-failed" ? (
                <T>Retry local rebuild</T>
              ) : (
                <T>Restart &amp; apply changes</T>
              )}
            </span>
          </SharedTooltipTrigger>
        </div>
      ) : null}
    </>
  );
}
