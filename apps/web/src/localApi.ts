import type {
  ConfirmDialogOptions,
  ContextMenuItem,
  ContextMenuSource,
  LocalApi,
} from "@t3tools/contracts";
import { getMessages, msg } from "gt-react";

import { isWebUrl } from "./browser/webUrl";
import { requestConfirmDialog } from "./confirmDialog";
import { dismissContextMenu, showContextMenuFallback } from "./contextMenuFallback";
import { readBrowserClientSettings, writeBrowserClientSettings } from "./clientPersistenceStorage";

let cachedApi: LocalApi | undefined;

function navigateBlankExternalTab(opened: Window, url: string): void {
  opened.opener = null;
  const link = opened.document.createElement("a");
  link.href = url;
  link.rel = "noreferrer";
  opened.document.body.append(link);
  link.click();
}

export function createLocalApi(): LocalApi {
  return {
    dialogs: {
      pickFolder: async (options) => {
        if (!window.desktopBridge) return null;
        return window.desktopBridge.pickFolder(options);
      },
      confirm: async (message, options?: ConfirmDialogOptions) => {
        return requestConfirmDialog(message, options) ?? false;
      },
    },
    shell: {
      openExternal: async (url) => {
        const m = await getMessages();
        if (window.desktopBridge) {
          const opened = await window.desktopBridge.openExternal(url);
          if (!opened) {
            throw new Error(m(msg("Unable to open link.")));
          }
          return;
        }

        if (!isWebUrl(url)) throw new Error(m(msg("Unable to open link.")));
        // `noopener` makes open() return null even on success, so open a blank tab to detect a
        // blocked pop-up, then navigate it through a `noreferrer` link to keep our origin private.
        const opened = window.open("", "_blank");
        if (!opened) throw new Error(m(msg("Unable to open link.")));
        navigateBlankExternalTab(opened, url);
      },
      openSystemSettings: async (pane) => {
        const m = await getMessages();
        if (!window.desktopBridge) {
          throw new Error(m(msg("Unable to open System Settings.")));
        }
        const opened = await window.desktopBridge.openSystemSettings(pane);
        if (!opened) {
          throw new Error(m(msg("Unable to open System Settings.")));
        }
      },
    },
    contextMenu: {
      show: async <T extends string>(
        items: readonly ContextMenuItem<T>[],
        position?: { x: number; y: number },
        source?: ContextMenuSource,
      ): Promise<T | null> => {
        const m = await getMessages();
        if (window.desktopBridge) {
          return window.desktopBridge.showContextMenu(items, position, source) as Promise<T | null>;
        }
        return showContextMenuFallback(items, position, source, m);
      },
      // Unlike native menus, the DOM fallback needs dismissal when underlying state disappears.
      close: async () => {
        if (!window.desktopBridge) {
          dismissContextMenu();
        }
      },
    },
    persistence: {
      getClientSettings: async () => {
        if (window.desktopBridge) {
          return window.desktopBridge.getClientSettings();
        }
        return readBrowserClientSettings();
      },
      setClientSettings: async (settings) => {
        if (window.desktopBridge) {
          return window.desktopBridge.setClientSettings(settings);
        }
        writeBrowserClientSettings(settings);
      },
    },
  };
}

export function readLocalApi(): LocalApi | undefined {
  if (typeof window === "undefined") return undefined;
  if (cachedApi) return cachedApi;

  cachedApi = createLocalApi();
  return cachedApi;
}

export function ensureLocalApi(): LocalApi {
  const api = readLocalApi();
  if (!api) {
    throw new Error("Local API not found");
  }
  return api;
}

/**
 * Opens an external URL that resolves asynchronously. On web, reserves a blank tab during the
 * click gesture before awaiting resolution so browsers do not block the pop-up.
 */
export async function openDeferredExternalUrl(
  resolveUrl: () => Promise<string | null>,
  api: LocalApi | undefined = readLocalApi(),
): Promise<void> {
  if (!api) {
    const m = await getMessages();
    throw new Error(m(msg("Link opening is unavailable.")));
  }
  const reserveWebTab = typeof window !== "undefined" && !window.desktopBridge && api === cachedApi;
  let pending: Window | null = null;
  if (reserveWebTab) {
    pending = window.open("", "_blank");
    if (!pending) {
      const m = await getMessages();
      throw new Error(m(msg("Unable to open link.")));
    }
    pending.opener = null;
  }
  let url: string | null;
  try {
    url = await resolveUrl();
  } catch (cause) {
    pending?.close();
    throw cause;
  }
  if (url === null) {
    pending?.close();
    return;
  }
  if (pending) {
    if (!isWebUrl(url)) {
      pending.close();
      const m = await getMessages();
      throw new Error(m(msg("Unable to open link.")));
    }
    navigateBlankExternalTab(pending, url);
    return;
  }
  await api.shell.openExternal(url);
}
