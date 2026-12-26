import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import {
  definitionFromDraft,
  draftFromDefinition,
  settleCustomModel,
  readInstanceCustomModels,
  withCustomModels,
  validateDraft,
  type CustomModelDraft,
} from "./customModelEditor.ts";

const draft = (overrides: Partial<CustomModelDraft>): CustomModelDraft => ({
  slug: "my-model",
  name: "",
  descriptors: [],
  ...overrides,
});

describe("custom model editor", () => {
  it("round-trips a definition through the draft, marking the current value as default", () => {
    const definition = definitionFromDraft(
      draft({
        name: " My Model ",
        descriptors: [
          {
            key: "a",
            type: "select",
            id: "reasoningEffort",
            label: "Reasoning",
            choices: [
              { key: "a1", id: "low", label: "Low", isDefault: false },
              { key: "a2", id: "high", label: "", isDefault: true },
            ],
          },
          { key: "b", type: "boolean", id: "fastMode", label: "Fast Mode", choices: [] },
        ],
      }),
    );

    expect(definition).toEqual({
      slug: "my-model",
      name: "My Model",
      capabilities: {
        optionDescriptors: [
          {
            id: "reasoningEffort",
            label: "Reasoning",
            type: "select",
            options: [
              { id: "low", label: "Low" },
              { id: "high", label: "high", isDefault: true },
            ],
            currentValue: "high",
          },
          { id: "fastMode", label: "Fast Mode", type: "boolean" },
        ],
      },
    });

    const reopened = draftFromDefinition(definition);
    expect(reopened.name).toBe("My Model");
    expect(reopened.descriptors.map((descriptor) => descriptor.id)).toEqual([
      "reasoningEffort",
      "fastMode",
    ]);
    expect(reopened.descriptors[0]!.choices.map((choice) => choice.isDefault)).toEqual([
      false,
      true,
    ]);
  });

  it("saves an Antigravity name override alongside existing manual entries", () => {
    const instance = {
      driver: ProviderDriverKind.make("antigravity"),
      config: { customModels: ["manual"] },
    };
    const native = { slug: "native", name: "Native", capabilities: null, isCustom: false };
    const edited = draft({ slug: native.slug, name: "Work" });
    const result = settleCustomModel(
      { kind: "add" },
      edited,
      [native],
      readInstanceCustomModels(instance),
      null,
      mSource,
    );
    expect(result.kind).toBe("write");
    if (result.kind !== "write") return;
    const saved = readInstanceCustomModels(withCustomModels(instance, result.customModels));
    expect(saved).toEqual([
      { slug: "manual", capabilities: null },
      { slug: native.slug, name: "Work", capabilities: null },
    ]);
    expect(
      settleCustomModel({ kind: "add" }, edited, [native], saved, null, mSource),
    ).toMatchObject({ kind: "problem", field: "slug" });
  });

  it("keeps editing the model a lost reply had added", () => {
    const sent = definitionFromDraft(draft({}));
    const settle = (next: CustomModelDraft, stored = [sent]) =>
      settleCustomModel({ kind: "add" }, next, [], stored, sent, mSource);
    const option = { key: "a", type: "select", id: "", label: "", choices: [] } as const;

    expect(settle(draft({}))).toEqual({ kind: "saved" });
    expect(settle(draft({ descriptors: [option] }))).toMatchObject({ field: "options" });
    expect(settle(draft({ name: "Renamed" }))).toMatchObject({
      kind: "write",
      customModels: [{ slug: "my-model", name: "Renamed" }],
    });
    // Someone else's model of that name is still a duplicate.
    expect(settle(draft({}), [{ ...sent, name: "Theirs" }])).toMatchObject({ field: "slug" });
  });
});

it("collapses a blank name and no options back to a bare definition", () => {
  expect(definitionFromDraft(draft({ name: "  " }))).toEqual({
    slug: "my-model",
    capabilities: null,
  });
  expect(draftFromDefinition({ slug: "x", name: "x", capabilities: null }).name).toBe("x");
});

it("rejects duplicate ids, blank ids, and selects without choices", () => {
  const select = (id: string, choices: Array<{ id: string }>) => ({
    key: id,
    type: "select" as const,
    id,
    label: "Label",
    choices: choices.map((choice) => ({
      key: choice.id,
      label: "",
      isDefault: false,
      ...choice,
    })),
  });

  expect(validateDraft(draft({ descriptors: [select("", [{ id: "a" }])] }))).toBe(
    "Option 1 needs an id.",
  );
  expect(
    validateDraft(
      draft({ descriptors: [select("effort", [{ id: "a" }]), select("effort", [{ id: "b" }])] }),
    ),
  ).toBe('Option 2: id "effort" is used twice.');
  expect(validateDraft(draft({ descriptors: [select("effort", [])] }))).toBe(
    "Option 1 needs at least one choice.",
  );
  expect(
    validateDraft(draft({ descriptors: [select("effort", [{ id: "a" }, { id: "a" }])] })),
  ).toBe('Option 1: choice "a" is used twice.');
  expect(validateDraft(draft({ descriptors: [select("effort", [{ id: "a" }])] }))).toBeNull();
});
it("retains a model's custom context allowance when editing its display name", () => {
  const reopened = draftFromDefinition({
    slug: "gateway/custom",
    capabilities: null,
    contextWindowTokens: 272000,
  });
  expect(definitionFromDraft({ ...reopened, name: "Work" })).toEqual({
    slug: "gateway/custom",
    name: "Work",
    capabilities: null,
    contextWindowTokens: 272000,
  });
});
