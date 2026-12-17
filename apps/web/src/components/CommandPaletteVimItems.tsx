import type { VimKeyset } from "@t3tools/contracts/settings";
import { T, useGT } from "gt-react";
import { KeyboardIcon } from "lucide-react";

import { persistClientSettingsPatch, useClientSettings } from "../hooks/useSettings";
import {
  ADDON_ICON_CLASS,
  ITEM_ICON_CLASS,
  type CommandPaletteSubmenuItem,
} from "./CommandPalette.logic";

export function useCommandPaletteVimItems() {
  const vimKeyset = useClientSettings((settings) => settings.vimKeyset);
  const gt = useGT();

  const offLabel = gt({ context: "setting state, disabled" })`Off`;
  const options: ReadonlyArray<{
    readonly value: VimKeyset;
    readonly title: string;
    readonly description: string;
    readonly searchTerms: ReadonlyArray<string>;
  }> = [
    {
      value: "off",
      title: gt`Vim Mode: Off`,
      description: gt`Disable modal keyboard navigation`,
      searchTerms: ["vim", "vim mode", "off", "disable", "modal"],
    },
    {
      value: "andrii-vim",
      title: gt`Vim Mode: andrii-vim`,
      description: gt`t/n vertical, h/s horizontal, ;/, search, c cite`,
      searchTerms: ["vim", "vim mode", "andrii-vim", "andrii", "modal"],
    },
    {
      value: "vim",
      title: gt`Vim Mode: vim`,
      description: gt`j/k vertical, h/l horizontal, n/N search, c cite`,
      searchTerms: ["vim", "vim mode", "standard vim", "modal"],
    },
  ];

  const currentLabel = vimKeyset === "off" ? offLabel : vimKeyset;

  const vimModeItem: CommandPaletteSubmenuItem = {
    kind: "submenu",
    value: "action:vim-mode",
    searchTerms: ["vim", "vim mode", "andrii-vim", "modal", "keyset", "navigation", "cite"],
    title: gt`Vim mode`,
    description: currentLabel,
    icon: <KeyboardIcon className={ITEM_ICON_CLASS} />,
    addonIcon: <KeyboardIcon className={ADDON_ICON_CLASS} />,
    groups: [
      {
        value: "vim-mode",
        label: gt`Vim mode`,
        items: options.map((option) => ({
          kind: "action",
          value: `vim-mode:${option.value}`,
          title: option.title,
          description: option.description,
          searchTerms: [...option.searchTerms],
          icon: <KeyboardIcon className={ITEM_ICON_CLASS} />,
          titleTrailingContent:
            vimKeyset === option.value ? (
              <span className="text-xs text-muted-foreground/70">
                <T context="the theme or mode in use now">Current</T>
              </span>
            ) : undefined,
          run: async () => {
            await persistClientSettingsPatch({ vimKeyset: option.value });
          },
        })),
      },
    ],
  };

  return { vimModeItem };
}
