import type {
  ModelCapabilities,
  ProviderOptionDescriptor,
  ProviderOptionSelection,
} from "@t3tools/contracts/model";
import { getProviderOptionDescriptors, withImplicitFastModeDefault } from "@t3tools/shared/model";

const FAST_SERVICE_TIER_IDS = new Set(["priority", "fast"]);

/** Fast mode as a two-state toggle over either a boolean or a service-tier option. */
interface FastModeDescriptor {
  readonly id: string;
  readonly currentValue: boolean;
  readonly enabledValue: boolean | string;
  readonly disabledValue: boolean | string;
}

/**
 * Fork: the live fast-mode control for `/fast`, either the boolean `fastMode`
 * option or a `serviceTier` select with Fast and Standard tiers. Selections
 * resolve like the traits picker, so a provider that defaults to Fast still
 * reads as off until the user picks it.
 */
export function resolveFastModeDescriptor(input: {
  readonly capabilities: ModelCapabilities;
  readonly selections: ReadonlyArray<ProviderOptionSelection> | null | undefined;
}): FastModeDescriptor | null {
  const descriptors = getProviderOptionDescriptors({
    caps: input.capabilities,
    selections: withImplicitFastModeDefault(input.capabilities, input.selections),
  });
  const booleanDescriptor = descriptors.find(
    (descriptor): descriptor is Extract<ProviderOptionDescriptor, { type: "boolean" }> =>
      descriptor.type === "boolean" && descriptor.id === "fastMode",
  );
  if (booleanDescriptor) {
    return {
      id: booleanDescriptor.id,
      currentValue: booleanDescriptor.currentValue === true,
      enabledValue: true,
      disabledValue: false,
    };
  }

  const serviceTierDescriptor = descriptors.find(
    (descriptor): descriptor is Extract<ProviderOptionDescriptor, { type: "select" }> =>
      descriptor.type === "select" && descriptor.id === "serviceTier",
  );
  if (!serviceTierDescriptor) return null;
  const fastOption = serviceTierDescriptor.options.find(
    (option) =>
      FAST_SERVICE_TIER_IDS.has(option.id) || option.label.trim().toLowerCase() === "fast",
  );
  const standardOption =
    serviceTierDescriptor.options.find((option) => option.id === "default") ??
    serviceTierDescriptor.options.find(
      (option) => option.isDefault && option.id !== fastOption?.id,
    );
  if (!fastOption || !standardOption) return null;
  // Ultrafast is a faster fast: `/fast` reads it as on and turns it off to Standard.
  const ultrafastOption = serviceTierDescriptor.options.find(
    (option) => option.label.trim().toLowerCase() === "ultrafast",
  );

  return {
    id: serviceTierDescriptor.id,
    currentValue:
      serviceTierDescriptor.currentValue === fastOption.id ||
      (ultrafastOption !== undefined && serviceTierDescriptor.currentValue === ultrafastOption.id),
    enabledValue: fastOption.id,
    disabledValue: standardOption.id,
  };
}

/** Next selections with fast mode flipped, or null when the model has no fast control. */
export function toggleFastModeOptionSelection(input: {
  readonly capabilities: ModelCapabilities;
  readonly selections: ReadonlyArray<ProviderOptionSelection> | null | undefined;
}): ProviderOptionSelection[] | null {
  const descriptor = resolveFastModeDescriptor(input);
  if (!descriptor) return null;
  return [
    ...(input.selections ?? []).filter((selection) => selection.id !== descriptor.id),
    {
      id: descriptor.id,
      value: descriptor.currentValue ? descriptor.disabledValue : descriptor.enabledValue,
    },
  ];
}
