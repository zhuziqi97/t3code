import { ProviderInstanceId, ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { type ProviderOptionDescriptor } from "@t3tools/contracts/model";
import { getReasoningTraitStep } from "./TraitsPicker";
import { i18n } from "../../i18n";
import { describe, expect, it } from "vite-plus/test";

import {
  buildTraitsTriggerDisplay,
  buildUnavailableModelOptionDescriptors,
} from "./TraitsPicker.logic";

const t = i18n.getFixedT("en");

function selectDescriptor(
  id: string,
  options: ReadonlyArray<{ id: string; label: string; isDefault?: boolean }>,
  currentValue: string,
): Extract<ProviderOptionDescriptor, { type: "select" }> {
  return { id, label: id, type: "select", options: [...options], currentValue };
}

function fastModeDescriptor(
  currentValue: boolean,
): Extract<ProviderOptionDescriptor, { type: "boolean" }> {
  return { id: "fastMode", label: "Fast Mode", type: "boolean", currentValue };
}

function serviceTierDescriptor(
  currentValue: "default" | "priority" | "ultrafast" | "flex",
): Extract<ProviderOptionDescriptor, { type: "select" }> {
  return {
    id: "serviceTier",
    label: "Service Tier",
    type: "select",
    options: [
      { id: "default", label: "Standard", isDefault: true },
      { id: "priority", label: "Fast" },
      { id: "ultrafast", label: "Ultrafast" },
      { id: "flex", label: "Flex" },
    ],
    currentValue,
  };
}

const EFFORT = selectDescriptor(
  "reasoningEffort",
  [
    { id: "high", label: "High" },
    { id: "max", label: "Max" },
  ],
  "high",
);
const CONTEXT_WINDOW = selectDescriptor(
  "contextWindow",
  [
    { id: "200k", label: "200k" },
    { id: "1m", label: "1M" },
  ],
  "1m",
);

const CODEX = ProviderDriverKind.make("codex");

function display(descriptors: ReadonlyArray<ProviderOptionDescriptor>) {
  return buildTraitsTriggerDisplay(
    {
      provider: CODEX,
      descriptors,
      primarySelectDescriptorId: "reasoningEffort",
      ultrathinkPromptControlled: false,
    },
    t,
  );
}

describe("buildTraitsTriggerDisplay", () => {
  it("omits fast mode from the label entirely when it is off", () => {
    expect(display([EFFORT, fastModeDescriptor(false), CONTEXT_WINDOW])).toEqual({
      ultracode: false,
      label: "High · 1M",
      speedIcon: null,
    });
  });

  it("pairs fast mode with reasoning before the context window", () => {
    expect(display([EFFORT, fastModeDescriptor(true), CONTEXT_WINDOW])).toEqual({
      ultracode: false,
      label: "High Fast · 1M",
      speedIcon: "fast",
    });
    expect(display([EFFORT, CONTEXT_WINDOW, fastModeDescriptor(true)])).toEqual({
      ultracode: false,
      label: "High Fast · 1M",
      speedIcon: "fast",
    });
  });

  it.each(["reasoningEffort", "reasoning", "effort", "variant", "thinking"])(
    "pairs Fast with %s even when context is the primary select",
    (id) => {
      for (const speed of [fastModeDescriptor(true), serviceTierDescriptor("priority")]) {
        expect(
          buildTraitsTriggerDisplay(
            {
              provider: CODEX,
              descriptors: [
                selectDescriptor("profile", [{ id: "balanced", label: "Balanced" }], "balanced"),
                CONTEXT_WINDOW,
                { ...EFFORT, id },
                speed,
              ],
              primarySelectDescriptorId: "profile",
              ultrathinkPromptControlled: false,
            },
            t,
          ),
        ).toEqual({
          ultracode: false,
          label: "Balanced · 1M · High Fast",
          speedIcon: "fast",
        });
      }
      expect(
        buildTraitsTriggerDisplay(
          {
            provider: CODEX,
            descriptors: [CONTEXT_WINDOW, { ...EFFORT, id }, serviceTierDescriptor("ultrafast")],
            primarySelectDescriptorId: CONTEXT_WINDOW.id,
            ultrathinkPromptControlled: false,
          },
          t,
        ),
      ).toEqual({ ultracode: false, label: "1M · High Ultrafast", speedIcon: "ultrafast" });
    },
  );

  it("pairs Cursor Fast with reasoning rather than the thinking toggle", () => {
    expect(
      buildTraitsTriggerDisplay(
        {
          provider: ProviderDriverKind.make("cursor"),
          descriptors: [
            CONTEXT_WINDOW,
            { ...EFFORT, id: "reasoning_effort" },
            fastModeDescriptor(true),
            { id: "thinking", label: "Thinking", type: "boolean", currentValue: true },
          ],
          primarySelectDescriptorId: CONTEXT_WINDOW.id,
          ultrathinkPromptControlled: false,
        },
        t,
      ),
    ).toEqual({
      ultracode: false,
      label: "1M · High Fast · Thinking On",
      speedIcon: "fast",
    });
  });

  it.each([true, false])("keeps boolean thinking %s independent of Fast", (currentValue) => {
    const thinking = {
      id: "thinking",
      label: "Thinking",
      type: "boolean" as const,
      currentValue,
    };
    const label = `Thinking ${currentValue ? "On" : "Off"}`;
    expect(display([thinking, fastModeDescriptor(true)])).toEqual({
      ultracode: false,
      label: `${label} · Fast`,
      speedIcon: "fast",
    });
    expect(display([thinking, { ...EFFORT, id: "reasoning" }, fastModeDescriptor(true)])).toEqual({
      ultracode: false,
      label: `${label} · High Fast`,
      speedIcon: "fast",
    });
    expect(display([thinking, fastModeDescriptor(false)])).toEqual({
      ultracode: false,
      label: label,
      speedIcon: null,
    });
  });

  it("keeps speed separate when there is no reasoning descriptor", () => {
    expect(display([CONTEXT_WINDOW, fastModeDescriptor(true)])).toEqual({
      ultracode: false,
      label: "1M · Fast",
      speedIcon: "fast",
    });
  });

  it.each(["Low", "Medium", "High", "Extra High", "Max", "Ultra"])(
    "preserves %s reasoning with Fast across harnesses",
    (label) => {
      for (const provider of ["codex", "claudeAgent", "cursor"]) {
        expect(
          buildTraitsTriggerDisplay(
            {
              provider: ProviderDriverKind.make(provider),
              descriptors: [
                { ...EFFORT, options: [{ id: "effort", label }], currentValue: "effort" },
                fastModeDescriptor(true),
              ],
              primarySelectDescriptorId: EFFORT.id,
              ultrathinkPromptControlled: false,
            },
            t,
          ),
        ).toEqual({ ultracode: false, label: `${label} Fast`, speedIcon: "fast" });
      }
    },
  );

  it("treats Codex standard and fast service tiers as fast mode states", () => {
    expect(display([EFFORT, serviceTierDescriptor("default")])).toEqual({
      ultracode: false,
      label: "High",
      speedIcon: null,
    });
    expect(display([EFFORT, serviceTierDescriptor("priority")])).toEqual({
      ultracode: false,
      label: "High Fast",
      speedIcon: "fast",
    });
  });

  it("keeps Codex Ultrafast distinct from Fast", () => {
    expect(display([EFFORT, serviceTierDescriptor("ultrafast")])).toEqual({
      ultracode: false,
      label: "High Ultrafast",
      speedIcon: "ultrafast",
    });
  });

  it("uses Ultrafast without requiring a Fast tier", () => {
    const descriptor = serviceTierDescriptor("ultrafast");
    expect(
      display([
        EFFORT,
        { ...descriptor, options: descriptor.options.filter(({ id }) => id !== "priority") },
      ]),
    ).toEqual({ ultracode: false, label: "High Ultrafast", speedIcon: "ultrafast" });
  });

  it("keeps other Codex service tiers in the label", () => {
    expect(display([EFFORT, serviceTierDescriptor("flex")])).toEqual({
      ultracode: false,
      label: "High · Flex",
      speedIcon: null,
    });
  });

  it("keeps Standard as text for models without speed tiers", () => {
    const descriptor = serviceTierDescriptor("default");
    const nonSpeedDescriptor = {
      ...descriptor,
      options: descriptor.options.filter(({ id }) => id === "default" || id === "flex"),
    };
    expect(display([EFFORT, nonSpeedDescriptor])).toEqual({
      ultracode: false,
      label: "High · Standard",
      speedIcon: null,
    });
    expect(display([nonSpeedDescriptor])).toEqual({
      ultracode: false,
      label: "Standard",
      speedIcon: null,
    });
  });

  it("keeps the Codex service tier readable when it is the only trait", () => {
    expect(display([serviceTierDescriptor("default")])).toEqual({
      ultracode: false,
      label: "Standard",
      speedIcon: null,
    });
    expect(display([serviceTierDescriptor("priority")])).toEqual({
      ultracode: false,
      label: "Fast",
      speedIcon: "fast",
    });
  });

  it("keeps Ultrafast readable when it is the only trait", () => {
    expect(display([serviceTierDescriptor("ultrafast")])).toEqual({
      ultracode: false,
      label: "Ultrafast",
      speedIcon: "ultrafast",
    });
  });

  it("keeps non-fastMode booleans as text labels", () => {
    const thinking: Extract<ProviderOptionDescriptor, { type: "boolean" }> = {
      id: "thinking",
      label: "Thinking",
      type: "boolean",
      currentValue: true,
    };
    expect(display([EFFORT, thinking])).toEqual({
      ultracode: false,
      label: "High · Thinking On",
      speedIcon: null,
    });
  });

  it("falls back to a text label when fast mode is the only trait", () => {
    expect(display([fastModeDescriptor(true)])).toEqual({
      ultracode: false,
      label: "Fast",
      speedIcon: "fast",
    });
    expect(display([fastModeDescriptor(false)])).toEqual({
      ultracode: false,
      label: "Normal",
      speedIcon: null,
    });
  });

  it("does not add Fast to a model without a speed option", () => {
    expect(display([EFFORT, CONTEXT_WINDOW])).toEqual({
      ultracode: false,
      label: "High · 1M",
      speedIcon: null,
    });
  });

  it("stays blank when descriptors resolve to no label and there is no fast mode", () => {
    const unresolved: Extract<ProviderOptionDescriptor, { type: "select" }> = {
      id: "effort",
      label: "effort",
      type: "select",
      options: [
        { id: "low", label: "Low" },
        { id: "high", label: "High" },
      ],
    };
    expect(display([unresolved])).toEqual({ ultracode: false, label: "", speedIcon: null });
  });

  it("still renders prompt-controlled ultrathink with Fast", () => {
    expect(
      buildTraitsTriggerDisplay(
        {
          provider: CODEX,
          descriptors: [EFFORT, fastModeDescriptor(true)],
          primarySelectDescriptorId: "reasoningEffort",
          ultrathinkPromptControlled: true,
        },
        t,
      ),
    ).toEqual({ ultracode: false, label: "Ultrathink Fast", speedIcon: "fast" });
  });
});

describe("buildUnavailableModelOptionDescriptors", () => {
  it("shows only saved values without inventing alternatives", () => {
    expect(
      buildUnavailableModelOptionDescriptors([
        { id: "variant", value: "max" },
        { id: "agent", value: "build" },
        { id: "fastMode", value: true },
      ]),
    ).toEqual([
      {
        id: "variant",
        label: "Reasoning",
        type: "select",
        options: [{ id: "max", label: "max" }],
        currentValue: "max",
      },
      {
        id: "agent",
        label: "Agent",
        type: "select",
        options: [{ id: "build", label: "build" }],
        currentValue: "build",
      },
      {
        id: "fastMode",
        label: "Fast Mode",
        type: "boolean",
        currentValue: true,
      },
    ]);
  });
});

it("shows Unknown until a matching provider report provides Default", () => {
  const selection = {
    instanceId: ProviderInstanceId.make("opencode"),
    model: "ling",
    options: [],
  };
  const input = {
    provider: ProviderDriverKind.make("opencode"),
    descriptors: [
      selectDescriptor(
        "variant",
        [
          { id: "none", label: "None" },
          { id: "thinking", label: "Thinking" },
        ],
        "",
      ),
    ],
    primarySelectDescriptorId: "variant",
    ultrathinkPromptControlled: false,
    modelSelection: selection,
  };
  expect(buildTraitsTriggerDisplay(input, t).label).toBe("Unknown");
  expect(
    buildTraitsTriggerDisplay(
      {
        ...input,
        reportedModelSelection: { ...selection, options: [{ id: "variant", value: "default" }] },
      },
      t,
    ).label,
  ).toBe("Default");
});

it("cycles an arbitrary thought_level option using its native IDs", () => {
  const descriptor = {
    ...selectDescriptor(
      "vendor/depth",
      [
        { id: "low", label: "Low" },
        { id: "high", label: "High" },
      ],
      "low",
    ),
    category: "thought_level",
  };
  const input = {
    provider: ProviderDriverKind.make("acpRegistry"),
    instanceId: ProviderInstanceId.make("local"),
    model: "graded",
    models: [
      {
        slug: "graded",
        name: "Graded",
        isCustom: false,
        capabilities: { optionDescriptors: [descriptor] },
      },
    ],
    modelOptions: undefined,
    reportedModelSelection: null,
    prompt: "keep prompt",
    includePlanAgent: true,
    direction: 1 as const,
  };
  const step = getReasoningTraitStep(input);
  expect(step).toEqual({
    prompt: "keep prompt",
    modelOptions: [{ id: "vendor/depth", value: "high" }],
  });
  const nativeDefault = {
    ...input,
    model: "",
    reportedModelSelection: { instanceId: input.instanceId, model: "graded" },
  };
  expect(getReasoningTraitStep(nativeDefault)).toEqual(step);
  expect(nativeDefault.model).toBe("");
  expect(
    getReasoningTraitStep({
      ...nativeDefault,
      reportedModelSelection: { instanceId: ProviderInstanceId.make("other"), model: "graded" },
    }),
  ).toBeNull();
  expect(getReasoningTraitStep({ ...nativeDefault, model: "other-model" })).toBeNull();
});

it("localizes service tier and boolean trigger values while preserving classified strength labels and raw selections", () => {
  const zh = i18n.getFixedT("zh");
  const descriptor = {
    ...selectDescriptor("vendor/depth", [{ id: "ultra", label: "Ultra" }], "ultra"),
    category: "thought_level",
  };
  const base = {
    provider: ProviderDriverKind.make("codex"),
    primarySelectDescriptorId: descriptor.id,
    ultrathinkPromptControlled: false,
  };
  expect(
    buildTraitsTriggerDisplay(
      { ...base, descriptors: [descriptor, serviceTierDescriptor("priority")] },
      zh,
    ),
  ).toEqual({ ultracode: false, label: "Ultra 快速", speedIcon: "fast" });
  expect(
    buildTraitsTriggerDisplay({ ...base, descriptors: [fastModeDescriptor(false)] }, zh),
  ).toEqual({ ultracode: false, label: "普通", speedIcon: null });
  expect(
    buildTraitsTriggerDisplay(
      {
        ...base,
        descriptors: [
          {
            id: "toggle",
            label: "Thinking",
            category: "thought_level",
            type: "boolean",
            currentValue: true,
          },
        ],
      },
      zh,
    ),
  ).toEqual({ ultracode: false, label: "思考 开启", speedIcon: null });
  expect(descriptor.currentValue).toBe("ultra");
});

it("toggles a classified boolean from the reasoning keybinding with the native value", () => {
  expect(
    getReasoningTraitStep({
      provider: ProviderDriverKind.make("acpRegistry"),
      instanceId: ProviderInstanceId.make("local"),
      model: "boolean",
      models: [
        {
          slug: "boolean",
          name: "Boolean",
          isCustom: false,
          capabilities: {
            optionDescriptors: [
              {
                id: "vendor/toggle",
                category: "thought_level",
                label: "Thinking",
                type: "boolean",
                currentValue: false,
              },
            ],
          },
        },
      ],
      modelOptions: undefined,
      reportedModelSelection: null,
      prompt: "keep prompt",
      includePlanAgent: true,
      direction: -1,
    }),
  ).toEqual({ prompt: "keep prompt", modelOptions: [{ id: "vendor/toggle", value: true }] });
});
