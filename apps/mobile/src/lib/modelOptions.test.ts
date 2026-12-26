import { describe, expect, it } from "vite-plus/test";

import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";

import {
  buildModelOptions as buildAllModelOptions,
  describeUnavailableModelSelection,
  groupByProvider,
  isModelSelectionUnavailable,
  resolveDefaultableModelSelection,
  resolveNewTaskModelSelection,
  resolveSelectableModelSelection,
  newTaskModelProviders,
  serverConfigForCwd,
  type ModelOption,
} from "./modelOptions";

const buildModelOptions = buildAllModelOptions;

describe("mobile model options", () => {
  it("uses each thread's native choices without replacing the global catalog or saved default", () => {
    const instanceId = ProviderInstanceId.make("antigravity");
    const selection = { instanceId, model: null };
    const config = {
      providers: [
        {
          instanceId,
          driver: "antigravity",
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          models: [
            { slug: "global-model", name: "Global Model", isCustom: false, capabilities: null },
          ],
        },
      ],
    } as unknown as ServerConfig;
    const optionsFor = (model: string, name: string) =>
      buildModelOptions(
        serverConfigForCwd(config, null, {
          modelSelection: { instanceId, model },
          models: [{ id: model, name }],
          optionDescriptors: [
            {
              id: "effort",
              label: "Effort",
              type: "select",
              options: [{ id: "max", label: "Max" }],
            },
          ],
        }),
        selection,
        instanceId,
        null,
      );
    expect(optionsFor("session-one", "First Session")).toMatchObject([
      {
        label: "First Session",
        selection: { instanceId, model: "session-one" },
        capabilities: { optionDescriptors: [{ id: "effort", options: [{ id: "max" }] }] },
      },
    ]);
    expect(optionsFor("session-two", "Second Session").map((option) => option.label)).toEqual([
      "Second Session",
    ]);
    expect(
      buildModelOptions(config, selection, instanceId, null).map((option) => option.label),
    ).toEqual(["Global Model"]);
    expect(selection.model).toBeNull();
  });

  it("reuses options for the same config and rebuilds them for a pushed one", () => {
    const provider = {
      instanceId: "codex",
      driver: "codex",
      enabled: true,
      installed: true,
      auth: { status: "authenticated" },
      models: [{ slug: "gpt-6", name: "GPT-6", isCustom: false, capabilities: null }],
    };
    const config = { providers: [provider] } as unknown as ServerConfig;
    const selection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6" };

    const options = buildModelOptions(config, selection, undefined, null);
    expect(buildModelOptions(config, { ...selection }, undefined, null)).toBe(options);
    expect(buildModelOptions(config, null, undefined, null)).not.toBe(options);

    const pushed = {
      providers: [
        { ...provider, models: [{ ...provider.models[0], slug: "gpt-7", name: "GPT-7" }] },
      ],
    } as unknown as ServerConfig;
    expect(buildModelOptions(pushed, null, undefined, null).map((option) => option.label)).toEqual([
      "GPT-7",
    ]);
  });

  it("distinguishes same-name OpenCode models without changing their routing", () => {
    const sources = [
      { id: "anthropic", label: "Anthropic" },
      { id: "github-copilot", label: "GitHub Copilot" },
      { id: "opencode", label: "OpenCode Zen" },
    ];
    const config = {
      providers: [
        {
          instanceId: "opencode_work",
          driver: "opencode",
          displayName: "OpenCode Work",
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          models: sources.map((source) => ({
            slug: `${source.id}/claude-fable-5`,
            name: "Claude Fable 5",
            subProvider: source.label,
            isCustom: false,
            capabilities: null,
          })),
        },
      ],
    } as unknown as ServerConfig;
    const selection = {
      instanceId: ProviderInstanceId.make("opencode_work"),
      model: "github-copilot/claude-fable-5",
    };

    const options = buildModelOptions(config, selection, undefined, null);

    expect(options).toMatchObject(
      sources.map((source) => ({
        key: `opencode_work:${source.id}/claude-fable-5`,
        label: "Claude Fable 5",
        subtitle: source.label,
        providerLabel: "OpenCode Work",
        selection: {
          instanceId: "opencode_work",
          model: `${source.id}/claude-fable-5`,
        },
      })),
    );
    expect(groupByProvider(options)).toEqual([
      { providerKey: "opencode_work", providerLabel: "OpenCode Work", models: options },
    ]);
  });

  it("limits existing threads to their provider while new tasks keep every provider", () => {
    const providers = ["codex", "claudeAgent"].map((instanceId) => ({
      instanceId,
      driver: instanceId,
      enabled: true,
      installed: true,
      auth: { status: "authenticated" },
      models: [{ slug: "test", name: instanceId, capabilities: null }],
    }));
    const config = { providers } as unknown as ServerConfig;
    const selection = { instanceId: ProviderInstanceId.make("codex"), model: "test" };

    expect(
      buildModelOptions(config, selection, undefined, null).map((option) => option.providerKey),
    ).toEqual(["codex", "claudeAgent"]);
    expect(buildModelOptions(config, selection, selection.instanceId, null)).toEqual(
      buildModelOptions(config, selection, undefined, null).filter(
        (option) => option.providerKey === "codex",
      ),
    );
  });

  it("names two accounts of one provider apart when the server gives both the driver's name", () => {
    const config = {
      providers: ["antigravity", "antigravity_2"].map((instanceId) => ({
        instanceId,
        driver: "antigravity",
        displayName: "Antigravity",
        enabled: true,
        installed: true,
        availability: "available",
        auth: { status: "authenticated" },
        models: [{ slug: "gemini", name: "Gemini", capabilities: null }],
      })),
    } as unknown as ServerConfig;
    const groups = groupByProvider(buildModelOptions(config, null, undefined, null));

    expect(groups.map((group) => group.providerLabel)).toEqual(["Antigravity", "Antigravity 2"]);
    expect(groups.map((group) => group.models[0]?.providerBadge?.showBadge)).toEqual([true, true]);
  });

  it("keeps accounts in the continuation group and excludes other providers", () => {
    const config = {
      providers: [
        { instanceId: "codex", driver: "codex", continuation: { groupKey: "shared" } },
        { instanceId: "codex_work", driver: "codex", continuation: { groupKey: "shared" } },
        { instanceId: "codex_other", driver: "codex", continuation: { groupKey: "other" } },
        { instanceId: "claude", driver: "claudeAgent", continuation: { groupKey: "shared" } },
      ].map((provider) => ({
        ...provider,
        enabled: true,
        installed: true,
        auth: { status: "authenticated" },
        models: [{ slug: "test", name: "Test", capabilities: null }],
      })),
    } as unknown as ServerConfig;
    expect(
      buildModelOptions(config, null, ProviderInstanceId.make("codex"), null).map(
        (option) => option.providerKey,
      ),
    ).toEqual(["codex", "codex_work"]);
  });

  it.each(["disabled", "unavailable", "missing"] as const)(
    "retains the selected %s provider's fallback in a filtered catalog",
    (state) => {
      const selection = {
        instanceId: ProviderInstanceId.make("google_work"),
        model: "saved-model",
        options: [{ id: "native-option", value: "saved-choice" }],
      };
      const provider = {
        instanceId: selection.instanceId,
        driver: "antigravity",
        displayName: "Google Work",
        enabled: state !== "disabled",
        installed: true,
        availability: state === "unavailable" ? "unavailable" : "available",
        auth: { status: "authenticated" },
        models: [{ slug: selection.model, name: "Saved model", capabilities: null }],
      };
      const config = {
        providers: state === "missing" ? [] : [provider],
        settings: { providerInstances: { google_work: { driver: "antigravity" } } },
      } as unknown as ServerConfig;
      const options = buildModelOptions(config, selection, selection.instanceId, null);
      expect(options).toEqual(buildModelOptions(config, selection, undefined, null));
      expect(options).toHaveLength(1);
      expect(options[0]).toMatchObject({ selection, isUnavailable: true });
    },
  );

  it("preserves stored selections when their provider is not usable", () => {
    const config = {
      providers: [
        {
          instanceId: "codex",
          driver: "codex",
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          models: [],
        },
        {
          instanceId: "claudeAgent",
          driver: "claudeAgent",
          enabled: false,
          installed: true,
          auth: { status: "authenticated" },
          models: [],
        },
      ],
    } as unknown as ServerConfig;

    const usable = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.6-sol",
    };
    const disabled = {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-sonnet-5",
    };
    const removed = {
      instanceId: ProviderInstanceId.make("codex_personal"),
      model: "gpt-5.6-sol",
    };

    expect(resolveSelectableModelSelection(config, usable, null)).toBe(usable);
    expect(resolveSelectableModelSelection(config, disabled, null)).toBeNull();
    expect(resolveSelectableModelSelection(config, removed, null)).toBeNull();
    expect(isModelSelectionUnavailable(config, disabled, null)).toBe(true);
    expect(isModelSelectionUnavailable(config, removed, null)).toBe(false);
    expect(resolveSelectableModelSelection(null, disabled, null)).toBe(disabled);
  });

  describe("Antigravity selections", () => {
    const selection = {
      instanceId: ProviderInstanceId.make("google_work"),
      model: "gemini-3.1-pro-high",
      options: [{ id: "native-option", value: "saved/opaque-choice" }],
    };
    const model = {
      slug: selection.model,
      name: "Gemini 3.1 Pro High",
      subProvider: "Google",
      isCustom: false,
      isDefault: true,
      isLegacy: true,
      capabilities: {
        optionDescriptors: [
          {
            id: "native-option",
            label: "Native option",
            type: "select",
            options: [{ id: "current/default", label: "Default", isDefault: true }],
            currentValue: "current/default",
          },
        ],
      },
    };
    const config = {
      providers: [
        {
          instanceId: selection.instanceId,
          driver: "antigravity",
          displayName: "Google Work",
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          models: [model],
        },
      ],
    } as unknown as ServerConfig;

    it.each([
      ["disabled", { enabled: false }],
      ["signed out", { auth: { status: "unauthenticated" } }],
    ] as const)("keeps a %s provider's selection and known model details", (_state, update) => {
      const unavailableConfig = {
        ...config,
        providers: config.providers.map((provider) => ({ ...provider, ...update })),
      };

      expect(resolveSelectableModelSelection(unavailableConfig, selection, null)).toBe(selection);
      expect(resolveDefaultableModelSelection(unavailableConfig, selection, null)).toBe(selection);
      expect(isModelSelectionUnavailable(unavailableConfig, selection, null)).toBe(true);
      expect(buildModelOptions(unavailableConfig, null, undefined, null)).toEqual([]);
      const [option] = buildModelOptions(unavailableConfig, selection, undefined, null);
      expect(option).toMatchObject({
        key: `google_work:${selection.model}`,
        label: model.name,
        subtitle: "Google",
        providerKey: "google_work",
        providerLabel: "Google Work",
        providerDriver: "antigravity",
        isDefault: false,
        isLegacy: true,
        isUnavailable: true,
        capabilities: model.capabilities,
      });
      expect(option?.selection).toBe(selection);
    });

    it("keeps an exact selection when its model leaves and returns to the catalog", () => {
      const changedConfig = {
        ...config,
        providers: config.providers.map((provider) => ({
          ...provider,
          models: provider.models.map((model) => ({ ...model, slug: "gemini-3.1-pro-low" })),
        })),
      };

      expect(resolveDefaultableModelSelection(changedConfig, selection, null)).toBe(selection);
      expect(isModelSelectionUnavailable(changedConfig, selection, null)).toBe(false);
      const options = buildModelOptions(changedConfig, selection, undefined, null);
      const missing = options.find((option) => option.selection.model === selection.model);
      expect(missing).toMatchObject({
        label: selection.model,
        providerLabel: "Google Work",
        providerDriver: "antigravity",
        capabilities: null,
      });
      expect(missing?.selection).toBe(selection);
      expect(
        resolveNewTaskModelSelection({
          draftSelection: null,
          projectDefaultSelection: resolveDefaultableModelSelection(changedConfig, selection, null),
          stickySelection: null,
          modelOptions: options,
        }),
      ).toBe(selection);

      const [restored] = buildModelOptions(config, selection, undefined, null);
      expect(isModelSelectionUnavailable(config, selection, null)).toBe(false);
      expect(restored?.isUnavailable).not.toBe(true);
      expect(restored?.selection).toBe(selection);
      expect(resolveDefaultableModelSelection(config, selection, null)).toBe(selection);
      expect(
        buildModelOptions(config, null, undefined, null)[0]?.selection.options,
      ).toBeUndefined();
    });

    it("uses configured instance metadata when provider status is missing", () => {
      const missingStatusConfig = {
        providers: [],
        settings: {
          providerInstances: {
            [selection.instanceId]: { driver: "antigravity", displayName: "Google Work" },
          },
        },
      } as unknown as ServerConfig;

      expect(resolveDefaultableModelSelection(missingStatusConfig, selection, null)).toBe(
        selection,
      );
      expect(isModelSelectionUnavailable(missingStatusConfig, selection, null)).toBe(true);
      expect(buildModelOptions(missingStatusConfig, selection, undefined, null)).toMatchObject([
        {
          providerDriver: "antigravity",
          providerLabel: "Google Work",
          isUnavailable: true,
          selection,
        },
      ]);
    });

    it("keeps offline selections without assuming that an unknown instance is Antigravity", () => {
      const unknownConfig = { ...config, providers: [] };

      expect(resolveDefaultableModelSelection(null, selection, null)).toBe(selection);
      expect(isModelSelectionUnavailable(null, selection, null)).toBe(false);
      expect(buildModelOptions(null, selection, undefined, null)[0]?.selection).toBe(selection);
      expect(buildModelOptions(null, selection, undefined, null)[0]?.isUnavailable).not.toBe(true);
      expect(isModelSelectionUnavailable(unknownConfig, selection, null)).toBe(false);
      expect(resolveSelectableModelSelection(unknownConfig, selection, null)).toBeNull();
    });
  });

  it("keeps explicitly saved legacy models", () => {
    const config = {
      providers: [
        {
          instanceId: "codex",
          driver: "codex",
          displayName: "Codex",
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          models: [
            { slug: "gpt-5.6-sol", name: "GPT-5.6 Sol", isCustom: false, capabilities: null },
            {
              slug: "gpt-5.4",
              name: "GPT-5.4",
              isCustom: false,
              isLegacy: true,
              capabilities: null,
            },
          ],
        },
      ],
    } as unknown as ServerConfig;

    const current = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.6-sol" };
    const legacy = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };

    expect(resolveDefaultableModelSelection(config, current, null)).toBe(current);
    expect(resolveDefaultableModelSelection(config, legacy, null)).toBeNull();
    expect(resolveDefaultableModelSelection(null, legacy, null)).toBe(legacy);
  });

  it("resolves new tasks from draft, project, sticky, then provider defaults", () => {
    const draft = { instanceId: ProviderInstanceId.make("codex"), model: "draft" };
    const project = { instanceId: ProviderInstanceId.make("codex"), model: "project" };
    const sticky = { instanceId: ProviderInstanceId.make("codex"), model: "sticky" };
    const providerDefault = {
      selection: { instanceId: ProviderInstanceId.make("codex"), model: "native/default" },
      isDefault: true,
    } as ModelOption;
    const resolve = (
      draftSelection: ModelSelection | null,
      projectDefaultSelection: ModelSelection | null,
      stickySelection: ModelSelection | null,
    ) =>
      resolveNewTaskModelSelection({
        draftSelection,
        projectDefaultSelection,
        stickySelection,
        modelOptions: [providerDefault],
      });

    expect(resolve(draft, project, sticky)).toBe(draft);
    expect(resolve(null, project, sticky)).toBe(project);
    expect(resolve(null, null, sticky)).toBe(sticky);
    expect(resolve(null, null, null)).toBe(providerDefault.selection);

    const unavailable = { ...providerDefault, isUnavailable: true };
    expect(
      resolveNewTaskModelSelection({
        draftSelection: null,
        projectDefaultSelection: null,
        stickySelection: null,
        modelOptions: [unavailable],
      }),
    ).toBeNull();
  });

  describe("project-aware enablement", () => {
    const projectId = ProjectId.make("project-a");
    const instanceId = ProviderInstanceId.make("codex_work");

    function configWith(settings: ServerSettings): ServerConfig {
      return {
        providers: [
          {
            instanceId,
            driver: "codex",
            displayName: "Codex Work",
            enabled: true,
            installed: true,
            auth: { status: "authenticated" },
            models: [{ slug: "model-a", name: "Model A", isCustom: false, capabilities: null }],
          },
        ],
        settings,
      } as unknown as ServerConfig;
    }

    it("refuses to send a non-Antigravity model the project turned off", () => {
      const settings: ServerSettings = {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
        },
        projectSettingsOverrides: {
          [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
        },
      };
      const selection = { instanceId, model: "model-a" };

      expect(isModelSelectionUnavailable(configWith(settings), selection, projectId)).toBe(true);
      expect(isModelSelectionUnavailable(configWith(settings), selection, null)).toBe(false);
    });

    it("hides an instance the project disables even though the machine enables it", () => {
      const settings: ServerSettings = {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
        },
        projectSettingsOverrides: {
          [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
        },
      };

      expect(buildModelOptions(configWith(settings), null, undefined, projectId)).toEqual([]);
    });
  });
});

describe("synchronized mobile model visibility", () => {
  const provider = ProviderInstanceId.make("codex_work");
  const other = ProviderInstanceId.make("codex_personal");
  const models = [
    { slug: "hidden", name: "Hidden", isCustom: false, capabilities: null },
    { slug: "first", name: "First", isCustom: false, capabilities: null },
    { slug: "second", name: "Second", isCustom: false, capabilities: null },
    { slug: "custom", name: "Custom", isCustom: true, capabilities: null },
  ];
  const config = {
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [provider]: { driver: ProviderDriverKind.make("codex"), enabled: true },
        [other]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
      providerModelPreferences: {
        [provider]: {
          hiddenModels: ["hidden", "custom", "missing"],
          modelOrder: ["second", "first"],
        },
      },
    },
    providers: [provider, other].map((instanceId) => ({
      instanceId,
      continuation: { groupKey: instanceId },
      driver: "codex",
      enabled: true,
      installed: true,
      auth: { status: "authenticated" },
      models,
    })),
  } as unknown as ServerConfig;

  it("applies server visibility and ordering independently to each provider instance", () => {
    const options = buildModelOptions(config, null, undefined, null);
    expect(
      options
        .filter((option) => option.providerKey === provider)
        .map((option) => option.selection.model),
    ).toEqual(["second", "first", "custom"]);
    expect(
      options
        .filter((option) => option.providerKey === other)
        .map((option) => option.selection.model),
    ).toEqual(["hidden", "first", "second", "custom"]);
  });

  it("keeps a hidden model out of implicit new-thread defaults", () => {
    const remembered = { instanceId: provider, model: "hidden" };
    const visible = { instanceId: provider, model: "first" };

    expect(resolveDefaultableModelSelection(config, visible, null)).toEqual(visible);
    expect(resolveDefaultableModelSelection(config, remembered, null)).toBeNull();
    expect(resolveSelectableModelSelection(config, remembered, null)).toBeNull();
  });

  it("keeps a saved default alias on its catalog row and hides that row by its slug", () => {
    const saved = {
      instanceId: provider,
      model: "antigravity-default",
      options: [{ id: "thought_level", value: "high" }],
    };
    const withHidden = (hiddenModels: ReadonlyArray<string>) =>
      ({
        ...config,
        settings: {
          ...config.settings,
          providerModelPreferences: { [provider]: { hiddenModels, modelOrder: [] } },
        },
        providers: config.providers.map((entry) => ({
          ...entry,
          driver: "antigravity",
          models: models.map((model) =>
            model.slug === "first" ? { ...model, isDefault: true, aliases: [saved.model] } : model,
          ),
        })),
      }) as unknown as ServerConfig;
    const slugs = (config: ServerConfig, includeHidden = false) =>
      buildModelOptions(config, saved, provider, null, includeHidden).map((row) => row.slug);

    const shown = withHidden([]);
    expect(isModelSelectionUnavailable(shown, saved, null)).toBe(false);
    expect(slugs(shown)).toEqual(["hidden", "first", "second", "custom"]);
    expect(buildModelOptions(shown, saved, provider, null)[1]).toMatchObject({
      isDefault: true,
      selection: saved,
    });

    const hidden = withHidden(["first"]);
    expect(slugs(hidden)).toEqual(["hidden", "second", "custom"]);
    expect(buildModelOptions(hidden, saved, provider, null, true)[1]).toMatchObject({
      slug: "first",
      isHidden: true,
      selection: saved,
    });
  });

  describe("managed provider policy", () => {
    const config = {
      providers: [
        {
          instanceId: "codex",
          driver: "codex",
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          models: [{ slug: "gpt-5.6-sol", name: "GPT", isCustom: false, capabilities: null }],
        },
        {
          instanceId: "claudeAgent",
          driver: "claudeAgent",
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          models: [
            { slug: "claude-sonnet-5", name: "Sonnet", isCustom: false, capabilities: null },
          ],
        },
      ],
      managedPolicy: {
        organization: "Example Corp",
        lockedSettings: [],
        limits: { providers: { allowedDrivers: [ProviderDriverKind.make("codex")] } },
      },
    } as unknown as ServerConfig;
    const disallowed = {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-sonnet-5",
    };

    it("leaves drivers the policy does not allow out of the picker", () => {
      expect(
        buildModelOptions(config, null, undefined, null).map((option) => option.providerKey),
      ).toEqual(["codex"]);
    });

    it("marks a thread's selection on a disallowed driver unavailable with the policy reason", () => {
      expect(
        buildModelOptions(config, disallowed, undefined, null).find(
          (option) => option.providerKey === "claudeAgent",
        )?.isUnavailable,
      ).toBe(true);
      expect(isModelSelectionUnavailable(config, disallowed, null)).toBe(true);
      expect(describeUnavailableModelSelection(config, disallowed, null)).toEqual({
        title: "Provider not allowed",
        detail: "Example Corp's policy does not allow the Claude provider. Choose another model.",
      });
    });
  });
});

it("keeps unknown native defaults usable without inventing model rows", () => {
  const config = {
    providers: [
      "codex",
      "claudeAgent",
      "cursor",
      "opencode",
      "grok",
      "antigravity",
      "pi",
      "muse",
      "acpRegistry",
    ].map((driver) => ({
      instanceId: driver,
      driver,
      enabled: true,
      installed: true,
      auth: { status: "authenticated" },
      models: [],
    })),
  } as unknown as ServerConfig;
  const options = buildAllModelOptions(config, null, undefined, null);
  expect(options).toEqual([]);
  expect(
    resolveNewTaskModelSelection({
      draftSelection: null,
      projectDefaultSelection: null,
      stickySelection: null,
      modelOptions: options,
      providers: newTaskModelProviders(config, null),
    }),
  ).toEqual({ instanceId: "codex", model: null });
});

it("resolves mobile new-task defaults and first-dispatch options from native descriptors", () => {
  const instanceId = ProviderInstanceId.make("codex_work");
  const config = {
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: { [instanceId]: { driver: "codex", enabled: true, config: {} } },
    },
    providers: [
      {
        instanceId,
        driver: "codex",
        enabled: true,
        installed: true,
        auth: { status: "authenticated" },
        models: [
          {
            slug: "native/default",
            name: "Native",
            isDefault: true,
            isCustom: false,
            capabilities: {
              optionDescriptors: [
                {
                  id: "reasoningEffort",
                  label: "Reasoning",
                  type: "select",
                  currentValue: "high",
                  options: [{ id: "high", label: "High" }],
                },
              ],
            },
          },
        ],
      },
    ],
  } as unknown as ServerConfig;
  const options = buildAllModelOptions(config, null, undefined, null);
  expect(options.map((option) => option.selection.model)).toEqual(["native/default"]);
  const legacy = { instanceId, model: null };
  expect(resolveSelectableModelSelection(config, legacy, null)).toBe(legacy);
  expect(
    buildAllModelOptions(config, legacy, undefined, null).some(
      (option) => option.selection.model === null,
    ),
  ).toBe(false);
  expect(legacy.model).toBeNull();
  const defaults = {
    draftSelection: null,
    projectDefaultSelection: null,
    stickySelection: null,
    modelOptions: options,
    providers: newTaskModelProviders(config, null),
  };
  const expected = {
    instanceId,
    model: "native/default",
    options: [{ id: "reasoningEffort", value: "high" }],
  };
  expect(resolveNewTaskModelSelection(defaults)).toEqual(expected);
  expect(
    resolveNewTaskModelSelection({ ...defaults, draftSelection: { instanceId, model: null } }),
  ).toEqual(expected);
  const explicit = {
    instanceId,
    model: "my/model",
    options: [{ id: "reasoningEffort", value: "low" }],
  };
  expect(resolveNewTaskModelSelection({ ...defaults, draftSelection: explicit })).toBe(explicit);
  const hidden = {
    ...config,
    settings: {
      ...config.settings,
      providerModelPreferences: {
        [instanceId]: { hiddenModels: ["native/default"], modelOrder: [] },
      },
    },
  };
  expect(buildAllModelOptions(hidden, null, undefined, null)).toEqual([]);
  expect(
    resolveNewTaskModelSelection({
      ...defaults,
      modelOptions: [],
      providers: newTaskModelProviders(hidden, null),
    }),
  ).toEqual(expected);
  expect(buildAllModelOptions(hidden, expected, undefined, null, true)[0]?.capabilities).toEqual(
    config.providers[0]!.models[0]!.capabilities,
  );
});

it("does not change the selected mobile instance just because another catalog reports a default", () => {
  const first = ProviderInstanceId.make("cursor_work");
  const second = ProviderInstanceId.make("codex_work");
  const config = {
    providers: [
      {
        instanceId: first,
        driver: "cursor",
        enabled: true,
        installed: true,
        auth: { status: "authenticated" },
        models: [],
      },
      {
        instanceId: second,
        driver: "codex",
        enabled: true,
        installed: true,
        auth: { status: "authenticated" },
        models: [
          {
            slug: "second/default",
            name: "Second",
            isDefault: true,
            isCustom: false,
            capabilities: null,
          },
        ],
      },
    ],
  } as unknown as ServerConfig;
  expect(
    resolveNewTaskModelSelection({
      draftSelection: null,
      projectDefaultSelection: null,
      stickySelection: null,
      modelOptions: buildAllModelOptions(config, null, undefined, null),
      providers: newTaskModelProviders(config, null),
    }),
  ).toEqual({ instanceId: first, model: null });
});
