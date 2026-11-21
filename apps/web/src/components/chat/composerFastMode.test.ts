import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { getComposerProviderState } from "./composerProviderState";
import { resolveFastModeDescriptor, toggleFastModeOptionSelection } from "./composerFastMode";

const capabilities = {
  optionDescriptors: [
    {
      id: "effort",
      label: "Reasoning",
      type: "select" as const,
      options: [
        { id: "normal", label: "Normal", isDefault: true },
        { id: "high", label: "High" },
      ],
    },
    {
      id: "serviceTier",
      label: "Service Tier",
      type: "select" as const,
      options: [
        { id: "default", label: "Standard", isDefault: true },
        { id: "priority", label: "Fast" },
      ],
      currentValue: "default",
    },
  ],
};

// Cursor ACP reports Fast as the provider default.
const fastByDefaultCapabilities = {
  optionDescriptors: [
    { id: "fastMode", label: "Fast mode", type: "boolean" as const, currentValue: true },
  ],
};

describe("fast mode", () => {
  it("finds fast mode on a service-tier select", () => {
    expect(resolveFastModeDescriptor({ capabilities, selections: undefined })).toMatchObject({
      id: "serviceTier",
      currentValue: false,
      enabledValue: "priority",
      disabledValue: "default",
    });
  });

  it("toggles fast mode while preserving unrelated selections", () => {
    const selections = [
      { id: "effort", value: "high" },
      { id: "contextWindow", value: "long" },
    ];
    const enabled = toggleFastModeOptionSelection({ capabilities, selections });
    expect(enabled).toEqual([...selections, { id: "serviceTier", value: "priority" }]);
    expect(toggleFastModeOptionSelection({ capabilities, selections: enabled })).toEqual([
      ...selections,
      { id: "serviceTier", value: "default" },
    ]);
  });

  it("reads Ultrafast as on and turns it off to Standard", () => {
    const tiers = {
      optionDescriptors: [
        {
          id: "serviceTier",
          label: "Service Tier",
          type: "select" as const,
          options: [
            { id: "default", label: "Standard", isDefault: true },
            { id: "priority", label: "Fast" },
            { id: "ultra", label: "Ultrafast" },
          ],
        },
      ],
    };
    const selections = [{ id: "serviceTier", value: "ultra" }];
    expect(resolveFastModeDescriptor({ capabilities: tiers, selections })).toMatchObject({
      currentValue: true,
      enabledValue: "priority",
    });
    expect(toggleFastModeOptionSelection({ capabilities: tiers, selections })).toEqual([
      { id: "serviceTier", value: "default" },
    ]);
  });

  it("does not claim fast mode when the model has no live descriptor", () => {
    expect(
      toggleFastModeOptionSelection({
        capabilities: { optionDescriptors: capabilities.optionDescriptors.slice(0, 1) },
        selections: [{ id: "effort", value: "high" }],
      }),
    ).toBeNull();
  });

  it("does not claim a non-boolean descriptor named fastMode", () => {
    expect(
      toggleFastModeOptionSelection({
        capabilities: {
          optionDescriptors: [
            {
              id: "fastMode",
              label: "Fast mode",
              type: "select",
              options: [{ id: "fast", label: "Fast", isDefault: true }],
            },
          ],
        },
        selections: [],
      }),
    ).toBeNull();
  });

  it("keeps legacy boolean fast-mode descriptors working", () => {
    const legacyCapabilities = {
      optionDescriptors: [
        { id: "fastMode", label: "Fast mode", type: "boolean" as const, currentValue: false },
      ],
    };
    expect(
      toggleFastModeOptionSelection({ capabilities: legacyCapabilities, selections: [] }),
    ).toEqual([{ id: "fastMode", value: true }]);
  });

  it("does not infer fast mode from a service tier without a fast option", () => {
    expect(
      toggleFastModeOptionSelection({
        capabilities: {
          optionDescriptors: [
            {
              id: "serviceTier",
              label: "Service Tier",
              type: "select",
              options: [
                { id: "default", label: "Standard", isDefault: true },
                { id: "flex", label: "Flex" },
              ],
            },
          ],
        },
        selections: [],
      }),
    ).toBeNull();
  });
});

describe("fast mode with the implicit Normal default", () => {
  it("reads a provider's Fast default as off until the user chooses it", () => {
    expect(
      resolveFastModeDescriptor({ capabilities: fastByDefaultCapabilities, selections: undefined }),
    ).toMatchObject({ id: "fastMode", currentValue: false });
    expect(
      toggleFastModeOptionSelection({
        capabilities: fastByDefaultCapabilities,
        selections: undefined,
      }),
    ).toEqual([{ id: "fastMode", value: true }]);
  });

  it("turns off an explicit Fast selection", () => {
    expect(
      toggleFastModeOptionSelection({
        capabilities: fastByDefaultCapabilities,
        selections: [{ id: "fastMode", value: true }],
      }),
    ).toEqual([{ id: "fastMode", value: false }]);
  });

  it("agrees with the composer's dispatch options for a new chat", () => {
    const models = [
      {
        slug: "composer-2",
        name: "Composer 2",
        isCustom: false,
        capabilities: fastByDefaultCapabilities,
      },
    ];
    const dispatch = getComposerProviderState({
      provider: ProviderDriverKind.make("cursor"),
      model: "composer-2",
      models,
      modelOptions: undefined,
    }).modelOptionsForDispatch;
    const enabled = toggleFastModeOptionSelection({
      capabilities: fastByDefaultCapabilities,
      selections: dispatch,
    });
    expect(enabled).toEqual([{ id: "fastMode", value: true }]);
    expect(
      getComposerProviderState({
        provider: ProviderDriverKind.make("cursor"),
        model: "composer-2",
        models,
        modelOptions: enabled,
      }).modelOptionsForDispatch,
    ).toEqual([{ id: "fastMode", value: true }]);
  });
});
