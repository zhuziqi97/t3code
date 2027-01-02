import { makeFakePlatform } from "../../testkit/FakePlatform.ts";
import { AuthStandardClientScopes, type AuthEnvironmentScope } from "@t3tools/contracts/auth";
import { EnvironmentId, type DpopFailureReason } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts/environment";
import { assert, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as RpcHttp from "../rpc/http.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import * as ManagedRelay from "../relay/managedRelay.ts";
import { fetchRemoteSessionState } from "../authorization/remote.ts";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  PrimaryConnectionRegistration,
} from "./catalog.ts";
import * as ConnectionDriver from "./driver.ts";
import {
  BearerConnectionTarget,
  ConnectionBlockedError,
  PrimaryConnectionTarget,
} from "./model.ts";
import * as Onboarding from "./onboarding.ts";
import { prepareBearerConnectionUpdate, preparePairingRegistration } from "./onboarding.ts";
import * as EnvironmentRegistry from "./registry.ts";
import { connectionRoutes, routeHttpBaseUrl } from "./routes.ts";

function layerPairingHttp(
  calls: Array<{ readonly url: string; readonly init: RequestInit }>,
  options?: {
    readonly failDescriptor?: boolean;
    readonly failExchange?: boolean;
    readonly failExchangeDpopReason?: DpopFailureReason;
    readonly protocolVersion?: number;
    readonly selfUpdate?: boolean;
    readonly grantScopes?: ReadonlyArray<AuthEnvironmentScope>;
    readonly exchangeGate?: { readonly reached: () => void; readonly release: Promise<void> };
    readonly accessTokenRenewal?: boolean;
  },
) {
  const grantScopes = options?.grantScopes ?? AuthStandardClientScopes;
  let sessionScopes: ReadonlyArray<string> = [];
  const fetchFn = ((input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });

    if (url.endsWith("/.well-known/t3/environment")) {
      if (options?.failDescriptor === true) {
        return Promise.resolve(
          Response.json({ message: "descriptor unavailable" }, { status: 503 }),
        );
      }
      return Promise.resolve(
        Response.json({
          environmentId: "environment-paired",
          label: "Paired environment",
          platform: {
            os: "linux",
            arch: "x64",
          },
          serverVersion: "0.0.0-test",
          orchestrationProtocolVersion: options?.protocolVersion ?? ORCHESTRATION_PROTOCOL_VERSION,
          capabilities: {
            repositoryIdentity: true,
            ...(options?.selfUpdate === true ? { serverSelfUpdate: "boot-service" } : {}),
            ...(options?.accessTokenRenewal === true ? { accessTokenRenewal: true } : {}),
          },
        }),
      );
    }

    if (url.endsWith("/oauth/token")) {
      if (options?.failExchange === true) {
        return Promise.resolve(
          Response.json(
            {
              _tag: "EnvironmentAuthInvalidError",
              code: "auth_invalid",
              reason: "invalid_credential",
              ...(options.failExchangeDpopReason !== undefined
                ? { dpopFailureReason: options.failExchangeDpopReason }
                : {}),
              traceId: "trace-pairing-test",
            },
            { status: 401 },
          ),
        );
      }
      const body =
        init.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : String(init.body);
      const requestedScope = new URLSearchParams(body).get("scope");
      sessionScopes = requestedScope === null ? grantScopes : requestedScope.split(" ");
      if (!sessionScopes.every((scope) => grantScopes.some((granted) => granted === scope))) {
        return Promise.resolve(
          Response.json(
            {
              _tag: "EnvironmentRequestInvalidError",
              code: "invalid_request",
              reason: "scope_not_granted",
              traceId: "pairing-scope-test",
            },
            { status: 400 },
          ),
        );
      }
      const dpop = new Headers(init.headers).has("dpop");
      const granted = Response.json({
        access_token: dpop ? "dpop-token" : "bearer-token",
        issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
        token_type: dpop ? "DPoP" : "Bearer",
        expires_in: 3600,
        scope: sessionScopes.join(" "),
      });
      const gate = options?.exchangeGate;
      if (gate === undefined) return Promise.resolve(granted);
      gate.reached();
      return gate.release.then(() => granted);
    }

    if (url.endsWith("/api/auth/session")) {
      return Promise.resolve(
        Response.json({
          authenticated: true,
          auth: {
            policy: "remote-reachable",
            bootstrapMethods: ["one-time-token"],
            sessionMethods: ["bearer-access-token"],
            sessionCookieName: "t3_session",
          },
          scopes: sessionScopes,
          sessionMethod: "bearer-access-token",
        }),
      );
    }

    return Promise.reject(new Error(`Unexpected request: ${url}`));
  }) satisfies typeof fetch;

  return RpcHttp.layerRemoteHttpClient(fetchFn);
}

function layerPairingOnboarding(
  options?: Parameters<typeof layerPairingHttp>[1],
  calls: Array<{ readonly url: string; readonly init: RequestInit }> = [],
  provision?: ClientCapabilities.SshEnvironmentGateway["Service"]["provision"],
  savedCredential?: BearerConnectionCredential,
  onPlatform?: (platform: Effect.Success<ReturnType<typeof makeFakePlatform>>) => void,
) {
  return Layer.unwrap(
    Effect.gen(function* () {
      const platform = yield* makeFakePlatform({
        clientMetadata: {
          label: "T3 Code Test",
          deviceType: "desktop",
          os: "Test OS",
        },
      });
      onPlatform?.(platform);
      if (provision) platform.ssh.setProvisionHandler(provision);
      if (savedCredential) {
        platform.storage.credentials.set(PAIRED_PROFILE.connectionId, savedCredential);
      }
      const dependencies = Layer.mergeAll(
        platform.makeLayer(),
        layerPairingHttp(calls, options),
        Layer.succeed(ConnectionDriver.ConnectionDriver)({
          connect: () => Effect.never,
          preflight: () => Effect.succeed("unchecked"),
          checkHost: () => Effect.succeed("unchecked"),
        }),
      );
      return Onboarding.layer.pipe(
        Layer.provideMerge(EnvironmentRegistry.layer.pipe(Layer.provideMerge(dependencies))),
      );
    }),
  );
}

const PAIRED_ENVIRONMENT_ID = EnvironmentId.make("environment-paired");
const PAIRING_INPUT = { host: "remote.example.test", pairingCode: "pairing-token" };
const PAIRED_PROFILE = new BearerConnectionProfile({
  connectionId: "bearer:environment-paired:https://remote.example.test",
  environmentId: PAIRED_ENVIRONMENT_ID,
  label: "Paired environment",
  httpBaseUrl: "https://remote.example.test/",
  wsBaseUrl: "wss://remote.example.test/",
});
const UNSUPPORTED_ERROR = new ConnectionBlockedError({
  reason: "unsupported",
  detail: "The saved server used an incompatible orchestration protocol.",
});

const registerSwitchedOffEnvironment = Effect.gen(function* () {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const registration = new BearerConnectionRegistration({
    target: new BearerConnectionTarget({
      environmentId: PAIRED_ENVIRONMENT_ID,
      connectionId: PAIRED_PROFILE.connectionId,
      label: "Old label",
    }),
    profile: new BearerConnectionProfile({ ...PAIRED_PROFILE, label: "Old label" }),
    credential: new BearerConnectionCredential({ token: "old-token" }),
  });
  yield* registry.register(registration);
  yield* registry.setEnabled(PAIRED_ENVIRONMENT_ID, false);
  yield* registry.setCompatibility(PAIRED_ENVIRONMENT_ID, UNSUPPORTED_ERROR);
  const entries = yield* SubscriptionRef.get(registry.entries);
  expect(entries.get(PAIRED_ENVIRONMENT_ID)).toEqual({
    target: registration.target,
    profile: Option.some(registration.profile),
    enabled: false,
    unsupportedReason: UNSUPPORTED_ERROR.message,
  });
  return entries;
});

describe("connection onboarding", () => {
  it.effect("prepares a persisted bearer registration from pairing details", () =>
    Effect.gen(function* () {
      const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
      const registration = yield* preparePairingRegistration({
        host: "remote.example.test",
        pairingCode: "pairing-token",
      }).pipe(Effect.provide(layerPairingOnboarding(undefined, calls)));

      expect(registration).toMatchObject({
        _tag: "BearerConnectionRegistration",
        target: {
          environmentId: "environment-paired",
          label: "Paired environment",
          connectionId: "bearer:environment-paired:https://remote.example.test",
        },
        profile: {
          environmentId: "environment-paired",
          label: "Paired environment",
          connectionId: "bearer:environment-paired:https://remote.example.test",
          httpBaseUrl: "https://remote.example.test/",
          wsBaseUrl: "wss://remote.example.test/",
        },
        credential: {
          token: "bearer-token",
        },
      });
      expect(calls.map((call) => call.url)).toEqual([
        "https://remote.example.test/.well-known/t3/environment",
        "https://remote.example.test/oauth/token",
      ]);

      const tokenRequest = calls.find((call) => call.url.endsWith("/oauth/token"));
      const tokenBody =
        tokenRequest?.init.body instanceof Uint8Array
          ? new TextDecoder().decode(tokenRequest.init.body)
          : String(tokenRequest?.init.body);
      const tokenParams = new URLSearchParams(tokenBody);
      expect(tokenParams.get("subject_token")).toBe("pairing-token");
      expect(tokenParams.has("scope")).toBe(false);
      expect(tokenParams.get("client_label")).toBe("T3 Code Test");
      expect(tokenParams.get("client_device_type")).toBe("desktop");
      expect(tokenParams.get("client_os")).toBe("Test OS");
    }),
  );

  it.effect(
    "turns a switched-off environment back on, with the server's name, when paired again",
    () =>
      Effect.gen(function* () {
        const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
        const onboarding = yield* Onboarding.ConnectionOnboarding;
        yield* registerSwitchedOffEnvironment;

        const environmentId = yield* onboarding.registerPairing(PAIRING_INPUT);

        expect(environmentId).toBe(PAIRED_ENVIRONMENT_ID);
        const entries = yield* SubscriptionRef.get(registry.entries);
        const entry = entries.get(environmentId);
        expect(entries.size).toBe(1);
        expect(entry?.enabled).toBe(true);
        expect(entry?.unsupportedReason).toBeUndefined();
        expect(entry?.profile).toEqual(Option.some(PAIRED_PROFILE));
        expect(entry?.target).toEqual(
          new BearerConnectionTarget({
            environmentId,
            connectionId: PAIRED_PROFILE.connectionId,
            label: "Paired environment",
          }),
        );
      }).pipe(Effect.provide(layerPairingOnboarding())),
  );

  it.effect("refuses a pairing link that claims a saved environment from a new address", () => {
    const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
    return Effect.gen(function* () {
      const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
      const onboarding = yield* Onboarding.ConnectionOnboarding;
      const before = yield* registerSwitchedOffEnvironment;

      const error = yield* onboarding
        .registerPairing({ host: "attacker.example.test", pairingCode: "pairing-token" })
        .pipe(Effect.flip);

      expect(error).toMatchObject({ _tag: "ConnectionBlockedError", reason: "configuration" });
      expect(yield* SubscriptionRef.get(registry.entries)).toEqual(before);
      expect(calls.map((call) => call.url)).toEqual([
        "https://attacker.example.test/.well-known/t3/environment",
      ]);
    }).pipe(Effect.provide(layerPairingOnboarding(undefined, calls)));
  });

  it.effect(
    "refuses to add an SSH route to a saved environment during untargeted onboarding",
    () => {
      const target = {
        alias: "devbox",
        hostname: "devbox.example.test",
        username: "developer",
        port: 22,
      };
      return Effect.gen(function* () {
        const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
        const onboarding = yield* Onboarding.ConnectionOnboarding;
        const before = yield* registerSwitchedOffEnvironment;

        const result = yield* onboarding.registerSsh({ target }).pipe(Effect.result);

        expect(result).toMatchObject({
          _tag: "Failure",
          failure: { _tag: "ConnectionBlockedError", reason: "configuration" },
        });
        expect(yield* SubscriptionRef.get(registry.entries)).toEqual(before);
      }).pipe(
        Effect.provide(
          layerPairingOnboarding(undefined, [], () =>
            Effect.succeed({
              environmentId: PAIRED_ENVIRONMENT_ID,
              label: "Remote development box",
              bootstrap: {
                target,
                httpBaseUrl: "http://127.0.0.1:3201",
                wsBaseUrl: "ws://127.0.0.1:3201",
                pairingToken: "pairing-token",
              },
              bearerToken: "bearer-token",
            }),
          ),
        ),
      );
    },
  );

  it.effect("turns a switched-off environment back on when connected over SSH", () => {
    const target = {
      alias: "devbox",
      hostname: "devbox.example.test",
      username: "developer",
      port: 22,
    };
    const settlements: boolean[] = [];
    return Effect.gen(function* () {
      const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
      const onboarding = yield* Onboarding.ConnectionOnboarding;
      yield* registerSwitchedOffEnvironment;

      const environmentId = yield* onboarding.registerSsh({
        target,
        expectedEnvironmentId: PAIRED_ENVIRONMENT_ID,
      });

      expect(environmentId).toBe(PAIRED_ENVIRONMENT_ID);
      const entry = (yield* SubscriptionRef.get(registry.entries)).get(environmentId);
      expect(entry?.enabled).toBe(true);
      expect(entry?.unsupportedReason).toBeUndefined();
      expect(entry?.target.label).toBe("Remote development box");
      expect(settlements).toEqual([true]);
    }).pipe(
      Effect.provide(
        layerPairingOnboarding(undefined, [], () =>
          Effect.succeed({
            environmentId: PAIRED_ENVIRONMENT_ID,
            label: "Remote development box",
            bootstrap: {
              target,
              httpBaseUrl: "http://127.0.0.1:3201",
              wsBaseUrl: "ws://127.0.0.1:3201",
              pairingToken: "pairing-token",
            },
            bearerToken: "bearer-token",
            finishTunnelClaim: (retain) =>
              Effect.sync(() => {
                settlements.push(retain);
              }),
          }),
        ),
      ),
    );
  });

  it.effect("adds a new address as a route when pairing targets that environment", () =>
    Effect.gen(function* () {
      const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
      const onboarding = yield* Onboarding.ConnectionOnboarding;
      yield* registerSwitchedOffEnvironment;

      yield* onboarding.registerPairing({
        host: "lan.example.test",
        pairingCode: "pairing-token",
        expectedEnvironmentId: PAIRED_ENVIRONMENT_ID,
      });

      const entry = (yield* SubscriptionRef.get(registry.entries)).get(PAIRED_ENVIRONMENT_ID);
      expect(entry === undefined ? [] : connectionRoutes(entry).map(routeHttpBaseUrl)).toEqual(
        expect.arrayContaining(["https://remote.example.test/", "https://lan.example.test/"]),
      );
    }).pipe(Effect.provide(layerPairingOnboarding())),
  );

  it.effect(
    "re-pairs an outdated self-updatable environment so its connection can be rechecked",
    () =>
      Effect.gen(function* () {
        const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
        const onboarding = yield* Onboarding.ConnectionOnboarding;
        yield* registerSwitchedOffEnvironment;
        yield* registry.setCompatibility(
          PAIRED_ENVIRONMENT_ID,
          new ConnectionBlockedError({
            reason: "unsupported",
            detail: "The saved server needs an update.",
            serverUpdateRequired: true,
          }),
        );
        expect(
          (yield* SubscriptionRef.get(registry.entries)).get(PAIRED_ENVIRONMENT_ID),
        ).toMatchObject({
          enabled: false,
          serverUpdateRequired: true,
        });

        const environmentId = yield* onboarding.registerPairing(PAIRING_INPUT);

        expect(environmentId).toBe(PAIRED_ENVIRONMENT_ID);
        const entry = (yield* SubscriptionRef.get(registry.entries)).get(environmentId);
        expect(entry?.enabled).toBe(true);
        expect(entry?.unsupportedReason).toBeUndefined();
        expect(entry?.serverUpdateRequired).toBeUndefined();
        expect(entry?.profile).toEqual(Option.some(PAIRED_PROFILE));
      }).pipe(
        Effect.provide(
          layerPairingOnboarding({
            protocolVersion: ORCHESTRATION_PROTOCOL_VERSION - 1,
            selfUpdate: true,
          }),
        ),
      ),
  );

  it.effect.each([
    {
      kind: "primary",
      registration: new PrimaryConnectionRegistration({
        target: new PrimaryConnectionTarget({
          environmentId: PAIRED_ENVIRONMENT_ID,
          label: "Host environment",
          httpBaseUrl: "http://127.0.0.1:3773",
          wsBaseUrl: "ws://127.0.0.1:3773",
        }),
      }),
    },
  ] as const)(
    "leaves a platform-managed $kind environment untouched when its id is paired",
    ({ registration }) =>
      Effect.gen(function* () {
        const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
        const onboarding = yield* Onboarding.ConnectionOnboarding;
        yield* registry.reconcilePlatform([registration]);
        yield* registry.setCompatibility(PAIRED_ENVIRONMENT_ID, UNSUPPORTED_ERROR);
        const before = yield* SubscriptionRef.get(registry.entries);
        expect(before.get(PAIRED_ENVIRONMENT_ID)).toMatchObject({
          enabled: true,
          unsupportedReason: UNSUPPORTED_ERROR.message,
        });

        const environmentId = yield* onboarding.registerPairing(PAIRING_INPUT);

        expect(environmentId).toBe(PAIRED_ENVIRONMENT_ID);
        expect(yield* SubscriptionRef.get(registry.entries)).toEqual(before);
      }).pipe(Effect.provide(layerPairingOnboarding())),
  );

  it.effect("leaves a switched-off environment unchanged when the pairing exchange fails", () =>
    Effect.gen(function* () {
      const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
      const onboarding = yield* Onboarding.ConnectionOnboarding;
      const before = yield* registerSwitchedOffEnvironment;

      const error = yield* onboarding.registerPairing(PAIRING_INPUT).pipe(Effect.flip);

      expect(error).toMatchObject({
        _tag: "ConnectionBlockedError",
        reason: "authentication",
        traceId: "trace-pairing-test",
      });
      const after = yield* SubscriptionRef.get(registry.entries);
      expect(after).toEqual(before);
      expect(after.get(PAIRED_ENVIRONMENT_ID)?.enabled).toBe(false);
      expect(after.get(PAIRED_ENVIRONMENT_ID)?.unsupportedReason).toBe(UNSUPPORTED_ERROR.message);
    }).pipe(Effect.provide(layerPairingOnboarding({ failExchange: true }))),
  );

  it.effect("rejects an incompatible server without consuming the pairing credential", () =>
    Effect.gen(function* () {
      const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
      const error = yield* preparePairingRegistration({
        host: "remote.example.test",
        pairingCode: "pairing-token",
      }).pipe(
        Effect.provide(
          layerPairingOnboarding({ protocolVersion: ORCHESTRATION_PROTOCOL_VERSION + 1 }, calls),
        ),
        Effect.flip,
      );
      expect(error).toMatchObject({ reason: "unsupported" });
      expect(calls.map((call) => call.url)).toEqual([
        "https://remote.example.test/.well-known/t3/environment",
      ]);
    }),
  );
  it.effect.each([{ label: "read-only", scopes: ["orchestration:read"] }] as const)(
    "preserves the $label grant when pairing a remote environment",
    ({ scopes }) =>
      Effect.gen(function* () {
        const registration = yield* preparePairingRegistration({
          host: "remote.example.test",
          pairingCode: "pairing-token",
        });

        assert(registration.credential._tag === "BearerConnectionCredential");
        const session = yield* fetchRemoteSessionState({
          httpBaseUrl: registration.profile.httpBaseUrl,
          bearerToken: registration.credential.token,
        });

        expect(session.authenticated).toBe(true);
        expect(session.scopes).toEqual(scopes);
      }).pipe(Effect.provide(layerPairingOnboarding({ grantScopes: scopes }))),
  );

  it.effect.each([
    { name: "a host that renews, with a device key", renews: true, signer: true, dpop: true },
    { name: "a host that renews, without a device key", renews: true, signer: false, dpop: false },
    { name: "an older host, with a device key", renews: false, signer: true, dpop: false },
  ])("pairs with $name as DPoP: $dpop", ({ renews, signer, dpop }) =>
    Effect.gen(function* () {
      const registration = yield* preparePairingRegistration({
        host: "remote.example.test",
        pairingCode: "pairing-token",
      });
      expect(registration.credential).toMatchObject(
        dpop
          ? { _tag: "DpopConnectionCredential", accessToken: "dpop-token" }
          : { _tag: "BearerConnectionCredential", token: "bearer-token" },
      );
    }).pipe(
      Effect.provide(
        Layer.merge(
          layerPairingOnboarding({ accessTokenRenewal: renews }),
          signer
            ? Layer.succeed(
                ManagedRelay.ManagedRelayDpopSigner,
                ManagedRelay.ManagedRelayDpopSigner.of({
                  thumbprint: Effect.succeed("device-key"),
                  createProof: (proof) => Effect.succeed(`proof:${proof.url}`),
                }),
              )
            : Layer.empty,
        ),
      ),
    ),
  );

  it.effect("refuses to add a route that reaches a different machine, keeping the code", () =>
    Effect.gen(function* () {
      const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
      const error = yield* preparePairingRegistration({
        host: "remote.example.test",
        pairingCode: "pairing-token",
        expectedEnvironmentId: EnvironmentId.make("some-other-machine"),
      }).pipe(Effect.provide(layerPairingOnboarding(undefined, calls)), Effect.flip);
      expect(error).toMatchObject({ reason: "configuration" });
      expect(error.message).toContain("different machine");
      expect(calls.map((call) => call.url)).toEqual([
        "https://remote.example.test/.well-known/t3/environment",
      ]);
    }),
  );

  it.effect(
    "binds desktop and mobile TXY to its descriptor and closes only its own route without deleting drafts",
    () => {
      const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
      let cleared: EnvironmentId[] | undefined;
      return Effect.gen(function* () {
        const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
        const onboarding = yield* Onboarding.ConnectionOnboarding;
        const input = {
          transport: "CLOUD" as const,
          connectionId: "convene-desktop:device:runner",
          label: "Home",
          accessToken: "convene-desktop-local-fixture",
          httpBaseUrl: "http://127.0.0.1:42000/session/",
        };
        for (const invalid of [
          { httpBaseUrl: "http://192.168.1.5:42000/" },
          { accessToken: "convene-desktop-session-fixture" },
        ]) {
          expect((yield* Effect.flip(onboarding.registerTxy({ ...input, ...invalid })))._tag).toBe(
            "ConnectionBlockedError",
          );
        }
        expect(calls).toHaveLength(0);
        yield* Effect.flip(
          onboarding.registerTxy({ ...input, expectedEnvironmentId: EnvironmentId.make("other") }),
        );
        expect((yield* SubscriptionRef.get(registry.entries)).size).toBe(0);
        const id = yield* onboarding.registerTxy(input);
        const read = SubscriptionRef.get(registry.entries).pipe(
          Effect.map((entries) => entries.get(id)),
        );
        expect(Option.getOrNull((yield* read)!.profile)).toMatchObject({
          desktopTxy: "only",
          conveneNoHeartbeat: true,
        });
        const replacement = {
          ...input,
          expectedEnvironmentId: id,
          httpBaseUrl: "http://127.0.0.1:42001/session/",
          accessToken: "convene-desktop-local-replacement",
        };
        yield* onboarding.registerTxy(replacement);
        expect(connectionRoutes((yield* read)!)).toHaveLength(1);
        expect(Option.getOrNull((yield* read)!.profile)).toMatchObject({
          httpBaseUrl: replacement.httpBaseUrl,
          conveneNoHeartbeat: true,
        });
        expect(cleared).toEqual([]);
        yield* registry.closeTxy(id, input.connectionId);
        expect(yield* read).toBeUndefined();
        expect(cleared).toEqual([]);
        const peer = {
          ...input,
          transport: "P2P" as const,
          httpBaseUrl: "http://127.0.0.1:42000/",
        };
        const beforePeer = calls.length;
        yield* Effect.flip(onboarding.registerTxy(peer));
        yield* Effect.flip(
          onboarding.registerTxy({
            ...peer,
            expectedEnvironmentId: id,
            httpBaseUrl: input.httpBaseUrl,
          }),
        );
        expect(calls).toHaveLength(beforePeer);
        yield* onboarding.registerTxy({ ...peer, expectedEnvironmentId: id });
        expect(Option.getOrNull((yield* read)!.profile)).toMatchObject({ desktopTxy: "only" });
        yield* registry.closeTxy(id, input.connectionId);
        expect(cleared).toEqual([]);
        const mobile = { base: "https://relay.example", runnerId: "home", sessionId: "session" };
        const phone = {
          ...input,
          mobile,
          connectionId: "convene-device:phone:home",
          accessToken: "convene-mobile-session",
          httpBaseUrl: "https://relay.example/clients/home/_sessions/session/",
          expectedEnvironmentId: id,
        };
        const requests = calls.length;
        yield* Effect.flip(
          onboarding.registerTxy({ ...phone, httpBaseUrl: "http://192.168.1.10:3773/" }),
        );
        yield* Effect.flip(
          onboarding.registerTxy({ ...phone, accessToken: "convene-platform-mobile-token" }),
        );
        expect(calls).toHaveLength(requests);
        const local = {
          ...phone,
          transport: "P2P" as const,
          accessToken: "convene-peer-local-test",
          httpBaseUrl: "http://127.0.0.1:4567/12345678-1234-4567-8123-123456789abc/",
        };
        yield* Effect.flip(onboarding.registerTxy({ ...local, accessToken: phone.accessToken }));
        yield* Effect.flip(onboarding.registerTxy({ ...local, httpBaseUrl: phone.httpBaseUrl }));
        expect(calls).toHaveLength(requests);
        yield* onboarding.registerTxy(local);
        expect(Option.getOrNull((yield* read)!.profile)).toMatchObject({ mobileTxy: "only" });
        yield* registry.closeTxy(id, phone.connectionId);
        yield* onboarding.registerTxy({ ...phone, mobile: { ...mobile, preauthorized: true } });
        expect(Option.getOrNull((yield* read)!.profile)).toMatchObject({
          mobileTxy: "only",
          conveneNoHeartbeat: true,
        });
        yield* registry.closeTxy(id, phone.connectionId);
        yield* onboarding.registerTxy(phone);
        expect(Option.getOrNull((yield* read)!.profile)).toMatchObject({
          mobileTxy: "paired-lan",
          conveneNoHeartbeat: true,
        });
        yield* registry.closeTxy(id, phone.connectionId);
        expect(cleared).toEqual([]);
        yield* onboarding.registerPairing(PAIRING_INPUT);
        yield* onboarding.registerTxy({ ...input, expectedEnvironmentId: id });
        yield* registry.closeTxy(id, PAIRED_PROFILE.connectionId);
        expect(connectionRoutes((yield* read)!)).toHaveLength(2);
        yield* registry.closeTxy(id, input.connectionId);
        expect((yield* read)?.target).toMatchObject({ connectionId: PAIRED_PROFILE.connectionId });
        yield* registry.remove(id);
        expect(cleared).toEqual([id]);
      }).pipe(
        Effect.provide(
          layerPairingOnboarding(undefined, calls, undefined, undefined, (platform) => {
            cleared = platform.storage.ownedDataCleared;
          }),
        ),
      );
    },
  );

  it.effect(
    "merges the first verified private route with a Convene computer and preserves both identities",
    () =>
      Effect.gen(function* () {
        const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
        const environmentId = PAIRED_ENVIRONMENT_ID;
        const register = (connectionId: string, label: string, url: string, convene = false) =>
          new BearerConnectionRegistration({
            target: new BearerConnectionTarget({ connectionId, environmentId, label }),
            profile: new BearerConnectionProfile({
              connectionId,
              environmentId,
              label,
              httpBaseUrl: url,
              wsBaseUrl: url.replace(/^http/u, "ws"),
              ...(convene ? { authorization: "convene" as const } : {}),
            }),
            credential: new BearerConnectionCredential({ token: "fixture-credential" }),
          });
        const convene = register(
          "convene-device:phone:runner",
          "Office computer",
          "https://convene.example/clients/runner/_sessions/session/",
          true,
        );
        const privateRoute = register("bearer:private", "archlinux", "http://192.168.1.10:3773/");
        const onlyVerified = { knownAddressOnly: true, allowConveneMerge: true };
        yield* registry.register(convene);
        yield* registry.register(privateRoute, onlyVerified);
        const readEntry = SubscriptionRef.get(registry.entries).pipe(
          Effect.map((entries) => entries.get(environmentId)),
        );
        const merged = yield* readEntry;
        expect(merged?.target).toMatchObject({
          connectionId: privateRoute.target.connectionId,
          label: convene.target.label,
        });
        expect(merged?.alternateRoutes?.map(({ target }) => target)).toEqual([convene.target]);

        yield* registry.followServerLabel(environmentId, "archlinux");
        expect((yield* readEntry)?.target.label).toBe(convene.target.label);
        const unrelated = register("bearer:other", "Other computer", "http://192.168.1.19:3773/");
        expect((yield* registry.register(unrelated, onlyVerified).pipe(Effect.flip))._tag).toBe(
          "ConnectionBlockedError",
        );
        yield* registry.removeRoute(environmentId, convene.target.connectionId);
        expect((yield* readEntry)?.target).toEqual(privateRoute.target);
      }).pipe(Effect.provide(layerPairingOnboarding())),
  );

  it.effect("updates a bearer address while preserving the name, credential and identity", () =>
    Effect.gen(function* () {
      const environmentId = EnvironmentId.make("environment-paired");
      const registration = yield* prepareBearerConnectionUpdate({
        input: {
          environmentId,
          httpBaseUrl: "http://100.65.180.100:3773/path",
        },
        entry: Option.some({
          target: new BearerConnectionTarget({
            environmentId,
            label: "Old label",
            connectionId: "bearer:environment-paired",
          }),
          profile: Option.some(
            new BearerConnectionProfile({
              connectionId: "bearer:environment-paired",
              environmentId,
              label: "Old label",
              httpBaseUrl: "http://old.example.test/",
              wsBaseUrl: "ws://old.example.test/",
            }),
          ),
          enabled: true,
        }),
        credential: Option.some(new BearerConnectionCredential({ token: "bearer-token" })),
      });

      expect(registration).toMatchObject({
        target: {
          environmentId,
          label: "Old label",
          connectionId: "bearer:environment-paired",
        },
        profile: {
          environmentId,
          label: "Old label",
          httpBaseUrl: "http://100.65.180.100:3773/",
          wsBaseUrl: "ws://100.65.180.100:3773/",
        },
        credential: { token: "bearer-token" },
      });
    }),
  );
});
