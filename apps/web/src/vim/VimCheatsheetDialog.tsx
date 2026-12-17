import { T, useGT, useMessages } from "gt-react";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { isMacPlatform } from "~/lib/utils";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Kbd, KbdGroup } from "~/components/ui/kbd";
import {
  formatVimKeySequence,
  keysForVimCommand,
  VIM_CHEATSHEET_SECTIONS,
  type VimActiveKeyset,
} from "./vimKeymap";
import { getVimRuntimeStore, setVimCheatsheetOpen } from "./vimEngine";
import { useVimStore } from "./useVimCommands";

export function VimCheatsheetDialog({ keyset }: { readonly keyset: VimActiveKeyset }) {
  const gt = useGT();
  const messages = useMessages();
  const view = useOwnerWindow();
  const open = useVimStore(getVimRuntimeStore(view)).cheatsheetOpen;
  const isMac = typeof navigator !== "undefined" && isMacPlatform(navigator.platform);

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => setVimCheatsheetOpen(nextOpen, view)}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{gt`Vim Mode (${{ keyset }})`}</DialogTitle>
          <DialogDescription>
            <T>
              Prefix motions with a count (e.g. 3t or 5j). Press Esc in the composer to return to
              Normal mode.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            {VIM_CHEATSHEET_SECTIONS.map((section) => (
              <section key={section.id} className="space-y-2">
                <h3 className="text-xs font-medium text-foreground">{messages(section.title)}</h3>
                <dl className="space-y-1.5">
                  {section.items.map((item) => {
                    const resolved = keysForVimCommand(item, keyset, isMac);
                    const shown = resolved.slice(0, 2);
                    return (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-3 text-xs"
                      >
                        <dt className="min-w-0 truncate text-muted-foreground">
                          {messages(item.label)}
                        </dt>
                        <dd className="flex shrink-0 items-center gap-1.5">
                          {shown.map((sequence, seqIndex) => (
                            <span key={sequence} className="inline-flex items-center gap-1">
                              {seqIndex > 0 ? (
                                <span className="text-3xs text-muted-foreground/60">/</span>
                              ) : null}
                              <KbdGroup>
                                {formatVimKeySequence(sequence)
                                  .reduce<Array<{ readonly id: string; readonly label: string }>>(
                                    (acc, label) => {
                                      const count = acc.filter(
                                        (entry) => entry.label === label,
                                      ).length;
                                      acc.push({ id: `${sequence}:${label}:${count}`, label });
                                      return acc;
                                    },
                                    [],
                                  )
                                  .map((entry) => (
                                    <Kbd key={entry.id}>{entry.label}</Kbd>
                                  ))}
                              </KbdGroup>
                            </span>
                          ))}
                        </dd>
                      </div>
                    );
                  })}
                </dl>
              </section>
            ))}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
