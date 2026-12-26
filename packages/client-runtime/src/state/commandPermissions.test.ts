import { SessionHttpClientUnavailable } from "./environmentSessions.ts";
import { createEnvironmentSessionAtoms } from "./session.ts";
import { requestGuarded, runStreamGuarded } from "../rpc/client.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type { RpcSession } from "../rpc/session.ts";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  type AuthSessionState,
} from "@t3tools/contracts/auth";
import { ThreadId, RunId, EnvironmentId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { type PeerLinkSummary } from "@t3tools/contracts/peerLink";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { createCommandPermissions } from "./commandPermissions.ts";
import { createEnvironmentRpcCommand, runAtomCommand } from "./runtime.ts";
import { AVAILABLE_CONNECTION_STATE, BearerConnectionTarget } from "../connection/model.ts";
import { createPeerLinkEnvironmentAtoms } from "./peerLinks.ts";

const env = EnvironmentId.make("target");
const other = EnvironmentId.make("other");
const grant = (allowed: boolean): AuthSessionState => ({
  authenticated: true,
  auth: {
    policy: "remote-reachable",
    bootstrapMethods: [],
    sessionMethods: [],
    sessionCookieName: "test",
  },
  scopes: allowed ? [AuthOrchestrationOperateScope] : [],
  permissions: allowed ? [AuthOrchestrationOperateScope] : [],
});
const runtime = Atom.runtime(
  Layer.succeed(EnvironmentRegistry, {
    run: (_id: EnvironmentId, effect: Effect.Effect<unknown>) => effect,
  } as unknown as EnvironmentRegistry["Service"]),
);
const sessions = createEnvironmentSessionAtoms(runtime).sessionStateAtom;
function seedSession<A>(registry: AtomRegistry.AtomRegistry, atom: Atom.Atom<A>, value: A) {
  registry.ensureNode(atom).setInitialValue(value);
}
const permissions = createCommandPermissions(runtime, WS_METHODS.scheduledTasksDelete);
const setup = Effect.gen(function* () {
  const registry = AtomRegistry.make();
  registry.mount(sessions(env));
  yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
  return registry;
});

describe("command permissions", () => {
  it("requires provider management to prepare a Registry agent on the destination at execution", async () => {
    const registry = AtomRegistry.make();
    const unmountTarget = registry.mount(sessions(env));
    const unmountOther = registry.mount(sessions(other));
    let installations = 0;
    const command = createEnvironmentRpcCommand(runtime, {
      label: "test.registry.prepare",
      tag: WS_METHODS.serverPrepareAcpRegistryAgent,
      execute: ({ agentId }) =>
        Effect.sync(() => {
          installations += 1;
          return {
            agentId,
            version: "2.0.0",
            distribution: "binary" as const,
            prepared: true as const,
          };
        }),
    });
    const managed = {
      ...grant(false),
      scopes: [AuthProvidersManageScope],
      permissions: [AuthProvidersManageScope],
    };
    seedSession(registry, sessions(env), AsyncResult.success(managed));
    seedSession(registry, sessions(other), AsyncResult.success(grant(true)));
    try {
      expect(registry.get(command.permissionAtom(env))).toBe(true);
      expect(registry.get(command.permissionAtom(other))).toBe(false);
      expect(
        (
          await runAtomCommand(registry, command, {
            environmentId: other,
            input: { agentId: "agent" },
          })
        )._tag,
      ).toBe("Failure");
      expect(installations).toBe(0);
      seedSession(registry, sessions(env), AsyncResult.success(grant(false)));
      expect(
        (
          await runAtomCommand(registry, command, {
            environmentId: env,
            input: { agentId: "agent" },
          })
        )._tag,
      ).toBe("Failure");
      expect(installations).toBe(0);
      seedSession(registry, sessions(env), AsyncResult.success(managed));
      expect(
        (
          await runAtomCommand(registry, command, {
            environmentId: env,
            input: { agentId: "agent" },
          })
        )._tag,
      ).toBe("Success");
      expect(installations).toBe(1);
    } finally {
      unmountTarget();
      unmountOther();
      registry.dispose();
    }
  });

  it.effect(
    "workspace recovery uses the destination operate grant for availability and execution",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const registry = yield* setup;
          const recovery = createCommandPermissions(runtime, WS_METHODS.threadWorkspaceRecover);
          seedSession(registry, sessions(env), AsyncResult.success(grant(true)));
          seedSession(registry, sessions(other), AsyncResult.success(grant(false)));
          expect(registry.get(recovery.permissionAtom(env))).toBe(true);
          yield* recovery.authorize(registry, env);
          expect(registry.get(recovery.permissionAtom(other))).toBe(false);
          expect((yield* recovery.authorize(registry, other).pipe(Effect.flip))._tag).toBe(
            "EnvironmentAuthorizationError",
          );
        }),
      ),
  );

  it.effect("requires the destination read grant to refresh providers", () =>
    Effect.gen(function* () {
      const registry = yield* setup;
      const refresh = createCommandPermissions(runtime, WS_METHODS.serverRefreshProviders);
      seedSession(registry, sessions(env), AsyncResult.success(grant(true)));
      expect(registry.get(refresh.permissionAtom(env))).toBe(false);
      expect((yield* refresh.authorize(registry, env).pipe(Effect.flip))._tag).toBe(
        "EnvironmentAuthorizationError",
      );
      seedSession(
        registry,
        sessions(env),
        AsyncResult.success({
          ...grant(false),
          scopes: [AuthOrchestrationReadScope],
          permissions: [AuthOrchestrationReadScope],
        }),
      );
      expect(registry.get(refresh.permissionAtom(env))).toBe(true);
      yield* refresh.authorize(registry, env);
      seedSession(registry, sessions(other), AsyncResult.success(grant(false)));
      expect(registry.get(refresh.permissionAtom(other))).toBe(false);
      expect((yield* refresh.authorize(registry, other).pipe(Effect.flip))._tag).toBe(
        "EnvironmentAuthorizationError",
      );
      seedSession(registry, sessions(env), AsyncResult.success(grant(false)));
      expect(registry.get(refresh.permissionAtom(env))).toBe(false);
      expect((yield* refresh.authorize(registry, env).pipe(Effect.flip))._tag).toBe(
        "EnvironmentAuthorizationError",
      );
    }),
  );

  it.effect.each([
    { method: WS_METHODS.serverReclaimDatabaseSpace, scope: AuthEnvironmentMaintainScope },
    { method: WS_METHODS.providerMcpSignInStart, scope: AuthProvidersManageScope },
  ])("requires the destination $scope grant for $method", ({ method, scope }) =>
    Effect.gen(function* () {
      const registry = yield* setup;
      const command = createCommandPermissions(runtime, method);
      seedSession(registry, sessions(env), AsyncResult.success(grant(true)));
      expect(registry.get(command.permissionAtom(env))).toBe(false);
      expect((yield* command.authorize(registry, env).pipe(Effect.flip))._tag).toBe(
        "EnvironmentAuthorizationError",
      );
      seedSession(
        registry,
        sessions(env),
        AsyncResult.success({ ...grant(true), scopes: [scope], permissions: [scope] }),
      );
      expect(registry.get(command.permissionAtom(env))).toBe(true);
      yield* command.authorize(registry, env);
      seedSession(registry, sessions(other), AsyncResult.success(grant(false)));
      expect(registry.get(command.permissionAtom(other))).toBe(false);
    }),
  );

  it.effect.each([
    {
      method: WS_METHODS.serverCheckSecretSource,
      scopes: [AuthSettingsWriteScope, AuthProvidersManageScope],
    },
  ])("requires every destination grant in $scopes for $method", ({ method, scopes }) =>
    Effect.gen(function* () {
      const registry = yield* setup;
      const check = createCommandPermissions(runtime, method);
      seedSession(registry, sessions(env), AsyncResult.success(grant(true)));
      expect(registry.get(check.permissionAtom(env))).toBe(false);
      const hold = (held: typeof scopes) =>
        seedSession(
          registry,
          sessions(env),
          AsyncResult.success({ ...grant(false), scopes: held, permissions: held }),
        );
      for (const missing of scopes) {
        hold(scopes.filter((scope) => scope !== missing));
        expect(registry.get(check.permissionAtom(env))).toBe(false);
      }
      hold(scopes);
      expect(registry.get(check.permissionAtom(env))).toBe(true);
      yield* check.authorize(registry, env);
    }),
  );

  it.effect.each([WS_METHODS.scheduledTasksDelete])(
    "uses the target grant for both availability and execution of %s",
    (method) =>
      Effect.gen(function* () {
        const registry = yield* setup;
        const permissions = createCommandPermissions(runtime, method);
        seedSession(registry, sessions(env), AsyncResult.success(grant(true)));
        expect(registry.get(permissions.permissionAtom(env))).toBe(true);
        expect(permissions.permissionAtom(env)).toBe(permissions.permissionAtom(env));
        yield* permissions.authorize(registry, env);
        seedSession(registry, sessions(other), AsyncResult.success(grant(false)));
        expect(registry.get(permissions.permissionAtom(other))).toBe(false);
        const denied = yield* permissions.authorize(registry, other).pipe(Effect.flip);
        expect(denied._tag).toBe("EnvironmentAuthorizationError");
      }),
  );
  it.effect("saving workflow definitions takes more than operating threads", () =>
    Effect.gen(function* () {
      const registry = yield* setup;
      const saving = createCommandPermissions(runtime, WS_METHODS.workflowsSaveDefinition);
      // The server runs that file, so the grant that answers a question does not cover it.
      seedSession(registry, sessions(env), AsyncResult.success(grant(true)));
      expect(registry.get(saving.permissionAtom(env))).toBe(false);
      seedSession(
        registry,
        sessions(env),
        AsyncResult.success({
          ...grant(true),
          scopes: [AuthTerminalOperateScope],
          permissions: [AuthTerminalOperateScope],
        }),
      );
      expect(registry.get(saving.permissionAtom(env))).toBe(true);
    }),
  );
  it.effect("waits for an initial grant", () =>
    Effect.gen(function* () {
      const registry = yield* setup;
      const fiber = yield* permissions.authorize(registry, env).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      seedSession(registry, sessions(env), AsyncResult.success(grant(true)));
      yield* Fiber.join(fiber);
    }),
  );
  it.effect(
    "denies failed and unauthenticated sessions, but accepts a cached refreshing grant",
    () =>
      Effect.gen(function* () {
        const registry = yield* setup;
        seedSession(
          registry,
          sessions(env),
          AsyncResult.failure(Cause.fail(new SessionHttpClientUnavailable())),
        );
        expect((yield* permissions.authorize(registry, env).pipe(Effect.flip))._tag).toBe(
          "EnvironmentAuthorizationError",
        );
        seedSession(
          registry,
          sessions(env),
          AsyncResult.success({ ...grant(true), authenticated: false }),
        );
        expect((yield* permissions.authorize(registry, env).pipe(Effect.flip))._tag).toBe(
          "EnvironmentAuthorizationError",
        );
        seedSession(registry, sessions(env), AsyncResult.waiting(AsyncResult.success(grant(true))));
        yield* permissions.authorize(registry, env);
      }),
  );
  it("rechecks permission after waiting in a serial command lane", async () => {
    const registry = AtomRegistry.make();
    const unmount = registry.mount(sessions(env));
    seedSession(registry, sessions(env), AsyncResult.success(grant(true)));
    let release!: () => void;
    let started!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const command = createEnvironmentRpcCommand(runtime, {
      label: "test.delete",
      tag: WS_METHODS.scheduledTasksDelete,
      concurrency: { mode: "serial", key: () => "target" },
      execute: () =>
        Effect.promise(async () => {
          calls++;
          started();
          await gate;
          return { id: ScheduledTaskId.make("task") };
        }),
    });
    const target = { environmentId: env, input: { id: ScheduledTaskId.make("task") } };
    try {
      const quiet = { reportFailure: false, reportDefect: false };
      const first = runAtomCommand(registry, command, target, quiet);
      await entered;
      const second = runAtomCommand(registry, command, target, quiet);
      seedSession(registry, sessions(env), AsyncResult.success(grant(false)));
      release();
      expect((await first)._tag).toBe("Success");
      expect((await second)._tag).toBe("Failure");
      expect(calls).toBe(1);
    } finally {
      unmount();
      registry.dispose();
    }
  });
  it.effect("separates Convene connection management from project configuration grants", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const registry = yield* setup;
        const manage = createCommandPermissions(runtime, WS_METHODS.conveneManage);
        const configure = createCommandPermissions(runtime, WS_METHODS.conveneMutateProject);
        seedSession(
          registry,
          sessions(env),
          AsyncResult.success({
            ...grant(false),
            scopes: [AuthSettingsWriteScope],
            permissions: [AuthSettingsWriteScope],
          }),
        );
        expect(registry.get(configure.permissionAtom(env))).toBe(true);
        yield* configure.authorize(registry, env);
        expect(registry.get(manage.permissionAtom(env))).toBe(false);
        expect((yield* manage.authorize(registry, env).pipe(Effect.flip)).requiredPermission).toBe(
          AuthEnvironmentMaintainScope,
        );
        seedSession(
          registry,
          sessions(env),
          AsyncResult.success({
            ...grant(false),
            scopes: [AuthEnvironmentMaintainScope],
            permissions: [AuthEnvironmentMaintainScope],
          }),
        );
        yield* manage.authorize(registry, env);
        expect(registry.get(configure.permissionAtom(env))).toBe(false);
        expect(
          (yield* configure.authorize(registry, env).pipe(Effect.flip)).requiredPermission,
        ).toBe(AuthSettingsWriteScope);
      }),
    ),
  );

  it.effect(
    "revokes manual resource reads with destination environment access independently of agent operation",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const registry = yield* setup;
          const read = createCommandPermissions(runtime, WS_METHODS.conveneReadResource);
          const search = createCommandPermissions(runtime, WS_METHODS.conveneSearchResources);
          const installations = createCommandPermissions(
            runtime,
            WS_METHODS.serverDiscoverProviderInstallations,
          );
          const operate = createCommandPermissions(runtime, WS_METHODS.scheduledTasksRunNow);
          seedSession(
            registry,
            sessions(env),
            AsyncResult.success({
              ...grant(false),
              scopes: [AuthOrchestrationReadScope],
              permissions: [AuthOrchestrationReadScope],
            }),
          );
          yield* read.authorize(registry, env);
          yield* search.authorize(registry, env);
          yield* installations.authorize(registry, env);
          expect(registry.get(installations.permissionAtom(env))).toBe(true);
          expect(registry.get(installations.permissionAtom(other))).toBe(false);
          expect(registry.get(read.permissionAtom(env))).toBe(true);
          expect(registry.get(operate.permissionAtom(env))).toBe(false);
          seedSession(
            registry,
            sessions(env),
            AsyncResult.success({ ...grant(false), scopes: [], permissions: [] }),
          );
          expect(registry.get(read.permissionAtom(env))).toBe(false);
          expect(registry.get(search.permissionAtom(env))).toBe(false);
          expect(registry.get(installations.permissionAtom(env))).toBe(false);
          expect(
            (yield* installations.authorize(registry, env).pipe(Effect.flip)).requiredPermission,
          ).toBe(AuthOrchestrationReadScope);
          expect(
            (yield* search.authorize(registry, env).pipe(Effect.flip)).requiredPermission,
          ).toBe(AuthOrchestrationReadScope);
          expect((yield* read.authorize(registry, env).pipe(Effect.flip)).requiredPermission).toBe(
            AuthOrchestrationReadScope,
          );
        }),
      ),
  );

  it.effect("requires providers management on the destination to cancel discovery", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const registry = yield* setup;
        const cancellation = createCommandPermissions(
          runtime,
          WS_METHODS.serverCancelProviderRefresh,
        );
        seedSession(registry, sessions(env), AsyncResult.success(grant(true)));
        expect(registry.get(cancellation.permissionAtom(env))).toBe(false);
        const permitted = {
          ...grant(false),
          scopes: [AuthProvidersManageScope],
          permissions: [AuthProvidersManageScope],
        };
        seedSession(registry, sessions(env), AsyncResult.success(permitted));
        expect(registry.get(cancellation.permissionAtom(env))).toBe(true);
        expect(registry.get(cancellation.permissionAtom(other))).toBe(false);
      }),
    ),
  );
});

it.effect(
  "requires source control alone for git, and both grants when attaching a worktree to a thread",
  () =>
    Effect.gen(function* () {
      const registry = yield* setup;
      seedSession(registry, sessions(env), AsyncResult.success(grant(true)));
      const git = createCommandPermissions(runtime, WS_METHODS.vcsInit);
      expect((yield* git.authorize(registry, env).pipe(Effect.flip)).requiredPermission).toBe(
        AuthSourceControlWriteScope,
      );
      seedSession(
        registry,
        sessions(env),
        AsyncResult.success({
          ...grant(false),
          scopes: [AuthSourceControlWriteScope],
          permissions: [AuthSourceControlWriteScope],
        }),
      );
      yield* git.authorize(registry, env);
      const prepare = createCommandPermissions(runtime, WS_METHODS.gitPreparePullRequestThread);
      const input = {
        cwd: "/repo",
        reference: "123",
        mode: "worktree",
        threadId: ThreadId.make("thread"),
      };
      expect(registry.get(prepare.permissionAtom(env, input))).toBe(false);
      expect((yield* prepare.authorize(registry, env, input).pipe(Effect.flip)).requiredScope).toBe(
        AuthOrchestrationOperateScope,
      );
      yield* prepare.authorize(registry, env, { ...input, threadId: undefined });
      seedSession(
        registry,
        sessions(env),
        AsyncResult.success({
          ...grant(true),
          scopes: [AuthSourceControlWriteScope, AuthOrchestrationOperateScope],
          permissions: [AuthSourceControlWriteScope, AuthOrchestrationOperateScope],
        }),
      );
      expect(registry.get(prepare.permissionAtom(env, input))).toBe(true);
      yield* prepare.authorize(registry, env, input);
    }),
);

it.effect.each(["commit", "push", "commit_push", "create_pr", "commit_push_pr"] as const)(
  "%s needs thread read permission only when generating a PR from a thread",
  (action) =>
    Effect.gen(function* () {
      const registry = yield* setup;
      const command = createCommandPermissions(runtime, WS_METHODS.gitRunStackedAction);
      const input = { actionId: "action", cwd: "/repo", action };
      const withThread = { ...input, threadId: ThreadId.make("thread") };
      const session = {
        ...grant(false),
        scopes: [AuthSourceControlWriteScope],
        permissions: [AuthSourceControlWriteScope],
      };
      seedSession(registry, sessions(env), AsyncResult.success(session));
      expect(registry.get(command.permissionAtom(env, input))).toBe(true);
      yield* command.authorize(registry, env, input);
      const readsThread = action === "create_pr" || action === "commit_push_pr";
      expect(registry.get(command.permissionAtom(env, withThread))).toBe(!readsThread);
      if (readsThread) {
        expect(yield* command.authorize(registry, env, withThread).pipe(Effect.flip)).toMatchObject(
          { requiredPermission: AuthOrchestrationReadScope },
        );
      } else {
        yield* command.authorize(registry, env, withThread);
      }
      seedSession(
        registry,
        sessions(env),
        AsyncResult.success({
          ...session,
          scopes: [AuthSourceControlWriteScope, AuthOrchestrationReadScope],
          permissions: [AuthSourceControlWriteScope, AuthOrchestrationReadScope],
        }),
      );
      expect(registry.get(command.permissionAtom(env, withThread))).toBe(true);
      yield* command.authorize(registry, env, withThread);
    }),
);

it.effect(
  "refreshes linked environments after permitted writes and blocks a read-only session",
  () =>
    Effect.gen(function* () {
      const registry = yield* setup;
      const peer: PeerLinkSummary = {
        environmentId: EnvironmentId.make("peer"),
        label: "Box",
        urls: ["https://box.example.test"],
        access: "auto",
        linkedAt: DateTime.makeUnsafe("2026-10-01T12:00:00Z"),
        expiresAt: DateTime.makeUnsafe("2026-10-31T12:00:00Z"),
        lastReachedAt: null,
        lastError: null,
        status: "reachable",
      };
      let links: ReadonlyArray<PeerLinkSummary> = [];
      const client = {
        [WS_METHODS.peerLinksList]: () => Effect.sync(() => ({ links })),
        [WS_METHODS.peerLinksLink]: vi.fn(() =>
          Effect.sync(() => {
            links = [peer];
            return peer;
          }),
        ),
        [WS_METHODS.peerLinksUnlink]: vi.fn(() =>
          Effect.sync(() => {
            links = [];
            return { removed: true };
          }),
        ),
      };
      const supervisor = {
        target: new BearerConnectionTarget({
          environmentId: env,
          label: "Test",
          connectionId: "test",
        }),
        session: yield* SubscriptionRef.make(Option.some({ client } as unknown as RpcSession)),
        state: yield* SubscriptionRef.make({
          ...AVAILABLE_CONNECTION_STATE,
          phase: "connected" as const,
        }),
      } as EnvironmentSupervisor["Service"];
      const peerRuntime = Atom.runtime(
        Layer.succeed(EnvironmentRegistry, {
          run: (id, effect) => {
            expect(id).toBe(env);
            return Effect.provideService(effect, EnvironmentSupervisor, supervisor);
          },
          followStream: (id, stream) => {
            expect(id).toBe(env);
            return Stream.provideService(stream, EnvironmentSupervisor, supervisor);
          },
        } as EnvironmentRegistry["Service"]),
      );
      const sessions = createEnvironmentSessionAtoms(peerRuntime).sessionStateAtom;
      const peerLinks = createPeerLinkEnvironmentAtoms(peerRuntime);
      const list = peerLinks.list({ environmentId: env, input: {} });
      registry.mount(list);
      const readLinks = AtomRegistry.getResult(registry, list, { suspendOnWaiting: true });
      const setAccess = (writable: boolean) =>
        seedSession(
          registry,
          sessions(env),
          AsyncResult.success({
            ...grant(false),
            scopes: [AuthAccessReadScope, ...(writable ? [AuthAccessWriteScope] : [])],
            permissions: [AuthAccessReadScope, ...(writable ? [AuthAccessWriteScope] : [])],
          }),
        );
      registry.mount(sessions(other));
      seedSession(
        registry,
        sessions(other),
        AsyncResult.success({
          ...grant(false),
          scopes: [AuthAccessWriteScope],
          permissions: [AuthAccessWriteScope],
        }),
      );
      setAccess(false);
      expect(yield* readLinks).toEqual({ links: [] });
      const linkInput = { url: peer.urls[0]!, pairingCode: "test-code", access: peer.access };
      const link = Effect.exit(
        peerLinks.link.run(registry, { environmentId: env, input: linkInput }),
      );
      const unlink = Effect.exit(
        peerLinks.unlink.run(registry, {
          environmentId: env,
          input: { environmentId: peer.environmentId },
        }),
      );
      expect(registry.get(peerLinks.link.permissionAtom(env))).toBe(false);
      const deniedLink = yield* link;
      expect(deniedLink._tag).toBe("Failure");
      if (deniedLink._tag === "Failure") {
        expect(Cause.squash(deniedLink.cause)).toMatchObject({
          _tag: "EnvironmentAuthorizationError",
          requiredPermission: AuthAccessWriteScope,
        });
      }
      expect(client[WS_METHODS.peerLinksLink]).not.toHaveBeenCalled();
      setAccess(true);
      expect(registry.get(peerLinks.link.permissionAtom(env))).toBe(true);
      expect((yield* link)._tag).toBe("Success");
      expect(client[WS_METHODS.peerLinksLink]).toHaveBeenCalledExactlyOnceWith(linkInput);
      expect(yield* readLinks).toEqual({ links: [peer] });

      setAccess(false);
      expect(registry.get(peerLinks.unlink.permissionAtom(env))).toBe(false);
      const deniedUnlink = yield* unlink;
      expect(deniedUnlink._tag).toBe("Failure");
      if (deniedUnlink._tag === "Failure") {
        expect(Cause.squash(deniedUnlink.cause)).toMatchObject({
          _tag: "EnvironmentAuthorizationError",
          requiredPermission: AuthAccessWriteScope,
        });
      }
      expect(client[WS_METHODS.peerLinksUnlink]).not.toHaveBeenCalled();
      expect(yield* readLinks).toEqual({ links: [peer] });
      setAccess(true);
      expect(registry.get(peerLinks.unlink.permissionAtom(env))).toBe(true);
      expect((yield* unlink)._tag).toBe("Success");
      expect(client[WS_METHODS.peerLinksUnlink]).toHaveBeenCalledExactlyOnceWith({
        environmentId: peer.environmentId,
      });
      expect(yield* readLinks).toEqual({ links: [] });
    }),
);

it.effect("requires access management to answer a link request", () =>
  Effect.gen(function* () {
    const registry = yield* setup;
    seedSession(registry, sessions(env), AsyncResult.success(grant(true)));
    const answer = createCommandPermissions(runtime, WS_METHODS.peerLinksAnswerRequest);
    expect(registry.get(answer.permissionAtom(env))).toBe(false);
    expect((yield* answer.authorize(registry, env).pipe(Effect.flip)).requiredPermission).toBe(
      AuthAccessWriteScope,
    );
    seedSession(
      registry,
      sessions(env),
      AsyncResult.success({
        ...grant(false),
        scopes: [AuthAccessWriteScope],
        permissions: [AuthAccessWriteScope],
      }),
    );
    expect(registry.get(answer.permissionAtom(env))).toBe(true);
    yield* answer.authorize(registry, env);
  }),
);

it.effect("honors exact empty permissions and preserves legacy parent grants", () =>
  Effect.gen(function* () {
    const registry = yield* setup;
    const git = createCommandPermissions(runtime, WS_METHODS.vcsInit);
    seedSession(registry, sessions(env), AsyncResult.success({ ...grant(true), permissions: [] }));
    expect(registry.get(git.permissionAtom(env))).toBe(false);
    const denied = yield* git.authorize(registry, env).pipe(Effect.flip);
    expect(denied).toMatchObject({
      requiredPermission: AuthSourceControlWriteScope,
      requiredScope: AuthOrchestrationOperateScope,
    });
    const { permissions: _exact, ...legacy } = grant(true);
    seedSession(registry, sessions(env), AsyncResult.success(legacy));
    expect(registry.get(git.permissionAtom(env))).toBe(true);
    yield* git.authorize(registry, env);
  }),
);

it.effect("rejects protected unary and streamed RPCs outside a guarded command", () =>
  Effect.gen(function* () {
    let writes = 0;
    const session = {
      client: {
        [WS_METHODS.scheduledTasksDelete]: () =>
          Effect.sync(() => {
            writes++;
            return { id: ScheduledTaskId.make("task") };
          }),
        [WS_METHODS.gitRunStackedAction]: () =>
          Stream.fromEffect(
            Effect.sync(() => {
              writes++;
            }),
          ),
      },
    } as unknown as RpcSession;
    const supervisor = {
      target: { environmentId: env, label: "target" },
      session: yield* SubscriptionRef.make(Option.some(session)),
    } as unknown as EnvironmentSupervisor["Service"];
    const unary = yield* requestGuarded(WS_METHODS.scheduledTasksDelete, {
      id: ScheduledTaskId.make("task"),
    }).pipe(Effect.provideService(EnvironmentSupervisor, supervisor), Effect.flip);
    expect(unary._tag).toBe("EnvironmentAuthorizationError");
    const streamed = yield* runStreamGuarded(WS_METHODS.gitRunStackedAction, {
      actionId: "test-action",
      cwd: "/repo",
      action: "commit",
    }).pipe(Stream.runDrain, Effect.provideService(EnvironmentSupervisor, supervisor), Effect.flip);
    expect(streamed._tag).toBe("EnvironmentAuthorizationError");
    expect(writes).toBe(0);
  }),
);

it("rechecks destination operate permission for native prediction request and cancellation", async () => {
  const registry = AtomRegistry.make();
  const unmount = registry.mount(sessions(env));
  const unmountOther = registry.mount(sessions(other));
  let requests = 0;
  let cancellations = 0;
  const request = createEnvironmentRpcCommand(runtime, {
    label: "test.prediction.request",
    tag: WS_METHODS.composerRequestPrediction,
    execute: ({ requestId, sourceRunId }) =>
      Effect.sync(() => {
        requests += 1;
        return { requestId, sourceRunId, status: "empty" as const, text: null };
      }),
  });
  const cancel = createEnvironmentRpcCommand(runtime, {
    label: "test.prediction.cancel",
    tag: WS_METHODS.composerCancelPrediction,
    execute: () =>
      Effect.sync(() => {
        cancellations += 1;
      }),
  });
  const input = {
    threadId: ThreadId.make("prediction"),
    sourceRunId: RunId.make("source"),
    requestId: "request",
    trigger: "live" as const,
  };
  try {
    seedSession(registry, sessions(env), AsyncResult.success(grant(true)));
    seedSession(registry, sessions(other), AsyncResult.success(grant(false)));
    expect(registry.get(request.permissionAtom(env))).toBe(true);
    expect(registry.get(cancel.permissionAtom(env))).toBe(true);
    expect(registry.get(request.permissionAtom(other))).toBe(false);
    expect(registry.get(cancel.permissionAtom(other))).toBe(false);
    seedSession(registry, sessions(env), AsyncResult.success(grant(false)));
    seedSession(registry, sessions(other), AsyncResult.success(grant(true)));
    expect((await runAtomCommand(registry, request, { environmentId: env, input }))._tag).toBe(
      "Failure",
    );
    expect(
      (
        await runAtomCommand(registry, cancel, {
          environmentId: env,
          input: { threadId: input.threadId, requestId: input.requestId },
        })
      )._tag,
    ).toBe("Failure");
    expect(requests).toBe(0);
    expect(cancellations).toBe(0);
    seedSession(registry, sessions(env), AsyncResult.success(grant(true)));
    expect((await runAtomCommand(registry, request, { environmentId: env, input }))._tag).toBe(
      "Success",
    );
    expect(
      (
        await runAtomCommand(registry, cancel, {
          environmentId: env,
          input: { threadId: input.threadId, requestId: input.requestId },
        })
      )._tag,
    ).toBe("Success");
    expect(requests).toBe(1);
    expect(cancellations).toBe(1);
  } finally {
    unmount();
    unmountOther();
    registry.dispose();
  }
});
