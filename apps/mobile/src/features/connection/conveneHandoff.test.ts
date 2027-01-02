import {
  installationSigner,
  verifySignature,
  type Authorization,
} from "@t3tools/shared/convenePreauth";
import * as Base64Url from "effect/encoding/Base64Url";
import {
  AVAILABLE_CONNECTION_STATE,
  BearerConnectionProfile,
  BearerConnectionTarget,
  ConnectionBlockedError,
  ConnectionTransientError,
  connectionErrorText,
  presentConnectionState,
} from "@t3tools/client-runtime/connection";
import * as Option from "effect/Option";
import { mobilePresentationState } from "./environmentStatusText";
import { openMobileRoute, type MobilePeer } from "./convenePeer";
import { conveneComputerDirectory } from "@t3tools/client-runtime/convene-computer-directory";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  conveneInitialAuthPath,
  pendingConveneAuth,
  type SavedConveneAccount,
} from "./conveneAccountStorage";
import {
  conveneCloudRelayRecovery,
  createConveneCloudObserver,
  createConveneRecovery,
  conveneComputerStatus,
  hasUsableConveneComputer,
  rememberObservedComputers,
} from "./conveneComputers";
import {
  expiredConveneRoutes,
  nextConveneRelayExpiry,
  refreshRunnerConnections,
  unusableConveneRoutes,
  type PeerState,
  type RunnerConnectionIssue,
} from "./conveneAccess";
import { expect, it, vi } from "vite-plus/test";

import {
  ConveneHttpError,
  CONVENE_CALLBACK,
  PUBLIC_CONVENE_URL,
  convenePlatformUrl,
  convenePrivacyUrl,
  parseConveneCallback,
  type ConveneRunner,
} from "./conveneAccountApi";

it("retains a platform prefix and limits HTTP to the development loopback adapters", () => {
  expect(convenePlatformUrl("https://convene.example:8443/office/")).toBe(
    "https://convene.example:8443/office",
  );
  expect(convenePlatformUrl("https://user@convene.example/")).toBeNull();
  expect(convenePlatformUrl("http://localhost:19190")).toBeNull();
  expect(convenePlatformUrl("http://10.0.2.2:19190", true)).toBe("http://10.0.2.2:19190");
  expect(convenePlatformUrl("http://192.168.1.5:19190", true)).toBeNull();
});

it("preserves the deployment prefix and falls back safely when building the Convene privacy URL", () => {
  expect(convenePrivacyUrl("https://convene.example:8443/office/")).toBe(
    "https://convene.example:8443/office/announcements/c3/privacy/",
  );
  expect(convenePrivacyUrl("http://127.0.0.1:19190", "https://convene.example/custom/")).toBe(
    "https://convene.example/custom/announcements/c3/privacy/",
  );
  expect(convenePrivacyUrl(null, null)).toBe(`${PUBLIC_CONVENE_URL}/announcements/c3/privacy/`);
});

it("exchanges only a code issued for this app's outstanding authorization", () => {
  const code = "a".repeat(43);
  const state = "s".repeat(43);
  const callback = `${CONVENE_CALLBACK}?code=${code}&state=${state}`;
  expect(parseConveneCallback(callback, state)).toBe(code);
  expect(() => parseConveneCallback(callback, "wrong")).toThrow();
  expect(() => parseConveneCallback(callback.replace("/callback", "/elsewhere"), state)).toThrow();
  expect(
    parseConveneCallback(`${CONVENE_CALLBACK}?error=access_denied&state=${state}`, state),
  ).toBeNull();
});

it("recovers the pending grant after a process restart and discards expired authorization", () => {
  const pending = {
    base: "https://convene.example/office",
    state: "s".repeat(43),
    verifier: "v".repeat(43),
    expiresAt: 100,
    target: { runnerId: "runner", threadId: "existing-thread" },
  };
  const persisted = JSON.stringify(pending);
  expect(pendingConveneAuth(persisted, 99)).toEqual(pending);
  expect(pendingConveneAuth(persisted, 100)).toBeNull();
  expect(pendingConveneAuth(null, 0)).toBeNull();
});

it("leaves a cold Home sign-in on Home and keeps an explicit session target", () => {
  const pending = {
    base: "https://convene.example/office",
    state: "state",
    verifier: "verifier",
    expiresAt: 100,
    returnToHome: true,
  };
  const callback = `${CONVENE_CALLBACK}?state=state`;
  expect(conveneInitialAuthPath(callback, pending)).toBeNull();
  expect(conveneInitialAuthPath(callback, { ...pending, returnToHome: false })).toBe(
    "t3code-convene://settings/convene",
  );
  expect(
    conveneInitialAuthPath(callback, {
      ...pending,
      target: { runnerId: "runner", threadId: "existing-thread" },
    }),
  ).toBe(
    "t3code-convene://connections/convene?platform=https%3A%2F%2Fconvene.example%2Foffice&runnerId=runner&threadId=existing-thread",
  );
  expect(conveneInitialAuthPath(callback, { ...pending, state: "stale" })).toBeNull();
});

const environmentId = EnvironmentId.make("office-computer");
const runner: ConveneRunner = {
  runner_id: "office-runner",
  name: "Office",
  online: true,
  connection_id: "online",
  client_version: null,
  last_seen_at: "2026-12-12T00:00:00Z",
  transport: "CLOUD",
};
const account: SavedConveneAccount = {
  base: "https://convene.example",
  identity: { device_id: "phone", user_id: "user", username: "owner", display_name: null },
  refreshToken: "fixture",
  preferences: {},
};

it("keeps a live CLOUD session through a source change and retries the same route after a fault", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(0);
    const relay = { transport: "CLOUD" as const, connectionId: "old", expiresAt: 30_000 };
    const connect = vi.fn(async () => {});
    const routes = new Map([[runner.runner_id, relay]]);
    const refresh = () =>
      refreshRunnerConnections(
        [{ ...runner, connection_id: "new", transport: "PLATFORM" }],
        routes,
        new Set([runner.runner_id]),
        connect,
        () => {},
      );
    await refresh();
    expect(connect).not.toHaveBeenCalled();
    vi.setSystemTime(relay.expiresAt);
    await refresh();
    expect(connect).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps a healthy fallback PLATFORM route while the directory still reports CLOUD", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(0);
    const fallback = {
      transport: "PLATFORM" as const,
      platformFallback: true as const,
      connectionId: runner.connection_id,
      expiresAt: 600_000,
    };
    const routes = new Map([[runner.runner_id, fallback]]);
    const connect = vi.fn(async () => {});
    for (let index = 0; index < 3; index += 1) {
      await refreshRunnerConnections([runner], routes, new Set(), connect, () => {});
    }
    expect(connect).not.toHaveBeenCalled();
    expect(routes.get(runner.runner_id)).toEqual(fallback);
  } finally {
    vi.useRealTimers();
  }
});

it("still renews or reconnects a fallback PLATFORM route on expiry, failure, or connection change", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(0);
    const fallback = {
      transport: "PLATFORM" as const,
      platformFallback: true as const,
      connectionId: runner.connection_id,
      expiresAt: 600_000,
    };
    const connect = vi.fn(async () => {});
    await refreshRunnerConnections(
      [runner],
      new Map([[runner.runner_id, { ...fallback, expiresAt: 30_000 }]]),
      new Set(),
      connect,
      () => {},
    );
    expect(connect).toHaveBeenCalledTimes(1);
    await refreshRunnerConnections(
      [runner],
      new Map([[runner.runner_id, fallback]]),
      new Set([runner.runner_id]),
      connect,
      () => {},
    );
    expect(connect).toHaveBeenCalledTimes(2);
    await refreshRunnerConnections(
      [{ ...runner, connection_id: "reconnected" }],
      new Map([[runner.runner_id, fallback]]),
      new Set(),
      connect,
      () => {},
    );
    expect(connect).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps normal PLATFORM route selection when the directory reports CLOUD", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(0);
    const normal = {
      transport: "PLATFORM" as const,
      connectionId: runner.connection_id,
      expiresAt: 600_000,
    };
    const connect = vi.fn(async () => {});
    await refreshRunnerConnections(
      [runner],
      new Map([[runner.runner_id, normal]]),
      new Set(),
      connect,
      () => {},
    );
    expect(connect).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("replaces an ended CLOUD relay in place and removes a revoked route", async () => {
  const relay = {
    environmentId,
    connectionId: runner.connection_id,
    transport: "CLOUD" as const,
    expiresAt: Number.MAX_SAFE_INTEGER,
    cloudStatus: "online" as const,
  };
  expect(conveneCloudRelayRecovery(relay, "ended")).toEqual({
    action: "replace",
    relay: { ...relay, cloudStatus: "reconnecting", sessionEnded: true },
  });
  expect(conveneCloudRelayRecovery(relay, "revoked")).toEqual({ action: "remove" });
  expect(conveneCloudRelayRecovery(relay, "healthy")).toEqual({ action: "keep" });
  expect(conveneCloudRelayRecovery(relay, "undecided")).toEqual({ action: "keep" });

  const connect = vi.fn(async () => {});
  await refreshRunnerConnections(
    [runner],
    new Map([[runner.runner_id, { ...relay, sessionEnded: true }]]),
    new Set(),
    connect,
    () => {},
  );
  expect(connect).toHaveBeenCalledTimes(1);
});

it("keeps expired CLOUD routes for in-place renewal while removing disabled and deleted routes", () => {
  const cloud = { transport: "CLOUD" as const, expiresAt: 10 };
  const relays = new Map<string, { transport: "CLOUD" | "PLATFORM"; expiresAt: number }>([
    ["expired", cloud],
    ["disabled", { ...cloud, expiresAt: 50 }],
    ["absent", { ...cloud, expiresAt: 50 }],
    ["still-listed", { ...cloud, expiresAt: 50 }],
    ["platform", { transport: "PLATFORM" as const, expiresAt: 10 }],
  ]);
  const preferences = { disabled: { disabled: true } };
  expect(expiredConveneRoutes(relays, 10)).toEqual(["expired"]);
  expect(expiredConveneRoutes(relays, 0)).toEqual([]);
  expect(nextConveneRelayExpiry(relays, 10)).toBe(50);
  expect(nextConveneRelayExpiry(relays, 50)).toBeNull();
  expect(unusableConveneRoutes(relays, preferences, 10)).toEqual(["disabled"]);
  const known = new Set(["expired", "still-listed", "platform"]);
  expect(unusableConveneRoutes(relays, preferences, 10, known)).toEqual(["disabled", "absent"]);
  expect(
    unusableConveneRoutes(relays, preferences, 10, new Set(["still-listed", "platform"])),
  ).toEqual(["expired", "disabled", "absent"]);
  expect(unusableConveneRoutes(relays, {}, 10, new Set())).toEqual([...relays.keys()]);
});

it("renews an expired CLOUD relay after a transient open failure without dropping the route", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(100);
    const relay = {
      transport: "CLOUD" as const,
      connectionId: runner.connection_id,
      expiresAt: 200,
    };
    const relays = new Map([[runner.runner_id, relay]]);
    vi.setSystemTime(relay.expiresAt);
    let attempts = 0;
    const connect = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("transient open failed");
    });
    const update = vi.fn();
    await refreshRunnerConnections([runner], relays, new Set(), connect, update);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(relays.get(runner.runner_id)).toEqual(relay);
    await refreshRunnerConnections([runner], relays, new Set(), connect, update);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(relays.get(runner.runner_id)).toEqual(relay);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps managed endpoints out of mobile errors without hiding approval or changing diagnostics", () => {
  const target = new BearerConnectionTarget({
    environmentId,
    connectionId: "convene-device:test",
    label: "Home",
  });
  const httpBaseUrl = "http://127.0.0.1:12345/private/";
  const profile = new BearerConnectionProfile({
    environmentId,
    connectionId: target.connectionId,
    label: target.label,
    httpBaseUrl,
    wsBaseUrl: "ws://127.0.0.1:12345/private/",
    authorization: "convene",
    mobileTxy: "only",
  });
  const entry = { target, profile: Option.some(profile), enabled: true };
  const detail = "Timeout at " + httpBaseUrl + " Check T3 Connect.";
  const state = {
    ...AVAILABLE_CONNECTION_STATE,
    phase: "backoff" as const,
    lastFailure: new ConnectionTransientError({
      reason: "timeout",
      detail,
      i18nMessage: [detail],
      traceId: "trace",
    }),
  };
  const retrying = presentConnectionState(mobilePresentationState(entry, state));
  expect(retrying).toMatchObject({ phase: "reconnecting", traceId: "trace" });
  expect(connectionErrorText(retrying)).toBe("This computer is temporarily unavailable.");
  expect(state.lastFailure.message).toBe(detail);
  const other = { ...entry, profile: Option.none() };
  expect(mobilePresentationState(other, state)).toBe(state);
  const mixed = { ...other, alternateRoutes: [entry] };
  expect(presentConnectionState(mobilePresentationState(mixed, state))).toEqual(retrying);
  const approval = {
    ...state,
    lastFailure: new ConnectionTransientError({
      reason: "approval-pending",
      detail: "Approve 1234",
    }),
  };
  expect(mobilePresentationState(entry, approval)).toBe(approval);
  const blocked = presentConnectionState(
    mobilePresentationState(entry, {
      ...state,
      phase: "blocked",
      lastFailure: new ConnectionBlockedError({
        reason: "authentication",
        detail: "Refresh the list in My computers to reconnect.",
      }),
    }),
  );
  expect(connectionErrorText(blocked)).toBe("Check this computer’s status in My computers.");
});

it("does not present a stale relay as connected or a relay error as phone revocation", () => {
  const id = runner.runner_id;
  const state = {
    account,
    runners: [runner],
    relays: new Map([[id, { environmentId }]]),
    unreachable: new Map(),
    issue: null,
  };
  const offline = { ...state, runners: [{ ...runner, online: false }] };
  expect(conveneComputerStatus(state, id)).toBe("online");
  expect(conveneComputerStatus(offline, id)).toBe("not-connected");
  expect(conveneComputerStatus({ ...offline, issue: "network" }, id)).toBe("network");
  expect(conveneComputerStatus({ ...state, issue: "unavailable" }, id)).toBe("unavailable");
  expect(conveneComputerStatus({ ...state, unreachable: new Map([[id, 401]]) }, id)).toBe("denied");
  const refused = { ...state, unreachable: new Map([[id, 403]]) };
  expect(conveneComputerStatus(refused, id)).toBe("denied");
  expect(conveneComputerStatus({ ...refused, issue: "network" }, id)).toBe("network");
  expect(
    conveneComputerStatus(
      {
        ...refused,
        relays: new Map([
          [id, { environmentId, cloudStatus: "reconnecting", expiresAt: Number.MAX_SAFE_INTEGER }],
        ]),
      },
      id,
    ),
  ).toBe("denied");
  expect(conveneComputerStatus({ ...state, unreachable: new Map([[id, 503]]) }, id)).toBe(503);
  expect(conveneComputerStatus({ ...state, unreachable: new Map([[id, null]]) }, id)).toBe(
    "unavailable",
  );
  expect(
    conveneComputerStatus(
      { ...offline, account: { ...account, preferences: { [id]: { disabled: true } } } },
      id,
    ),
  ).toBe("disabled");
});

it("reports a verified CLOUD connection even if directory sync or source presence is unavailable", () => {
  const id = runner.runner_id;
  const route = {
    environmentId,
    expiresAt: Number.MAX_SAFE_INTEGER,
    cloudStatus: "online" as const,
  };
  const state = {
    account,
    runners: [{ ...runner, online: false }],
    issue: "network",
    relays: new Map([[id, route]]),
    unreachable: new Map(),
  };
  expect(conveneComputerStatus(state, id)).toBe("online");
  expect(hasUsableConveneComputer(state, new Map([[environmentId, { enabled: true }]]))).toBe(true);
  expect(
    conveneComputerStatus(
      { ...state, relays: new Map([[id, { ...route, cloudStatus: "reconnecting" }]]) },
      id,
    ),
  ).toBe("reconnecting");
});

it("distinguishes an active LAN path and probes only once for a continuing CLOUD refusal", () => {
  const observe = createConveneCloudObserver("cloud");
  const connected = {
    phase: "connected" as const,
    attempt: 1,
    lastFailure: null,
    refusedRouteIds: [],
  };
  expect(observe(connected, "lan")).toEqual({ status: "alternate", check: false });
  const refused = { ...connected, refusedRouteIds: ["cloud"] };
  expect(observe(refused, "lan")).toEqual({ status: "alternate", check: true });
  expect(observe(refused, "lan")).toEqual({ status: "alternate", check: false });
  expect(observe({ ...refused, attempt: 2 }, "lan")).toEqual({ status: "alternate", check: false });
  expect(observe(connected, "cloud")).toEqual({ status: "online", check: false });
  expect(observe(refused, "lan")).toEqual({ status: "alternate", check: true });
});

it.each(["failed", "restarted"])(
  "waits for the %s runner to reopen before handing off, without blocking another computer",
  async (reason) => {
    const id = runner.runner_id;
    const platform = { ...runner, transport: "PLATFORM" as const };
    const healthy = { ...platform, runner_id: "other" };
    const relay = {
      environmentId,
      connectionId: runner.connection_id,
      transport: platform.transport,
      expiresAt: Number.MAX_SAFE_INTEGER,
    };
    const relays = new Map([
      [id, { ...relay, connectionId: reason === "failed" ? runner.connection_id : "previous" }],
      ["other", relay],
    ]);
    const runners = [platform, healthy];
    const failed = new Set(reason === "failed" ? [id] : []);
    let unreachable: ReadonlyMap<string, RunnerConnectionIssue> = new Map();
    const status = (key: string) =>
      conveneComputerStatus({ account, issue: null, runners, relays, unreachable }, key);
    const reopen = (response: Promise<void>) =>
      refreshRunnerConnections(
        runners,
        relays,
        failed,
        async (current) => {
          expect(current.runner_id).toBe(id);
          await response;
          relays.set(id, { ...relay, environmentId: EnvironmentId.make("new") });
          failed.delete(id);
        },
        (state) => {
          unreachable = state;
        },
      );
    const pending = Promise.withResolvers<void>();
    const first = reopen(pending.promise);
    expect(status(id)).toBe("connecting");
    expect(status("other")).toBe("online");
    pending.reject(new ConveneHttpError({ status: 500, message: "unavailable" }));
    await first;
    expect(status(id)).toBe(500);
    const retry = Promise.withResolvers<void>();
    const second = reopen(retry.promise);
    expect(status(id)).toBe("connecting");
    retry.resolve();
    await second;
    expect(status(id)).toBe("online");
    expect(relays.get(id)?.environmentId).toBe("new");
  },
);

it("opens computer settings when no enabled online computer has a usable route", () => {
  const state = {
    account,
    runners: [runner],
    relays: new Map([[runner.runner_id, { environmentId }]]),
    unreachable: new Map<string, number | null>(),
  };
  const enabled = new Map([[environmentId, { enabled: true }]]);
  expect(hasUsableConveneComputer(state, enabled)).toBe(true);
  expect(hasUsableConveneComputer(state, new Map())).toBe(false);
  expect(hasUsableConveneComputer({ ...state, runners: [] }, enabled)).toBe(false);
  expect(
    hasUsableConveneComputer({ ...state, runners: [{ ...runner, online: false }] }, enabled),
  ).toBe(false);
  expect(
    hasUsableConveneComputer(
      { ...state, unreachable: new Map([[runner.runner_id, null]]) },
      enabled,
    ),
  ).toBe(false);
});

it("keeps a verified local route in the offline computer row after Convene is disabled", () => {
  const saved = { environmentId, environmentLabel: runner.name, isPinned: true };
  const other = { ...saved, environmentId: EnvironmentId.make("office-wsl") };
  const input = {
    runners: [{ ...runner, online: false }],
    verifiedConnections: new Map(),
    preferences: { [runner.runner_id]: { environmentId, disabled: true } },
    savedEnvironments: [saved, other],
  };
  expect(conveneComputerDirectory(input)).toMatchObject({
    accountComputers: [
      { environmentId, savedEnvironmentId: environmentId, pinned: true, enabled: false },
    ],
    standaloneEnvironments: [other],
  });
  expect(conveneComputerDirectory({ ...input, preferences: undefined })).toMatchObject({
    accountComputers: [
      { environmentId: undefined, savedEnvironmentId: undefined, pinned: false, enabled: true },
    ],
    standaloneEnvironments: [saved, other],
  });
  expect(
    conveneComputerDirectory({
      ...input,
      verifiedConnections: new Map([[runner.runner_id, { environmentId: other.environmentId }]]),
    }),
  ).toMatchObject({
    accountComputers: [
      { environmentId: other.environmentId, savedEnvironmentId: other.environmentId },
    ],
    standaloneEnvironments: [saved],
  });
  expect(
    conveneComputerDirectory({
      ...input,
      verifiedConnections: new Map([[runner.runner_id, { environmentId }]]),
      preferences: undefined,
      savedEnvironments: [],
    }),
  ).toMatchObject({
    accountComputers: [
      { environmentId, savedEnvironmentId: undefined, pinned: false, enabled: true },
    ],
    standaloneEnvironments: [],
  });
});

it("remembers only online observations from this account session", () => {
  const seen = rememberObservedComputers(new Map(), [runner]);
  expect(
    rememberObservedComputers(seen, [{ ...runner, online: false, last_seen_at: null }]),
  ).toEqual(new Map([[runner.runner_id, runner.last_seen_at]]));
  expect(rememberObservedComputers(new Map(), [{ ...runner, online: false }]).size).toBe(0);
});

it("keeps checking an interrupted computer while the thread stays foregrounded and stops on recovery", () => {
  vi.useFakeTimers();
  try {
    const id = runner.runner_id;
    let online = false;
    let checks = 0;
    const recovery = createConveneRecovery(() => {
      checks++;
      if (online) recovery.failed.delete(id);
      recovery.schedule();
    });
    recovery.start();
    checks = 0;
    const observe = recovery.observe(id);
    observe({ phase: "connected", attempt: 1, lastFailure: null });
    observe({ phase: "backoff", attempt: 2, lastFailure: null });
    expect(checks).toBe(1);
    for (let i = 0; i < 120; i++) {
      vi.advanceTimersByTime(1_000);
      observe({ phase: "backoff", attempt: 3 + i, lastFailure: null });
    }
    // Six fast checks in the first 30 seconds, then one every 30 seconds.
    expect(checks).toBe(10);
    expect(recovery.failed.has(id)).toBe(true);
    const duringOutage = checks;
    online = true;
    vi.advanceTimersByTime(29_999);
    expect(checks).toBe(duringOutage);
    vi.advanceTimersByTime(1);
    expect(recovery.failed.has(id)).toBe(false);
    expect(checks).toBe(duringOutage + 1);
    vi.advanceTimersByTime(25_000);
    expect(checks).toBe(duringOutage + 1);
    recovery.stop();
    vi.advanceTimersByTime(60_000);
    expect(checks).toBe(duringOutage + 1);
  } finally {
    vi.useRealTimers();
  }
});

it("renews a stalled replacement even if the new subscription missed connected", () => {
  const refresh = vi.fn();
  const recovery = createConveneRecovery(refresh);
  const observe = recovery.observe(runner.runner_id);
  observe({ phase: "backoff", attempt: 1, lastFailure: null });
  expect(recovery.failed.size).toBe(0);
  observe({ phase: "backoff", attempt: 2, lastFailure: null });
  expect(recovery.failed.has(runner.runner_id)).toBe(true);
  expect(refresh).not.toHaveBeenCalled();
  observe({ phase: "connected", attempt: 3, lastFailure: null });
  expect(recovery.failed.size).toBe(0);
  recovery.stop();
});

it("does not carry a foreground recovery timer across accounts or into the background", () => {
  vi.useFakeTimers();
  try {
    const refresh = vi.fn();
    const recovery = createConveneRecovery(refresh);
    const observe = recovery.observe("old");
    recovery.start();
    observe({ phase: "connected", attempt: 1, lastFailure: null });
    observe({ phase: "backoff", attempt: 2, lastFailure: null });
    recovery.schedule();
    recovery.reset();
    expect(recovery.failed.size).toBe(0);
    vi.advanceTimersByTime(60_000);
    expect(refresh).toHaveBeenCalledTimes(2);
    recovery.stop();
    const another = recovery.observe("other");
    another({ phase: "connected", attempt: 1, lastFailure: null });
    another({ phase: "backoff", attempt: 2, lastFailure: null });
    recovery.schedule();
    vi.advanceTimersByTime(60_000);
    expect(refresh).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("binds a permitted Android offer and answer to this peer and caps the native deadline", async () => {
  const signer = (n: number) => installationSigner(Base64Url.encode(new Uint8Array(32).fill(n)));
  const src = signer(1),
    target = signer(2);
  const auth: Authorization = {
    signer: src,
    token: "listed",
    permit: {
      kind: "permit",
      access: "MOBILE",
      device_id: "phone",
      owner_user_id: "owner",
      runner_id: runner.runner_id,
      environment_id: environmentId,
      grant_id: "grant",
      source_jwk: src.jwk,
      target_jwk: target.jwk,
      iss: account.base,
      relay_url: "https://relay.example",
      routes: ["CLOUD", "P2P"],
      iat: 0,
      exp: 30,
    },
  };
  const session_id = "session";
  const answer = { session_id, sdp: "answer", expires_at: "2026-01-01T00:00:00Z" };
  const signed = target.sign({
    kind: "answer",
    grant_id: "grant",
    session_id,
    sdp: "answer",
    iat: 0,
  });
  const api = {
    offer: vi.fn(async () => ({ ...answer, target_proof: signed })),
    candidates: vi.fn(),
    cancel: vi.fn(async () => {}),
    openStrictCloud: vi.fn(),
  };
  const peer = {
    offer: vi.fn(async () => "offer"),
    confirm: vi.fn(),
    nextBatch: vi.fn(),
    connect: vi.fn(async () => "http://127.0.0.1:1234/"),
    close: vi.fn(async () => {}),
    state: () => "active" as const,
  };
  const input = {
    runner: { ...runner, capabilities: ["P2P_V1"] },
    api,
    token: "token",
    peer,
    authorization: auth,
    uuid: () => session_id,
    signal: new AbortController().signal,
    current: () => true,
    environmentId,
  };
  using _clock = vi.spyOn(Date, "now").mockReturnValue(0);
  api.offer.mockResolvedValueOnce({ ...answer, target_proof: signed, sdp: "swapped" });
  await expect(openMobileRoute(input)).rejects.toThrow("Peer negotiation failed");
  expect(peer.connect).not.toHaveBeenCalled();
  expect(api.openStrictCloud).not.toHaveBeenCalled();
  expect(api.cancel).toHaveBeenCalledTimes(1);
  const route = await openMobileRoute(input);
  expect(route.transport).toBe("P2P");
  expect(peer.connect).toHaveBeenCalledWith(session_id, "answer", 30000, expect.any(String));
  const body = vi.mocked(api.offer).mock.calls.at(-1);
  expect(body).toBeDefined();
  const request = body?.at(0) as { preauth: { permit: string; proof: string } } | undefined;
  expect(request?.preauth.permit).toBe("listed");
  expect(verifySignature(request!.preauth.proof, src.jwk)).toMatchObject({
    kind: "offer",
    session_id,
    sdp: "offer",
    grant_id: "grant",
  });
  if (route.transport === "P2P") await route.closePeer();
});

it("only hands a verified Android peer attempt to strict CLOUD after explicit unavailability or ICE failure", async () => {
  const grant = {
    session_id: "session",
    sdp: "answer",
    expires_at: "2099-01-01T00:00:00Z",
  };
  const api = {
    candidates: vi.fn(),
    offer: vi.fn(async () => grant),
    cancel: vi.fn(async () => undefined),
    openStrictCloud: vi.fn(async () => ({
      ...grant,
      transport: "CLOUD" as const,
      access_token: "relay",
      http_base_url: "https://relay.example/",
    })),
  };
  const peer = {
    confirm: vi.fn(),
    nextBatch: vi.fn(),
    offer: vi.fn(async () => "offer"),
    connect: vi.fn(async () => "http://127.0.0.1:1234/"),
    close: vi.fn(async () => undefined),
    state: () => "active" as const,
  };
  let current = true;
  const input = {
    runner: { ...runner, capabilities: ["P2P_V1"], ice_servers: ["stun:localhost:19638"] },
    environmentId: "verified",
    api,
    peer,
    token: "account",
    current: () => current,
    signal: new AbortController().signal,
    uuid: () => "session",
  };
  await openMobileRoute({ ...input, environmentId: undefined });
  await openMobileRoute({ ...input, runner });
  expect(peer.offer).not.toHaveBeenCalled();
  expect(api.openStrictCloud).toHaveBeenCalledTimes(2);
  api.openStrictCloud.mockClear();
  const route = await openMobileRoute(input);
  expect(peer.offer).toHaveBeenCalledWith("session", input.runner.ice_servers, false);
  expect(api.offer.mock.calls[0]).toEqual([
    {
      runner_id: runner.runner_id,
      environment_id: "verified",
      session_id: "session",
      sdp: "offer",
    },
    "account",
    expect.any(AbortSignal),
  ]);
  expect(route.transport).toBe("P2P");
  expect(peer.connect).toHaveBeenCalledWith(
    "session",
    "answer",
    Date.parse(grant.expires_at),
    "convene-peer-local-session",
  );
  if (route.transport === "P2P") await route.closePeer();
  expect(peer.close).toHaveBeenCalledOnce();
  for (const status of [401, 403, 409]) {
    const refusal = new ConveneHttpError({ status, code: "P2P_REJECT", message: "denied" });
    api.offer.mockRejectedValueOnce(refusal);
    await expect(openMobileRoute(input)).rejects.toBe(refusal);
  }
  api.offer.mockResolvedValueOnce({ ...grant, session_id: "wrong" });
  await expect(openMobileRoute(input)).rejects.toThrow("Invalid peer grant");
  expect(api.openStrictCloud).not.toHaveBeenCalled();
  api.offer.mockRejectedValueOnce(
    new ConveneHttpError({ status: 409, code: "RELAY_DIRECT_UNAVAILABLE", message: "changed" }),
  );
  await openMobileRoute(input);
  peer.connect.mockResolvedValueOnce("ice-failed");
  await openMobileRoute(input);
  expect(api.openStrictCloud).toHaveBeenCalledTimes(2);
  peer.connect.mockImplementationOnce(async () => {
    current = false;
    return "ice-failed";
  });
  await expect(openMobileRoute(input)).rejects.toThrow();
  expect(api.openStrictCloud).toHaveBeenCalledTimes(2);
  expect(peer.close).toHaveBeenCalledTimes(8);
  expect(api.cancel).toHaveBeenCalledTimes(8);
  current = true;
  const cancel = new AbortController();
  peer.close.mockClear();
  peer.connect.mockImplementationOnce(async () => {
    cancel.abort();
    expect(peer.close).toHaveBeenCalledWith("session");
    return "ice-failed";
  });
  await expect(openMobileRoute({ ...input, signal: cancel.signal })).rejects.toThrow(
    "Peer grant ended",
  );
  expect(api.cancel).toHaveBeenCalledTimes(9);
  const denied = new Map<string, 401 | 403 | null>();
  peer.connect.mockResolvedValueOnce("session-mismatch");
  const reconnect = () =>
    refreshRunnerConnections(
      [input.runner],
      new Map(),
      new Set(),
      () => openMobileRoute(input),
      () => {},
      denied,
    );
  await reconnect();
  expect(denied.has(runner.runner_id)).toBe(true);
  const attempts = api.offer.mock.calls.length;
  await reconnect();
  expect(api.offer).toHaveBeenCalledTimes(attempts);
  expect(api.openStrictCloud).toHaveBeenCalledTimes(2);
});

it("recovers an established Android peer only after ICE failure or confirmed Runner replacement", async () => {
  const id = runner.runner_id;
  let state: PeerState = "active";
  const relay = {
    transport: "P2P" as const,
    connectionId: runner.connection_id,
    expiresAt: Date.parse("2099-01-01T00:00:00Z"),
    peerState: () => state,
  };
  const denied = new Map<string, 401 | 403 | null>();
  const connect = vi.fn(async (_target: ConveneRunner) => {
    state = "active";
  });
  const refresh = (target = runner) =>
    refreshRunnerConnections(
      [target],
      new Map([[id, relay]]),
      new Set([id]),
      connect,
      () => {},
      denied,
    );
  await refresh();
  expect(connect).not.toHaveBeenCalled();
  state = "ice-failed";
  await refresh();
  await refresh();
  expect(connect).toHaveBeenCalledExactlyOnceWith(runner);
  state = "closed";
  await refresh();
  expect(connect).toHaveBeenCalledTimes(1);
  const replacement = { ...runner, connection_id: "new" };
  await refresh(replacement);
  expect(connect).toHaveBeenLastCalledWith(replacement);
  expect(connect).toHaveBeenCalledTimes(2);
  state = "cancelled";
  await refresh(replacement);
  expect(connect).toHaveBeenCalledTimes(2);
  state = "ice-failed";
  connect.mockRejectedValueOnce(new ConveneHttpError({ status: 403, message: "revoked" }));
  await refresh();
  await refresh(replacement);
  expect(denied.get(id)).toBe(403);
  expect(connect).toHaveBeenCalledTimes(3);
});

it("gates Android handoff on ordered acknowledgements and confirmed cancellation", async () => {
  const grant = {
    session_id: "session",
    connection_id: "online",
    trickle: true as const,
    sdp: "answer",
    expires_at: "2099-01-01T00:00:00Z",
  };
  const candidate = { candidate: "candidate:1 1 UDP 1 192.0.2.1 1234 typ host", mid: "0" };
  const finalAck = Promise.withResolvers<void>();
  const sent = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<void>();
  const cancelStarted = Promise.withResolvers<void>();
  const connect = Promise.withResolvers<string>();
  const peer = {
    offer: vi.fn(async () => "sdp"),
    nextBatch: vi
      .fn(async () => ({ candidates: [] as (typeof candidate)[], end: true }))
      .mockResolvedValueOnce({ candidates: [candidate], end: false }),
    confirm: vi.fn(() => connect.resolve("ice-failed")),
    connect: vi.fn(() => connect.promise),
    state: () => "active",
    close: vi.fn(async () => {}),
  } satisfies MobilePeer;
  const api = {
    offer: vi.fn(async () => grant),
    candidates: vi.fn(async (batch: { seq: number; end: boolean }) => {
      if (batch.end) {
        sent.resolve();
        await finalAck.promise;
      }
      return { ...grant, ...batch, accepted: true };
    }),
    cancel: vi.fn(() => {
      cancelStarted.resolve();
      return cancelled.promise;
    }),
    openStrictCloud: vi.fn(async () => ({
      ...grant,
      transport: "CLOUD" as const,
      access_token: "relay",
      http_base_url: "https://relay.example/",
    })),
  };
  const input = {
    runner: { ...runner, capabilities: ["P2P_V1", "P2P_TRICKLE_V1"] },
    environmentId: "verified",
    api,
    peer,
    token: "account",
    current: () => true,
    signal: new AbortController().signal,
    uuid: () => grant.session_id,
  };
  const route = openMobileRoute(input);
  await sent.promise;
  expect(api.offer).toHaveBeenCalledWith(
    expect.objectContaining({ trickle: true, connection_id: "online" }),
    "account",
    expect.any(AbortSignal),
  );
  expect(api.candidates.mock.calls.map(([batch]) => batch)).toEqual([
    { session_id: "session", connection_id: "online", seq: 1, end: false, candidates: [candidate] },
    { session_id: "session", connection_id: "online", seq: 2, end: true, candidates: [] },
  ]);
  expect(peer.confirm).not.toHaveBeenCalled();
  finalAck.resolve();
  await cancelStarted.promise;
  expect(peer.confirm).toHaveBeenCalledOnce();
  expect(api.openStrictCloud).not.toHaveBeenCalled();
  cancelled.resolve();
  await expect(route).resolves.toMatchObject({ transport: "CLOUD" });

  api.openStrictCloud.mockClear();
  api.offer.mockResolvedValueOnce({ ...grant, connection_id: "other" });
  await expect(openMobileRoute(input)).rejects.toMatchObject({ _tag: "ConnectionBlockedError" });
  expect(peer.connect).toHaveBeenCalledOnce();
  for (const mismatch of [
    { seq: 2 },
    { end: false },
    { accepted: false },
    { session_id: "other" },
    { connection_id: "other" },
  ]) {
    peer.connect.mockResolvedValueOnce("http://127.0.0.1:1234/");
    api.candidates.mockResolvedValueOnce({
      ...grant,
      seq: 1,
      end: true,
      accepted: true,
      ...mismatch,
    });
    await expect(openMobileRoute(input)).rejects.toThrow("Peer candidate confirmation mismatch");
  }
  peer.connect.mockResolvedValueOnce("http://127.0.0.1:1234/");
  api.candidates.mockRejectedValueOnce(new TypeError("Network request failed"));
  await expect(openMobileRoute(input)).rejects.toMatchObject({ _tag: "ConnectionBlockedError" });
  expect(peer.confirm).toHaveBeenCalledOnce();
  const unavailable = new ConveneHttpError({
    status: 409,
    code: "RELAY_DIRECT_UNAVAILABLE",
    message: "changed",
  });
  api.offer.mockRejectedValueOnce(unavailable);
  await expect(openMobileRoute(input)).rejects.toMatchObject({ _tag: "ConnectionBlockedError" });
  api.offer.mockRejectedValueOnce(unavailable);
  api.cancel.mockRejectedValueOnce(new TypeError("Network request failed"));
  await expect(
    openMobileRoute({ ...input, runner: { ...input.runner, connection_id: null } }),
  ).rejects.toThrow("Peer cancellation not confirmed");
  expect(api.openStrictCloud).not.toHaveBeenCalled();
});
