import { MACHINE_SYMBOLS } from "@t3tools/client-runtime/machine-symbols";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";

import type { AppSymbolName } from "./ui/AppSymbol";

// Kept apart from the component, which loads native views, so unit-tested modules can import it.
export const ENVIRONMENT_MACHINE_SYMBOLS: typeof MACHINE_SYMBOLS &
  Record<EnvironmentMachineKind, AppSymbolName> = MACHINE_SYMBOLS;
