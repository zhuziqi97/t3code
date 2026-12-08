import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstallState,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../serverSettings.ts";
import * as CodexInstallation from "./CodexInstallation.ts";
import * as AntigravityInstallation from "./AntigravityInstallation.ts";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import { makeProviderInstallationProbe } from "@t3tools/provider-core/server/snapshotProbe";
import * as ProviderInstallation from "./providerInstallation.ts";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";
import * as VendorCliInstallation from "./VendorCliInstallation.ts";

const instanceId = ProviderInstanceId.make("antigravity");
const driver = ProviderDriverKind.make("antigravity");
const state: ProviderInstallState = {
  driver,
  operationId: null,
  phase: "idle",
  downloadedBytes: 0,
  totalBytes: null,
  version: null,
  installedVersion: null,
  canRemove: false,
  message: null,
};

function instance(kind = driver, id = instanceId, enabled = false): ProviderInstance {
  return {
    instanceId: id,
    driverKind: kind,
    enabled,
    displayName: undefined,
    continuationIdentity: { driverKind: kind, continuationKey: instanceId },
    get orchestrationAdapter(): never {
      throw new Error("Installation must not start a provider session.");
    },
    get snapshot(): never {
      throw new Error("Installation routing must not probe the provider.");
    },
    get textGeneration(): never {
      throw new Error("Installation must not generate text.");
    },
  };
}

const makeHarness = Effect.fn("providerInstallation.test.makeHarness")(function* (
  input: {
    instance?: ProviderInstance;
    instances?: ReadonlyArray<ProviderInstance>;
    others?: ReadonlyArray<ProviderInstance>;
    settings?: Parameters<typeof ServerSettings.layerTest>[0];
    installFailure?: AntigravityInstallation.AntigravityInstallationError;
    /** The states an install passes through, whoever started it. */
    installStates?: ReadonlyArray<ProviderInstallState>;
    /** A managed Antigravity runtime is on disk. */
    managedRuntime?: boolean;
    /** A compatible `agy` resolves on PATH. */
    agyOnPath?: boolean;
    /** Operation ids the vendor service owns. */
    vendorOperations?: ReadonlyArray<string>;
    /** The vendor service's current phase. */
    vendorPhase?: ProviderInstallState["phase"] | undefined;
  } = {},
) {
  const calls: string[] = [];
  const vendorStarts: VendorCliInstallation.VendorCliInstallInput[] = [];
  const observed = yield* Deferred.make<void>();
  let protectedPaths: ReadonlyArray<string> = [];
  const configured = input.instance ?? instance();
  const all = input.instances ?? [configured, ...(input.others ?? [])];
  const refreshedInstances: ProviderInstanceId[] = [];
  const dependencies = Layer.mergeAll(
    ServerSettings.layerTest(input.settings),
    Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
      getInstance: (id) => Effect.succeed(all.find((entry) => entry.instanceId === id)),
      listInstances: Effect.succeed(all),
      listUnavailable: Effect.succeed([]),
    }),
    Layer.mock(ProviderRegistry.ProviderRegistry)({
      refreshInstance: (id) =>
        Effect.sync(() => {
          calls.push("refresh");
          refreshedInstances.push(id);
          return [];
        }),
    }),
    Layer.mock(VendorCliInstallation.VendorCliInstallation)({
      start: (input) =>
        Effect.sync(() => {
          calls.push(`vendor-start:${input.driver}`);
          vendorStarts.push(input);
          return { ...state, driver: ProviderDriverKind.make(input.driver) };
        }),
      cancel: (vendorDriver, operationId) =>
        input.vendorOperations?.includes(operationId)
          ? Effect.sync(() => {
              calls.push(`vendor-cancel:${vendorDriver}`);
              return { ...state, driver: ProviderDriverKind.make(vendorDriver) };
            })
          : Effect.fail(
              new VendorCliInstallation.VendorCliInstallationError({
                driver: vendorDriver,
                operation: "cancel",
                detail: "This installation is no longer current.",
              }),
            ),
      state: (vendorDriver) =>
        Effect.succeed({
          ...state,
          driver: ProviderDriverKind.make(vendorDriver),
          phase: input.vendorPhase ?? "idle",
        }),
      changes: (vendorDriver) =>
        Stream.succeed({ ...state, driver: ProviderDriverKind.make(vendorDriver) }),
    }),
    Layer.mock(CodexInstallation.CodexInstallation)({
      managedDirectory: "/unused-managed-codex",
      start: Effect.sync(() => {
        calls.push("codex-start");
        return { ...state, driver: ProviderDriverKind.make("codex") };
      }),
      cancel: () =>
        Effect.sync(() => {
          calls.push("codex-cancel");
          return { ...state, driver: ProviderDriverKind.make("codex") };
        }),
      state: Effect.succeed({ ...state, driver: ProviderDriverKind.make("codex") }),
      changes: Stream.succeed({ ...state, driver: ProviderDriverKind.make("codex") }),
      checkForUpdate: Effect.void,
      remove: (paths) =>
        Effect.sync(() => {
          protectedPaths = paths ?? [];
          calls.push("codex-remove");
        }),
    }),
    Layer.mock(AntigravityInstallation.AntigravityInstallation)({
      managedDirectory: "/unused-managed-runtime",
      supported: true,
      latestVersion: Effect.succeed(null),
      latestVersionChanges: Stream.succeed(null),
      checkForUpdate: Effect.void,
      checkLegacyRuntime: (binaryPath) =>
        Effect.succeed(
          binaryPath === "C:\\old\\agy_acp_server.exe"
            ? "install"
            : binaryPath === "D:\\old\\agy_acp_server.exe"
              ? "reused"
              : "current",
        ),
      fetchChannelVersion: Effect.succeed(null),
      invalidateUpdateCheck: Effect.void,
      start: Effect.sync(() => {
        calls.push("start");
        return { ...state, operationId: "install-1", phase: "downloading" as const };
      }).pipe(
        Effect.andThen((started) =>
          input.installFailure ? Effect.fail(input.installFailure) : Effect.succeed(started),
        ),
      ),
      cancel: () =>
        Effect.sync(() => {
          calls.push("cancel");
          return state;
        }),
      state: Effect.succeed({ ...state, canRemove: input.managedRuntime ?? false }),
      resolveCompatiblePath: () =>
        Effect.succeed(
          input.agyOnPath
            ? {
                executablePath: "/usr/local/bin/agy",
                source: "path" as const,
                version: "1.0.0",
                managedVersionDirectory: null,
              }
            : null,
        ),
      // Ends after its last state is handled, so `observed` marks the end of the service's watch.
      changes: Stream.fromIterable(input.installStates ?? [state]).pipe(
        Stream.ensuring(Deferred.succeed(observed, undefined)),
      ),
      remove: (paths) =>
        Effect.sync(() => {
          protectedPaths = paths ?? [];
          calls.push("remove");
        }),
    }),
  );
  const context = yield* Layer.build(ProviderInstallation.layer.pipe(Layer.provide(dependencies)));
  const router = yield* Effect.service(ProviderInstallation.ProviderInstallation).pipe(
    Effect.provide(context),
  );
  return {
    router,
    calls,
    vendorStarts,
    observed,
    refreshedInstances,
    protectedPaths: () => protectedPaths,
  };
});

const installed = (operationId: string, phase: ProviderInstallState["phase"]) => ({
  ...state,
  operationId,
  phase,
  installedVersion: phase === "succeeded" ? "1.5.8" : null,
});

describe("provider installation routing", () => {
  it.effect("starts migration through the existing Antigravity instance", () =>
    Effect.gen(function* () {
      const configured = instance(driver, instanceId, true);
      const { router, calls } = yield* makeHarness({
        instance: configured,
        settings: {
          providerInstances: {
            [configured.instanceId]: {
              driver: configured.driverKind,
              config: { binaryPath: "C:\\old\\agy_acp_server.exe" },
            },
          },
        },
      });
      yield* router.migrateLegacyAntigravity;
      assert.deepEqual(calls, ["start"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("continues migrating the other instance when an Antigravity install fails", () =>
    Effect.gen(function* () {
      const otherId = ProviderInstanceId.make("antigravity-local-cli");
      const { router, calls, refreshedInstances } = yield* makeHarness({
        instances: [instance(driver, instanceId, true), instance(driver, otherId, true)],
        settings: {
          providerInstances: {
            [instanceId]: { driver, config: { binaryPath: "C:\\old\\agy_acp_server.exe" } },
            [otherId]: { driver, config: { binaryPath: "D:\\old\\agy_acp_server.exe" } },
          },
        },
        installFailure: new AntigravityInstallation.AntigravityInstallationError({
          operation: "start",
          detail: "Could not reach the release server.",
        }),
      });
      yield* router.migrateLegacyAntigravity;
      assert.deepEqual(calls, ["start", "refresh"]);
      assert.deepEqual(refreshedInstances, [otherId]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("discovers disabled installations without starting health, auth, or installation", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const platform = yield* HostProcess.Platform;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-install-discovery-" });
      const present = path.join(directory, "present");
      const missingDirectory = path.join(directory, "missing");
      const deniedDirectory = path.join(directory, "denied");
      yield* fs.makeDirectory(present);
      yield* fs.makeDirectory(missingDirectory);
      const command = platform === "win32" ? "test-pi.exe" : "test-pi";
      const executable = path.join(present, command);
      yield* fs.writeFileString(executable, "This entry must never execute.");
      yield* fs.chmod(executable, 0o755);
      const foundId = ProviderInstanceId.make("pi-present");
      const missingId = ProviderInstanceId.make("pi-missing");
      const unknownId = ProviderInstanceId.make("other");
      const deniedId = ProviderInstanceId.make("pi-denied");
      const pi = ProviderDriverKind.make("pi");
      const found = instance(pi, foundId);
      const missing = instance(pi, missingId);
      const denied = instance(pi, deniedId);
      Object.assign(found, {
        probeInstallation: yield* makeProviderInstallationProbe(command, { PATH: present }),
      });
      Object.assign(missing, {
        probeInstallation: yield* makeProviderInstallationProbe(command, {
          PATH: missingDirectory,
        }),
      });
      Object.assign(denied, {
        probeInstallation: yield* makeProviderInstallationProbe(command, {
          PATH: deniedDirectory,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            stat: (filePath) =>
              Effect.fail(
                PlatformError.systemError({
                  _tag: "PermissionDenied",
                  module: "FileSystem",
                  method: "stat",
                  pathOrDescriptor: filePath,
                }),
              ),
          }),
        ),
      });
      const harness = yield* makeHarness({
        instances: [found, missing, denied, instance(driver, unknownId)],
      });
      assert.deepEqual(yield* harness.router.discover, [
        { instanceId: foundId, driver: pi, installed: true, version: null },
        { instanceId: missingId, driver: pi, installed: false, version: null },
        { instanceId: deniedId, driver: pi, installed: null, version: null },
        { instanceId: unknownId, driver, installed: null, version: null },
      ]);
      yield* fs.remove(executable);
      assert.deepEqual(yield* harness.router.discover, [
        { instanceId: foundId, driver: pi, installed: false, version: null },
        { instanceId: missingId, driver: pi, installed: false, version: null },
        { instanceId: deniedId, driver: pi, installed: null, version: null },
        { instanceId: unknownId, driver, installed: null, version: null },
      ]);
      assert.deepEqual(harness.calls, []);
      assert.isFalse(found.enabled);
      assert.isFalse(missing.enabled);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect.each([
    { phase: "succeeded", enabled: true, checkFails: false, expectedChecks: 1 },
    { phase: "succeeded", enabled: true, checkFails: true, expectedChecks: 1 },
    { phase: "cancelled", enabled: true, checkFails: false, expectedChecks: 0 },
  ] as const)(
    "checks account access once after an installation is $phase, enabled=$enabled, checkFails=$checkFails",
    ({ phase, enabled, checkFails, expectedChecks }) =>
      Effect.gen(function* () {
        let checks = 0;
        // No client starts this install: the provider update flow runs the installer itself.
        const harness = yield* makeHarness({
          installStates: [
            installed("install-1", "downloading"),
            installed("install-1", phase),
            { ...installed("install-1", phase), version: "1.5.8" },
          ],
          instance: Object.assign(instance(), {
            enabled,
            refreshModels: () =>
              Effect.sync(() => {
                checks++;
              }).pipe(
                Effect.andThen(
                  checkFails
                    ? Effect.fail(
                        new ProviderDriverError({
                          driver,
                          instanceId,
                          detail: "Sign in required.",
                        }),
                      )
                    : Effect.void,
                ),
              ),
          }),
        });
        yield* Deferred.await(harness.observed);
        assert.strictEqual(checks, expectedChecks);
        assert.deepEqual(harness.calls, expectedChecks > 0 ? ["refresh"] : []);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("protects another instance's binary found through its own PATH", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const platform = yield* HostProcess.Platform;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-provider-install-route-" });
      const binary = platform === "win32" ? "agy-test.exe" : "agy-test";
      const executable = path.join(directory, binary);
      yield* fs.writeFileString(executable, "test");
      yield* fs.chmod(executable, 0o755);
      const other = ProviderInstanceId.make("antigravity-work");
      const harness = yield* makeHarness({
        settings: {
          providerInstances: {
            [other]: {
              driver,
              config: { binaryPath: binary },
              environment: [{ name: "PATH", value: directory, sensitive: false }],
            },
          },
        },
      });
      yield* harness.router.remove({ instanceId });
      assert.include(harness.protectedPaths(), executable);
      assert.deepEqual(harness.calls, ["remove", "refresh"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect.each([
    { kind: "claudeAgent", config: {}, expected: "vendor-start:claudeAgent" },
    { kind: "claudeAgent", config: { binaryPath: "claude" }, expected: "vendor-start:claudeAgent" },
    { kind: "codex", config: {}, expected: "vendor-start:codex" },
    { kind: "codex", config: { setupMode: "existing" }, expected: "vendor-start:codex" },
    { kind: "codex", config: { setupMode: "managed" }, expected: "codex-start" },
    { kind: "antigravity", config: {}, expected: "vendor-start:antigravity" },
    // Settings' Update and Reinstall keep maintaining a managed runtime that is already there.
    { kind: "antigravity", config: {}, managedRuntime: true, expected: "start" },
    // A runtime the running vendor install's fallback just made does not take the request over.
    {
      kind: "antigravity",
      config: {},
      managedRuntime: true,
      vendorPhase: "downloading",
      expected: "vendor-start:antigravity",
    },
    // Settings' Install managed runtime next to a compatible `agy` on PATH, which the script would keep.
    { kind: "antigravity", config: {}, agyOnPath: true, expected: "start" },
  ] as const)(
    "installs $kind with $config through $expected",
    ({ kind, config, managedRuntime, agyOnPath, vendorPhase, expected }) =>
      Effect.gen(function* () {
        const id = ProviderInstanceId.make(kind);
        const harness = yield* makeHarness({
          managedRuntime: managedRuntime === true,
          agyOnPath: agyOnPath === true,
          vendorPhase,
          instance: instance(ProviderDriverKind.make(kind), id),
          settings: {
            providerInstances: { [id]: { driver: ProviderDriverKind.make(kind), config } },
          },
        });
        yield* harness.router.start({ instanceId: id });
        assert.deepEqual(harness.calls, [expected]);
        // Only Antigravity has a fallback, and it is the managed runtime.
        assert.strictEqual(
          harness.vendorStarts[0]?.fallback !== undefined,
          expected === "vendor-start:antigravity",
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect.each([
    { operationId: "vendor-1", expected: "vendor-cancel:antigravity" },
    { operationId: "install-1", expected: "cancel" },
  ])("cancels Antigravity operation $operationId through $expected", ({ operationId, expected }) =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ vendorOperations: ["vendor-1"] });
      yield* harness.router.cancel({ instanceId, operationId });
      assert.deepEqual(harness.calls, [expected]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect.each([
    { kind: "claudeAgent", binaryPath: "/opt/claude/bin/claude" },
    { kind: "codex", binaryPath: "~/bin/codex" },
  ])("refuses to install $kind over a custom executable", ({ kind, binaryPath }) =>
    Effect.gen(function* () {
      const id = ProviderInstanceId.make(kind);
      const harness = yield* makeHarness({
        instance: instance(ProviderDriverKind.make(kind), id),
        settings: {
          providerInstances: {
            [id]: { driver: ProviderDriverKind.make(kind), config: { binaryPath } },
          },
        },
      });
      const error = yield* Effect.flip(harness.router.start({ instanceId: id }));
      assert.include(error.detail, "custom executable");
      assert.deepEqual(harness.calls, []);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
