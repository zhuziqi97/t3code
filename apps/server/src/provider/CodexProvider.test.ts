import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CodexSettings } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";

import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  applyNativeCodexDefaultModel,
  checkCodexProviderStatus,
  codexCustomEndpoint,
  codexRoutesSpendNativeQuota,
  codexSupportedRuntimeModes,
  makeCodexSkillsProbe,
  mapCodexModelCapabilities,
} from "./CodexProvider.ts";

import * as Scope from "effect/Scope";
import * as HostProcess from "@t3tools/shared/HostProcess";

const defaultCodexSettings = Schema.decodeSync(CodexSettings)({});

function makeFakeCodexAppServers(sound = false) {
  const helpers: Array<{
    readonly codexHome: unknown;
    readonly crash: Effect.Effect<void>;
    readonly requests: Array<unknown>;
    closed: boolean;
  }> = [];
  // `busy` stands in for `pgrep -g`: whether Codex's process group still runs its startup work.
  const startupWork = {
    busy: false,
    loadSound: Deferred.makeUnsafe<Effect.Effect<void>>(),
    polled: Deferred.makeUnsafe<void>(),
    holdAccount: false,
    accountRequested: Deferred.makeUnsafe<void>(),
  };
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      if (command._tag === "StandardCommand" && command.command === "pgrep") {
        yield* Deferred.succeed(startupWork.polled, undefined);
        const code = ChildProcessSpawner.ExitCode(startupWork.busy ? 0 : 1);
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Effect.succeed(code),
          exitStatus: Effect.succeed({ _tag: "Exited", code } as const),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: startupWork.busy ? Stream.make(new TextEncoder().encode("1\n")) : Stream.empty,
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        });
      }
      const output = yield* Queue.unbounded<Uint8Array, Cause.Done>();
      const exited = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
      const crash = Deferred.succeed(exited, ChildProcessSpawner.ExitCode(1)).pipe(
        Effect.andThen(Queue.end(output)),
        Effect.asVoid,
      );
      const helper = {
        codexHome: command._tag === "StandardCommand" ? command.options.env?.CODEX_HOME : undefined,
        crash,
        requests: [] as Array<unknown>,
        closed: false,
      };
      helpers.push(helper);
      yield* Effect.addFinalizer(() => Effect.sync(() => (helper.closed = true)));
      let soundReady = false;
      const respond = (id: unknown, result: unknown) =>
        Queue.offer(output, new TextEncoder().encode(`${JSON.stringify({ id, result })}\n`));
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(900_000_000 + helpers.length),
        exitCode: Deferred.await(exited),
        exitStatus: Effect.map(Deferred.await(exited), (code) => ({ _tag: "Exited", code })),
        isRunning: Effect.map(Deferred.isDone(exited), (done) => !done),
        kill: () => crash,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.forEach((chunk: string | Uint8Array) =>
          Effect.forEach(
            (typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk))
              .split("\n")
              .filter(Boolean),
            (line) => {
              const frame = JSON.parse(line) as {
                readonly id?: number;
                readonly method: string;
                readonly params?: { readonly cwds: ReadonlyArray<string> };
              };
              if (frame.id === undefined) return Effect.void;
              if (frame.method === "initialize") {
                return respond(frame.id, {
                  codexHome: "/codex-home",
                  platformFamily: "unix",
                  platformOs: "linux",
                  userAgent: "codex/0.0.0",
                });
              }
              if (frame.method === "account/read") {
                return startupWork.holdAccount
                  ? Deferred.succeed(startupWork.accountRequested, undefined)
                  : respond(frame.id, { account: null, requiresOpenaiAuth: true });
              }
              if (frame.method === "plugin/installed") {
                const plugin = {
                  id: "audiogen@openai-curated-remote",
                  name: "audiogen",
                  source: { type: "remote" },
                  installed: true,
                  enabled: true,
                  authPolicy: "ON_USE",
                  installPolicy: "AVAILABLE",
                };
                return respond(frame.id, {
                  marketplaces: sound ? [{ name: "openai-curated-remote", plugins: [plugin] }] : [],
                  marketplaceLoadErrors: [],
                }).pipe(
                  Effect.andThen(
                    Deferred.succeed(
                      startupWork.loadSound,
                      Effect.gen(function* () {
                        soundReady = true;
                        yield* Queue.offer(
                          output,
                          new TextEncoder().encode('{"method":"skills/changed","params":{}}\n'),
                        );
                      }),
                    ),
                  ),
                );
              }
              helper.requests.push(frame.params);
              return respond(frame.id, {
                data: (frame.params?.cwds ?? []).map((cwd) => ({
                  cwd,
                  errors: [],
                  skills: [
                    ...(soundReady
                      ? [
                          {
                            name: "audiogen:generate-audio",
                            pluginId: "audiogen@openai-curated-remote",
                            path: "/plugins/audiogen/skills/generate-audio/SKILL.md",
                            enabled: true,
                            description: "Generate audio clips",
                            scope: "user",
                          },
                        ]
                      : []),
                    {
                      name: `skill-in-${cwd}`,
                      path: `${cwd}/SKILL.md`,
                      enabled: true,
                      description: "",
                      scope: "repo",
                    },
                  ],
                })),
              });
            },
            { discard: true },
          ),
        ),
        stdout: Stream.fromQueue(output),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
  return { helpers, spawner, startupWork };
}

it.effect(
  "the first Codex workspace scan includes Sound when remote skills load after startup",
  () =>
    Effect.gen(function* () {
      const { spawner, startupWork } = makeFakeCodexAppServers(true);
      const probe = yield* makeCodexSkillsProbe().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      const scan = yield* probe({ binaryPath: "codex", cwd: "/project", environment: {} }).pipe(
        Effect.forkChild,
      );
      const loadSound = yield* Deferred.await(startupWork.loadSound);
      yield* TestClock.adjust(0);
      yield* loadSound;
      const skills = yield* Fiber.join(scan);
      assert.deepStrictEqual(
        skills.map(({ name, displayName }) => displayName ?? name),
        ["Sound", "skill-in-/project"],
      );
      assert.strictEqual(skills[0]?.name, "audiogen:generate-audio");
    }).pipe(Effect.scoped, Effect.provideService(HostProcess.Platform, "linux")),
);

it.effect("reuses one Codex skills helper per launch until it idles out", () =>
  Effect.gen(function* () {
    const { helpers, spawner } = makeFakeCodexAppServers();
    const providerScope = yield* Scope.make();
    const probe = yield* makeCodexSkillsProbe().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Scope.provide(providerScope),
    );
    const read = (cwd: string, homePath = "/home-a") =>
      probe({ binaryPath: "codex", homePath, cwd, environment: {} }).pipe(
        Effect.map((skills) => skills.map((skill) => skill.name)),
      );

    assert.deepStrictEqual(yield* read("/alpha"), ["skill-in-/alpha"]);
    assert.deepStrictEqual(yield* read("/beta"), ["skill-in-/beta"]);
    assert.strictEqual(helpers.length, 1);
    assert.deepStrictEqual(helpers[0]!.requests, [
      { cwds: ["/alpha"], forceReload: true },
      { cwds: ["/beta"], forceReload: true },
    ]);

    // Another home is another launch identity; the previous helper retires at once.
    assert.deepStrictEqual(yield* read("/alpha", "/home-b"), ["skill-in-/alpha"]);
    assert.strictEqual(helpers.length, 2);
    assert.strictEqual(helpers[0]!.closed, true);
    assert.strictEqual(helpers[1]!.codexHome, "/home-b");

    // A helper that exits is replaced within the same read.
    yield* helpers[1]!.crash;
    assert.deepStrictEqual(yield* read("/beta", "/home-b"), ["skill-in-/beta"]);
    assert.strictEqual(helpers.length, 3);

    yield* TestClock.adjust("29 seconds");
    assert.strictEqual(helpers[2]!.closed, false);
    yield* TestClock.adjust("1 second");
    assert.strictEqual(helpers[2]!.closed, true);
    assert.deepStrictEqual(yield* read("/alpha", "/home-b"), ["skill-in-/alpha"]);
    assert.strictEqual(helpers.length, 4);

    yield* Scope.close(providerScope, Exit.void);
    assert.strictEqual(helpers[3]!.closed, true);
  }).pipe(Effect.provideService(HostProcess.Platform, "linux")),
);

it.effect("closing the provider stops a probed Codex during or after the probe", () =>
  Effect.gen(function* () {
    const { helpers, spawner, startupWork } = makeFakeCodexAppServers();
    const check = (providerScope: Scope.Scope) =>
      checkCodexProviderStatus(defaultCodexSettings, undefined, {}).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(Scope.Scope, providerScope),
      );
    startupWork.busy = true;

    // The snapshot does not wait for Codex's startup work, but shutdown does not either.
    const afterProbe = yield* Scope.make();
    assert.strictEqual((yield* check(afterProbe)).status, "error");
    yield* Deferred.await(startupWork.polled);
    assert.strictEqual(helpers[0]!.closed, false);
    yield* Scope.close(afterProbe, Exit.void);
    assert.strictEqual(helpers[0]!.closed, true);

    // Shutdown can also interrupt a probe in flight, after the provider scope started closing.
    startupWork.holdAccount = true;
    const duringProbe = yield* Scope.make();
    yield* Effect.forkIn(check(duringProbe), duringProbe);
    yield* Deferred.await(startupWork.accountRequested);
    yield* Scope.close(duringProbe, Exit.void);
    assert.strictEqual(helpers[1]!.closed, true);
  }).pipe(Effect.provide(NodeServices.layer), Effect.provideService(HostProcess.Platform, "linux")),
);

it("maps current Codex model capability fields", () => {
  const capabilities = mapCodexModelCapabilities({
    additionalSpeedTiers: [],
    defaultReasoningEffort: "super-high",
    description: "Test model",
    displayName: "GPT Test",
    hidden: false,
    id: "gpt-test",
    isDefault: true,
    model: "gpt-test",
    availableAccessPrograms: { cyber: ["standard", "daybreakBlue"] },
    defaultServiceTier: "flex",
    serviceTiers: [
      {
        id: "priority",
        name: "Fast",
        description: "Lower latency responses.",
      },
      {
        id: "flex",
        name: "Flex",
        description: "Lower-cost asynchronous routing.",
      },
    ],
    supportedReasoningEfforts: [
      {
        description: "Maximum reasoning",
        reasoningEffort: "super-high",
      },
    ],
  });

  assert.deepStrictEqual(capabilities.optionDescriptors, [
    {
      id: "reasoningEffort",
      label: "Reasoning",
      type: "select",
      options: [{ id: "super-high", label: "super-high", isDefault: true }],
      currentValue: "super-high",
    },
    {
      id: "serviceTier",
      label: "Service Tier",
      type: "select",
      options: [
        { id: "default", label: "Standard" },
        {
          id: "priority",
          label: "Fast",
          description: "Lower latency responses.",
        },
        {
          id: "flex",
          label: "Flex",
          description: "Lower-cost asynchronous routing.",
          isDefault: true,
        },
      ],
      currentValue: "flex",
    },
    {
      id: "cyberAccessProgram",
      label: "Cyber Access",
      type: "select",
      options: [
        { id: "standard", label: "Standard", isDefault: true },
        { id: "daybreakBlue", label: "Daybreak Blue" },
      ],
      currentValue: "standard",
    },
  ]);
});

it("uses standard routing when the catalog has no default service tier", () => {
  const capabilities = mapCodexModelCapabilities({
    additionalSpeedTiers: ["fast"],
    defaultReasoningEffort: "medium",
    defaultServiceTier: null,
    description: "Test model",
    displayName: "GPT Test",
    hidden: false,
    id: "gpt-test",
    isDefault: true,
    model: "gpt-test",
    serviceTiers: [
      {
        id: "priority",
        name: "Fast",
        description: "1.5x speed, increased usage",
      },
      {
        id: "ultrafast",
        name: "Ultrafast",
        description: "The fastest available responses for latency-sensitive work.",
      },
    ],
    supportedReasoningEfforts: [],
  });

  assert.deepStrictEqual(capabilities.optionDescriptors, [
    {
      id: "serviceTier",
      label: "Service Tier",
      type: "select",
      options: [
        { id: "default", label: "Standard", isDefault: true },
        {
          id: "priority",
          label: "Fast",
          description: "1.5x speed, increased usage",
        },
        {
          id: "ultrafast",
          label: "Ultrafast",
          description: "Even faster, more expensive",
        },
      ],
      currentValue: "default",
    },
  ]);
});

it("uses configured native model over the catalog recommendation", () => {
  const models = applyNativeCodexDefaultModel(
    [
      { slug: "catalog", name: "Catalog", isCustom: false, isDefault: true, capabilities: null },
      { slug: "configured", name: "Configured", isCustom: false, capabilities: null },
    ],
    "configured",
  );
  assert.deepStrictEqual(
    models.filter((m) => m.isDefault).map((m) => m.slug),
    ["configured"],
  );
});
it("preserves a configured model absent from discovery", () => {
  const models = applyNativeCodexDefaultModel([], "provider/model-x");
  assert.equal(models[0]?.slug, "provider/model-x");
  assert.equal(models[0]?.isDefault, true);
});
it("uses a native catalog default only when configuration is unset", () => {
  const models = applyNativeCodexDefaultModel([
    { slug: "native", name: "Native", isDefault: true, isCustom: false, capabilities: null },
  ]);
  assert.equal(models.find((m) => m.isDefault)?.slug, "native");
  assert.equal(
    applyNativeCodexDefaultModel([
      { slug: "first", name: "First", isCustom: false, capabilities: null },
    ]).some((m) => m.isDefault),
    false,
  );
});

const decodeCodexSettings = Schema.decodeSync(CodexSettings);
const decodeRequest = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
      method: Schema.String,
    }),
  ),
);
const account = {
  account: { type: "chatgpt", email: "test@example.com", planType: "pro" },
  requiresOpenaiAuth: false,
} as const;

it.live("retains subprocess diagnostics and exit code in the provider probe failure", () =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fs = yield* FileSystem.FileSystem;
    const homePath = yield* fs.makeTempDirectoryScoped();
    const diagnostic = "error: Invalid project config: unknown field in config.toml";
    const substitute = ChildProcessSpawner.make(() =>
      spawner.spawn(
        ChildProcess.make(
          process.execPath,
          [
            "-e",
            `process.stdin.once('data', () => process.stderr.write(${JSON.stringify(`${diagnostic}; Bearer fake-private-value\n`)}, () => process.exit(1)));`,
          ],
          { env: {}, extendEnv: false },
        ),
      ),
    );
    const provider = yield* checkCodexProviderStatus(
      decodeCodexSettings({ binaryPath: "codex-stderr-test", homePath }),
    ).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, substitute));

    assert.equal(provider.status, "error");
    assert.equal(provider.auth.status, "unknown");
    assert.equal(
      provider.message,
      `Codex app-server provider probe failed: Codex App Server process exited with code 1: ${diagnostic}; Bearer [REDACTED].`,
    );
    assert.notInclude(JSON.stringify(provider), "fake-private-value");
  }).pipe(Effect.provide(NodeServices.layer)),
);

const startProbe = Effect.fn("startProbe")(function* (
  hang: ReadonlyArray<string>,
  requiresOpenaiAuth = false,
  access?: {
    readonly programs: ReadonlyArray<string>;
    readonly config: Record<string, unknown> | null;
    readonly apiKey?: boolean;
  },
) {
  const fs = yield* FileSystem.FileSystem;
  const homePath = yield* fs.makeTempDirectoryScoped();
  yield* fs.writeFileString(
    `${homePath}/models_cache.json`,
    JSON.stringify({ fetched_at: DateTime.formatIso(yield* DateTime.now) }),
  );
  const output = yield* Queue.unbounded<Uint8Array>();
  const requests = new Map(
    yield* Effect.forEach(
      ["account/read", "skills/list", "model/list/1", "model/list/2", "account/rateLimits/read"],
      (method) =>
        Deferred.make<string | number>().pipe(Effect.map((signal) => [method, signal] as const)),
    ),
  );
  const stopped = yield* Deferred.make<void>();
  const reply = (id: string | number, result: unknown) =>
    Queue.offer(output, new TextEncoder().encode(`${JSON.stringify({ id, result })}\n`));
  let modelRequests = 0;
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      if (ChildProcess.isStandardCommand(command) && command.command === "pgrep") {
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(2),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(1)),
          exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(1) }),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: Stream.empty,
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        });
      }
      yield* Effect.addFinalizer(() => Deferred.succeed(stopped, undefined));
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Deferred.await(stopped).pipe(Effect.as(ChildProcessSpawner.ExitCode(0))),
        exitStatus: Deferred.await(stopped).pipe(
          Effect.as({ _tag: "Exited" as const, code: ChildProcessSpawner.ExitCode(0) }),
        ),
        isRunning: Deferred.isDone(stopped).pipe(Effect.map((done) => !done)),
        kill: () => Deferred.succeed(stopped, undefined).pipe(Effect.asVoid),
        unref: Effect.succeed(Effect.void),
        stdin: Sink.forEach((bytes: Uint8Array) =>
          Effect.forEach(
            new TextDecoder().decode(bytes).split("\n").filter(Boolean),
            (line) =>
              Effect.gen(function* () {
                const { id, method } = decodeRequest(line);
                if (id === undefined) return;
                const request = method === "model/list" ? `${method}/${++modelRequests}` : method;
                const signal = requests.get(request);
                if (signal) yield* Deferred.succeed(signal, id);
                if (hang.includes(request) || method === "account/read") return;
                if (method === "initialize") {
                  yield* reply(id, {
                    userAgent: "codex/0.163.0",
                    codexHome: homePath,
                    platformFamily: "unix",
                    platformOs: "linux",
                  });
                } else if (method === "model/list") {
                  yield* reply(id, {
                    data: [
                      {
                        id: "gpt-test",
                        model: "gpt-test",
                        displayName: "Test",
                        description: "",
                        hidden: false,
                        isDefault: true,
                        defaultReasoningEffort: "high",
                        supportedReasoningEfforts: [],
                        ...(access ? { availableAccessPrograms: { cyber: access.programs } } : {}),
                      },
                    ],
                    nextCursor: null,
                  });
                } else if (method === "plugin/installed") {
                  yield* reply(id, { marketplaces: [], marketplaceLoadErrors: [] });
                } else if (method === "skills/list") {
                  yield* reply(id, { data: [] });
                } else if (method === "account/rateLimits/read") {
                  yield* reply(id, {
                    rateLimits: { primary: null, secondary: null, credits: null, planType: "pro" },
                  });
                } else if (method === "configRequirements/read") {
                  yield* reply(id, { requirements: null });
                } else if (method === "config/read") {
                  if (access?.config === null) {
                    yield* Queue.offer(
                      output,
                      new TextEncoder().encode(
                        `${JSON.stringify({ id, error: { code: -32603, message: "Fixture read failed" } })}\n`,
                      ),
                    );
                  } else {
                    yield* reply(id, { config: access?.config ?? {}, origins: {}, layers: null });
                  }
                }
              }),
            { discard: true },
          ),
        ),
        stdout: Stream.fromQueue(output),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
  const fiber = yield* checkCodexProviderStatus(
    decodeCodexSettings({
      homePath,
      customModels: [
        {
          slug: "custom-model",
          ...(access
            ? {
                capabilities: {
                  optionDescriptors: [
                    {
                      id: "cyberAccessProgram",
                      type: "select",
                      label: "Stored custom option",
                      options: [{ id: "daybreakBlue", label: "Daybreak Blue" }],
                    },
                  ],
                },
              }
            : {}),
        },
      ],
    }),
  ).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner), Effect.forkChild);
  const requested = (method: string) => Deferred.await(requests.get(method)!);
  return {
    fiber,
    requested,
    authenticate: requested("account/read").pipe(
      Effect.flatMap((id) =>
        reply(id, {
          ...account,
          ...(access?.apiKey ? { account: { type: "apiKey" } } : {}),
          requiresOpenaiAuth,
        }),
      ),
    ),
    finishSkills: requested("skills/list").pipe(Effect.flatMap((id) => reply(id, { data: [] }))),
    stopped,
  };
});

it.layer(NodeServices.layer)("Codex probe budget", (it) => {
  it.effect.each([
    {
      name: "ordinary",
      programs: ["standard"],
      config: {},
      options: ["standard"],
      value: "standard",
    },
    {
      name: "standard plus Blue",
      programs: ["standard", "daybreakBlue"],
      config: {},
      options: ["standard", "daybreakBlue"],
      value: "standard",
    },
    {
      name: "native Blue",
      programs: ["standard", "daybreakBlue", "daybreakRed"],
      config: { daybreak: true },
      options: ["standard", "daybreakBlue"],
      value: "daybreakBlue",
    },
    {
      name: "Blue is the only supported program",
      programs: ["daybreakBlue"],
      config: {},
      options: ["daybreakBlue", "standard"],
      value: "daybreakBlue",
    },
    {
      name: "out of scope only",
      programs: ["daybreakRed"],
      config: { daybreak: true },
      options: undefined,
      value: undefined,
    },
    {
      name: "unreadable configuration",
      programs: ["standard", "daybreakBlue"],
      config: null,
      options: ["standard", "daybreakBlue"],
      value: undefined,
    },
    {
      name: "API key with programs disabled",
      programs: ["standard", "daybreakBlue"],
      config: { features: { api_key_cyber_access_programs: false } },
      apiKey: true,
      options: undefined,
      value: undefined,
    },
    {
      name: "API key with unreadable configuration",
      programs: ["standard", "daybreakBlue"],
      config: null,
      apiKey: true,
      options: undefined,
      value: undefined,
    },
  ])("publishes the supported Codex options for $name", (fixture) =>
    Effect.gen(function* () {
      const probe = yield* startProbe([], false, fixture);
      yield* probe.authenticate;
      const provider = yield* Fiber.join(probe.fiber);
      const descriptor = provider.models[0]?.capabilities?.optionDescriptors?.find(
        (option) => option.id === "cyberAccessProgram",
      );
      assert.deepStrictEqual(
        descriptor?.type === "select" ? descriptor.options.map((option) => option.id) : undefined,
        fixture.options,
      );
      assert.strictEqual(descriptor?.currentValue, fixture.value);
      assert.isFalse(
        provider.models[1]?.capabilities?.optionDescriptors?.some(
          (option) => option.id === "cyberAccessProgram",
        ) ?? false,
      );
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the first complete catalog when its refresh never answers", () =>
    Effect.gen(function* () {
      const probe = yield* startProbe(["model/list/2"]);
      yield* probe.authenticate;
      yield* probe.requested("model/list/2");
      yield* TestClock.adjust("20 seconds");
      const provider = yield* Fiber.join(probe.fiber);
      assert.strictEqual(provider.status, "ready");
      assert.strictEqual(provider.auth.status, "authenticated");
      assert.deepStrictEqual(
        provider.models.map((model) => model.slug),
        ["gpt-test", "custom-model"],
      );
    }).pipe(Effect.scoped),
  );

  it.effect("warns with authentication and custom models when no catalog arrives", () =>
    Effect.gen(function* () {
      const probe = yield* startProbe(["model/list/1"]);
      yield* probe.authenticate;
      yield* probe.requested("model/list/1");
      yield* TestClock.adjust("20 seconds");
      const provider = yield* Fiber.join(probe.fiber);
      assert.strictEqual(provider.status, "warning");
      assert.strictEqual(provider.auth.status, "authenticated");
      assert.strictEqual(provider.message, "Codex did not return its model catalog in time.");
      assert.deepStrictEqual(
        provider.models.map((model) => model.slug),
        ["custom-model"],
      );
    }).pipe(Effect.scoped),
  );

  it.effect(
    "starts discovery budgets after account readiness and waits for the skills response",
    () =>
      Effect.gen(function* () {
        const probe = yield* startProbe(["skills/list", "account/rateLimits/read"], true);
        yield* probe.requested("account/read");
        yield* TestClock.adjust("19 seconds");
        yield* probe.authenticate;
        yield* probe.requested("skills/list");
        yield* probe.requested("account/rateLimits/read");
        yield* probe.requested("model/list/2");
        yield* TestClock.adjust("20 seconds");
        assert.isFalse(yield* Deferred.isDone(probe.stopped));
        yield* probe.finishSkills;
        const provider = yield* Fiber.join(probe.fiber);
        assert.strictEqual(provider.status, "ready");
        assert.strictEqual(provider.auth.status, "authenticated");
        assert.deepStrictEqual(
          provider.models.map((model) => model.slug),
          ["gpt-test", "custom-model"],
        );
        assert.deepStrictEqual(provider.skills, []);
        assert.strictEqual(provider.usageLimits?.unavailable?.reason, "probeFailed");
      }).pipe(Effect.scoped),
  );

  it.effect("retains a completed probe when cleanup exceeds the work budget", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const complete = yield* Deferred.make<void>();
      const cleanupStarted = yield* Deferred.make<void>();
      const cleanupFinished = yield* Deferred.make<void>();
      const fiber = yield* checkCodexProviderStatus(decodeCodexSettings({}), () =>
        Effect.gen(function* () {
          yield* Effect.addFinalizer(() =>
            Deferred.succeed(cleanupStarted, undefined).pipe(
              Effect.andThen(Deferred.await(cleanupFinished)),
            ),
          );
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(complete);
          return { account, version: undefined, models: [], skills: [] };
        }),
      ).pipe(Effect.forkChild);
      yield* Deferred.await(started);
      yield* TestClock.adjust(18_500);
      yield* Deferred.succeed(complete, undefined);
      yield* Deferred.await(cleanupStarted);
      yield* TestClock.adjust("2 seconds");
      yield* Deferred.succeed(cleanupFinished, undefined);
      const provider = yield* Fiber.join(fiber);
      assert.strictEqual(provider.status, "ready");
      assert.strictEqual(provider.auth.status, "authenticated");
    }),
  );

  it.effect(
    "keeps waiting for account readiness beyond the former budget and releases on cancel",
    () =>
      Effect.gen(function* () {
        const probe = yield* startProbe([]);
        yield* probe.requested("account/read");
        yield* TestClock.adjust("20 seconds");
        assert.isFalse(yield* Deferred.isDone(probe.stopped));
        yield* Fiber.interrupt(probe.fiber);
        assert.isTrue(Exit.hasInterrupts(yield* Fiber.await(probe.fiber)));
        yield* Deferred.await(probe.stopped);
      }).pipe(Effect.scoped),
  );
});

it("reports native quota only for an OpenAI login on a native route", () => {
  const chatgpt = { type: "chatgpt", email: "a@example.com", planType: "pro" } as const;
  const hub = {
    model_provider: "hub",
    model_providers: { hub: { base_url: "https://hub.example.com/v1" } },
  };
  const cases = [
    ["default route", chatgpt, true, {}, true],
    ["openai base url", chatgpt, true, { openai_base_url: "https://chatgpt.com/x" }, true],
    ["openai proxy url", chatgpt, true, { openai_base_url: "https://proxy.example.com" }, false],
    ["custom provider", chatgpt, true, hub, false],
    ["unknown provider id", chatgpt, true, { model_provider: "missing" }, false],
    ["unreadable config", chatgpt, true, null, false],
    ["login not required", chatgpt, false, {}, false],
    ["api key", { type: "apiKey" }, true, {}, false],
  ] as const;
  for (const [name, account, requiresOpenaiAuth, config, expected] of cases) {
    assert.strictEqual(
      codexRoutesSpendNativeQuota({ account, requiresOpenaiAuth }, config),
      expected,
      name,
    );
  }
  // The custom endpoint is what a usage-limit hub is matched against.
  assert.strictEqual(codexCustomEndpoint(hub), "https://hub.example.com");
  assert.strictEqual(
    codexCustomEndpoint({ openai_base_url: "http://127.0.0.1:8317/v1" }),
    "http://127.0.0.1:8317",
  );
  assert.strictEqual(codexCustomEndpoint({ openai_base_url: "https://chatgpt.com/x" }), undefined);
  assert.strictEqual(codexCustomEndpoint({}), undefined);
});

it("offers only the modes whose sandbox Codex's managed requirements allow", () => {
  assert.deepStrictEqual(
    codexSupportedRuntimeModes({
      requirements: { allowedSandboxModes: ["read-only", "workspace-write"] },
    }),
    ["approval-required", "auto-accept-edits", "auto"],
  );
  assert.deepStrictEqual(
    codexSupportedRuntimeModes({ requirements: { allowedSandboxModes: ["workspace-write"] } }),
    ["auto-accept-edits", "auto"],
  );
  assert.strictEqual(codexSupportedRuntimeModes({ requirements: null }), undefined);
  assert.strictEqual(codexSupportedRuntimeModes({ requirements: {} }), undefined);
  assert.strictEqual(codexSupportedRuntimeModes(undefined), undefined);
});
