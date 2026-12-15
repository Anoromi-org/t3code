import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { create } from "zustand";

interface BotDialogState {
  readonly addBotDialogOpen: boolean;
  readonly configBotRef: ScopedThreadRef | null;
  openAddBotDialog: () => void;
  closeAddBotDialog: () => void;
  openBotConfig: (ref: ScopedThreadRef) => void;
  closeBotConfig: () => void;
}

export const useBotDialogStore = create<BotDialogState>((set) => ({
  addBotDialogOpen: false,
  configBotRef: null,
  openAddBotDialog: () => set({ addBotDialogOpen: true, configBotRef: null }),
  closeAddBotDialog: () => set({ addBotDialogOpen: false }),
  openBotConfig: (ref) => set({ configBotRef: ref, addBotDialogOpen: false }),
  closeBotConfig: () => set({ configBotRef: null }),
}));
