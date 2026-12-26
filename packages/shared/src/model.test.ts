import { describe, expect, it } from "vite-plus/test";
import type { ModelCapabilities } from "@t3tools/contracts/model";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import {
  applyClaudePromptEffortPrefix,
  buildExplicitProviderOptionSelectionsFromDescriptors,
  buildProviderOptionSelectionsFromDescriptors,
  DEFAULT_VARIANT_CHOICE_ID,
  getProviderOptionCurrentLabel,
  getProviderOptionCurrentValue,
  createModelCapabilities,
  createModelSelection,
  getProviderOptionDescriptors,
  readCustomModelEntries,
  mergeCustomModels,
  toCustomModelSetting,
  modelSelectionsEqual,
  resolveNativeDefaultModelSelection,
  pickModelSelection,
  withImplicitFastModeDefault,
} from "./model.ts";

const codexCaps: ModelCapabilities = createModelCapabilities({
  optionDescriptors: [
    {
      id: "reasoningEffort",
      label: "Reasoning",
      type: "select",
      options: [
        { id: "xhigh", label: "Extra High" },
        { id: "high", label: "High", isDefault: true },
      ],
      currentValue: "high",
    },
    {
      id: "fastMode",
      label: "Fast Mode",
      type: "boolean",
    },
  ],
});

describe("new-conversation native defaults", () => {
  const instanceId = ProviderInstanceId.make("account_instance");
  const selection = { instanceId, model: null };
  const model = {
    slug: "native/model",
    name: "Native",
    isCustom: false,
    isDefault: true,
    capabilities: codexCaps,
  };

  it("uses the marked model and known effort without enabling other traits", () => {
    expect(
      resolveNativeDefaultModelSelection(selection, [
        { ...model, slug: "unrelated/first", isDefault: false },
        model,
      ]),
    ).toEqual({
      instanceId,
      model: "native/model",
      options: [{ id: "reasoningEffort", value: "high" }],
    });
  });

  it("leaves unknown models and unknown effort to native execution", () => {
    expect(resolveNativeDefaultModelSelection(selection, [])).toBe(selection);
    expect(resolveNativeDefaultModelSelection(selection, [{ ...model, isDefault: false }])).toBe(
      selection,
    );
    expect(
      resolveNativeDefaultModelSelection(selection, [{ ...model, capabilities: null }]),
    ).toEqual({ instanceId, model: "native/model" });
    expect(
      resolveNativeDefaultModelSelection(selection, [
        {
          ...model,
          capabilities: {
            optionDescriptors: [
              {
                id: "effort",
                label: "Effort",
                type: "select",
                options: [{ id: "high", label: "High" }],
              },
            ],
          },
        },
      ]),
    ).toEqual({ instanceId, model: "native/model" });
  });

  it("keeps an explicit model and explicit options authoritative", () => {
    const chosen = {
      instanceId,
      model: "saved/model",
      options: [{ id: "reasoningEffort", value: "opaque" }],
    };
    expect(resolveNativeDefaultModelSelection(chosen, [model])).toBe(chosen);
    expect(resolveNativeDefaultModelSelection({ ...chosen, model: null }, [model])).toEqual({
      ...chosen,
      model: "native/model",
    });
  });

  it("keeps a provider-advertised default alias as a real catalog choice", () => {
    expect(resolveNativeDefaultModelSelection(selection, [{ ...model, slug: "default" }])).toEqual({
      instanceId,
      model: "default",
      options: [{ id: "reasoningEffort", value: "high" }],
    });
  });

  it("preserves native boolean thinking and omits invalid or prompt-only defaults", () => {
    expect(
      resolveNativeDefaultModelSelection(selection, [
        {
          ...model,
          capabilities: {
            optionDescriptors: [
              { id: "thinking", label: "Thinking", type: "boolean", currentValue: false },
              {
                id: "effort",
                label: "Effort",
                type: "select",
                currentValue: "ultrathink",
                promptInjectedValues: ["ultrathink"],
                options: [{ id: "ultrathink", label: "Ultrathink" }],
              },
              {
                id: "reasoningEffort",
                label: "Reasoning",
                type: "select",
                currentValue: "stale",
                options: [{ id: "low", label: "Low" }],
              },
            ],
          },
        },
      ]),
    ).toEqual({ instanceId, model: "native/model", options: [{ id: "thinking", value: false }] });
  });
});

describe("descriptor helpers", () => {
  it("builds dispatch options only from explicit selections", () => {
    const descriptors = getProviderOptionDescriptors({
      caps: codexCaps,
      selections: [{ id: "fastMode", value: true }],
    });

    expect(buildExplicitProviderOptionSelectionsFromDescriptors(descriptors, undefined)).toBe(
      undefined,
    );
    expect(
      buildExplicitProviderOptionSelectionsFromDescriptors(descriptors, [
        { id: "fastMode", value: true },
      ]),
    ).toEqual([{ id: "fastMode", value: true }]);
  });

  it("dispatches an old Ultracode effort as Extra High with the Ultracode toggle", () => {
    const legacy = [{ id: "effort", value: "ultracode" }];
    const descriptors = getProviderOptionDescriptors({
      caps: createModelCapabilities({
        optionDescriptors: [
          {
            id: "effort",
            label: "Reasoning",
            type: "select",
            options: [
              { id: "high", label: "High", isDefault: true },
              { id: "xhigh", label: "Extra High" },
            ],
          },
          { id: "ultracode", label: "Ultracode", type: "boolean" },
        ],
      }),
      selections: legacy,
    });

    expect(buildExplicitProviderOptionSelectionsFromDescriptors(descriptors, legacy)).toEqual([
      { id: "effort", value: "xhigh" },
      { id: "ultracode", value: true },
    ]);
    expect(
      buildExplicitProviderOptionSelectionsFromDescriptors(descriptors, [
        ...legacy,
        { id: "ultracode", value: false },
        { id: "nativeOption", value: "raw-value" },
      ]),
    ).toEqual([
      { id: "effort", value: "xhigh" },
      { id: "ultracode", value: false },
      { id: "nativeOption", value: "raw-value" },
    ]);
  });

  it("compares complete model selections independent of option ordering", () => {
    const left = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.4", [
      { id: "reasoningEffort", value: "high" },
      { id: "fastMode", value: true },
    ]);
    const reordered = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.4", [
      { id: "fastMode", value: true },
      { id: "reasoningEffort", value: "high" },
    ]);

    expect(modelSelectionsEqual(left, reordered)).toBe(true);
    expect(
      modelSelectionsEqual(left, {
        ...reordered,
        options: [
          { id: "fastMode", value: true },
          { id: "reasoningEffort", value: "medium" },
        ],
      }),
    ).toBe(false);
    expect(modelSelectionsEqual(left, { ...reordered, model: "gpt-5.5" })).toBe(false);
  });

  it("keeps the options when the current model is picked again", () => {
    const codex = ProviderInstanceId.make("codex");
    const current = createModelSelection(codex, "gpt-5.4", [
      { id: "reasoningEffort", value: "high" },
    ]);

    expect(pickModelSelection(current, codex, "gpt-5.4")).toBe(current);
    expect(pickModelSelection(current, codex, "gpt-5.5")).toEqual({
      instanceId: "codex",
      model: "gpt-5.5",
    });
    expect(pickModelSelection(current, ProviderInstanceId.make("codex_work"), "gpt-5.4")).toEqual({
      instanceId: "codex_work",
      model: "gpt-5.4",
    });
    expect(pickModelSelection(null, codex, "gpt-5.4")).toEqual({
      instanceId: "codex",
      model: "gpt-5.4",
    });
  });
});

describe("applyClaudePromptEffortPrefix", () => {
  it("keeps slash commands intact when ultrathink is selected", () => {
    expect(applyClaudePromptEffortPrefix("/compact", "ultrathink")).toBe("/compact");
    expect(applyClaudePromptEffortPrefix(" /compact keep recent errors ", "ultrathink")).toBe(
      "/compact keep recent errors",
    );
    expect(applyClaudePromptEffortPrefix(" /review src/model.ts ", "ultrathink")).toBe(
      "/review src/model.ts",
    );
    expect(applyClaudePromptEffortPrefix("/security-review", "ultrathink")).toBe(
      "/security-review",
    );
    expect(applyClaudePromptEffortPrefix("/plugin:skill run", "ultrathink")).toBe(
      "/plugin:skill run",
    );
    expect(applyClaudePromptEffortPrefix("/deploy.prod to staging", "ultrathink")).toBe(
      "/deploy.prod to staging",
    );
  });

  it("keeps the first line's indentation when more lines follow", () => {
    const fragment = '    if ready:\n        print("go")';
    expect(applyClaudePromptEffortPrefix(`\n${fragment}\n\n`, null)).toBe(fragment);
    expect(applyClaudePromptEffortPrefix(fragment, "ultrathink")).toBe(`Ultrathink:\n${fragment}`);
    expect(applyClaudePromptEffortPrefix("  /compact\n  keep errors", "ultrathink")).toBe(
      "/compact\n  keep errors",
    );
    expect(applyClaudePromptEffortPrefix("\r\n  a:\r\n    b\r\n", null)).toBe("  a:\r\n    b");
    expect(applyClaudePromptEffortPrefix("  one line  ", null)).toBe("one line");
  });

  it("still adds the ultrathink prefix to ordinary prompts", () => {
    expect(applyClaudePromptEffortPrefix("Investigate this failure", "ultrathink")).toBe(
      "Ultrathink:\nInvestigate this failure",
    );
    expect(applyClaudePromptEffortPrefix("/home/theo/app.ts crashed on load", "ultrathink")).toBe(
      "Ultrathink:\n/home/theo/app.ts crashed on load",
    );
  });
});

describe("readCustomModelEntries", () => {
  const capabilities: ModelCapabilities = {
    optionDescriptors: [
      {
        id: "effort",
        label: "Reasoning",
        type: "select",
        options: [{ id: "high", label: "High", isDefault: true }],
        currentValue: "high",
      },
    ],
  };

  it("resolves bare slugs and entries, trimming and deduplicating on slug", () => {
    expect(
      readCustomModelEntries([
        " bare ",
        { slug: "named", name: " Named ", capabilities },
        "bare",
        { slug: "named", name: "Second" },
        "",
        { name: "no slug" },
        42,
      ]),
    ).toEqual([
      { slug: "bare", name: undefined, capabilities: null },
      { slug: "named", name: "Named", capabilities },
    ]);
  });

  it("drops unparseable capabilities but keeps the entry", () => {
    expect(
      readCustomModelEntries([{ slug: "x", capabilities: { optionDescriptors: "nope" } }]),
    ).toEqual([{ slug: "x", name: undefined, capabilities: null }]);
    expect(readCustomModelEntries("not a list")).toEqual([]);
  });

  it("writes the compact stored shape back", () => {
    expect(toCustomModelSetting({ slug: "x", capabilities: null })).toBe("x");
    expect(
      toCustomModelSetting({ slug: "x", name: "x", capabilities: { optionDescriptors: [] } }),
    ).toEqual({ slug: "x", name: "x" });
    expect(
      toCustomModelSetting({ slug: "x", contextWindowTokens: 272000, capabilities: null }),
    ).toEqual({ slug: "x", contextWindowTokens: 272000 });
    expect(toCustomModelSetting({ slug: "x", name: "X", capabilities })).toEqual({
      slug: "x",
      name: "X",
      capabilities,
    });
  });
});

describe("provider-reported option display", () => {
  const selection = createModelSelection(ProviderInstanceId.make("opencode"), "ling");
  const reported = { ...selection, options: [{ id: "variant", value: "default" }] };
  const descriptor = {
    id: "variant",
    label: "Reasoning",
    type: "select" as const,
    options: [
      { id: "none", label: "None" },
      { id: "thinking", label: "Thinking" },
    ],
  };

  it("shows explicit reports without adding a choice or a dispatch option", () => {
    expect(getProviderOptionCurrentLabel(descriptor, selection, reported)).toBe("Default");
    expect(
      getProviderOptionCurrentLabel(descriptor, selection, {
        ...reported,
        options: [{ id: "variant", value: "thinking" }],
      }),
    ).toBe("Thinking");
    expect(
      getProviderOptionCurrentLabel(
        { ...descriptor, currentValue: "none" },
        { ...selection, options: [{ id: "variant", value: "none" }] },
        reported,
      ),
    ).toBe("None");
    expect(descriptor.options.map((option) => option.id)).toEqual(["none", "thinking"]);
    expect(buildProviderOptionSelectionsFromDescriptors([descriptor])).toBeUndefined();
    expect(getProviderOptionCurrentLabel(descriptor, selection)).toBe("Unknown");
    const effortDescriptor = { ...descriptor, id: "effort", currentValue: "default" };
    expect(getProviderOptionCurrentLabel(effortDescriptor, selection)).toBeUndefined();
    expect(
      getProviderOptionCurrentLabel(effortDescriptor, selection, {
        ...reported,
        model: "other",
        options: [{ id: "effort", value: "default" }],
      }),
    ).toBeUndefined();
    expect(
      getProviderOptionCurrentLabel(effortDescriptor, selection, {
        ...reported,
        options: [{ id: "effort", value: "default" }],
      }),
    ).toBe("Default");
    expect(
      getProviderOptionCurrentLabel({ ...descriptor, currentValue: "thinking" }, selection),
    ).toBe("Unknown");
  });

  it("shows the catalog's Default choice while no variant is chosen", () => {
    const withDefault = {
      ...descriptor,
      options: [{ id: DEFAULT_VARIANT_CHOICE_ID, label: "Default" }, ...descriptor.options],
      currentValue: DEFAULT_VARIANT_CHOICE_ID,
    };
    expect(getProviderOptionCurrentValue(withDefault, selection)).toBe(DEFAULT_VARIANT_CHOICE_ID);
    expect(getProviderOptionCurrentLabel(withDefault, selection)).toBe("Default");
    expect(
      getProviderOptionCurrentLabel(withDefault, selection, {
        ...reported,
        options: [{ id: "variant", value: "thinking" }],
      }),
    ).toBe("Thinking");
  });

  it.each([
    { ...selection, model: "other" },
    { ...selection, instanceId: ProviderInstanceId.make("other") },
    { ...selection, options: [{ id: "variant", value: "none" }] },
  ])("ignores reports after changing the model, instance, or option: %j", (selected) => {
    expect(getProviderOptionCurrentLabel(descriptor, selected, reported)).toBe("Unknown");
  });
});

it("merges a display and capability override without changing a native model's id or other capabilities", () => {
  const native = [
    {
      slug: "gateway/model",
      name: "Native name",
      isCustom: false,
      capabilities: {
        optionDescriptors: [
          {
            id: "effort",
            label: "Effort",
            type: "select" as const,
            options: [{ id: "low", label: "Low" }],
          },
          { id: "fast", label: "Fast", type: "boolean" as const },
        ],
      },
    },
  ];
  const merged = mergeCustomModels(native, [
    {
      slug: "gateway/model",
      name: "My model",
      capabilities: {
        optionDescriptors: [
          {
            id: "effort",
            label: "Effort",
            type: "select",
            options: [{ id: "high", label: "High" }],
          },
        ],
      },
    },
    "opaque",
  ]);
  expect(merged.map((model) => [model.slug, model.name])).toEqual([
    ["gateway/model", "My model"],
    ["opaque", "opaque"],
  ]);
  expect(merged[0]?.capabilities?.optionDescriptors?.map((d) => d.id)).toEqual(["effort", "fast"]);
  expect(merged[1]?.capabilities).toBeNull();
  expect(mergeCustomModels(native, [])[0]).toEqual(native[0]);
});

it("an explicit name equal to the raw ID overrides a native display name", () => {
  expect(
    mergeCustomModels(
      [{ slug: "native-id", name: "Native label", isCustom: false, capabilities: null }],
      [{ slug: "native-id", name: "native-id" }],
    )[0]?.name,
  ).toBe("native-id");
  expect(
    mergeCustomModels(
      [{ slug: "native-id", name: "Native label", isCustom: false, capabilities: null }],
      ["native-id"],
    )[0]?.name,
  ).toBe("Native label");
});

describe("withImplicitFastModeDefault", () => {
  // regression: #2981 a remembered Fast mode choice must survive the implicit default on new chats
  it("injects fastMode false only when the model exposes fastMode and no selection exists", () => {
    const caps = createModelCapabilities({
      optionDescriptors: [{ id: "fastMode", label: "Fast", type: "boolean", currentValue: true }],
    });

    expect(withImplicitFastModeDefault(caps, undefined)).toEqual([
      { id: "fastMode", value: false },
    ]);
    expect(withImplicitFastModeDefault(caps, [{ id: "fastMode", value: true }])).toEqual([
      { id: "fastMode", value: true },
    ]);
  });
});
