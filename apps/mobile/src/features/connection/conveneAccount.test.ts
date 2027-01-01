import {
  parseConveneMobileIssueUri,
  type ConveneMobileMessage,
} from "@t3tools/contracts/conveneMobile";
import { createConvenePlatformApi, inboxTarget } from "../convene/platformApi";
import { formatConveneInboxTimestamp } from "../convene/formatConveneTimestamp";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import {
  conveneApi,
  createConveneCloudSessionCheck,
  fetchConvene,
  type ConveneAccess,
} from "./conveneAccountApi";
import type { SavedConveneAccount } from "./conveneAccountStorage";
import { createConveneAccess, refreshRunnerConnections, connectionFailure } from "./conveneAccess";
import { createConveneInboxSummary } from "./conveneInboxSummary";
import {
  convenePushTarget,
  createConvenePushBinding,
  describeConvenePushSelection,
} from "./convenePushBinding";
import { bindCentrifugo, clearCentrifugo } from "./conveneCentrifugoApi";
import { readConvenePushStatus } from "./convenePushStatus";

const account: SavedConveneAccount = {
  base: "https://convene.example",
  identity: { device_id: "phone", user_id: "owner", username: "owner", display_name: null },
  refreshToken: "original-refresh",
  platformData: true,
  preferences: {},
};
const now = "2026-12-13T00:00:00Z";
const inbox = { unread_count: 3, server_time: now };
const credential: ConveneAccess = {
  ...account.identity,
  access_token: "original-access",
  expires_at: "2026-12-13T00:15:00Z",
  platform_data: true,
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(now));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const refreshPath = "/api/v1/mobile/refresh";
const runnerPath = "/api/v1/mobile/runners";
const summaryPath = "/api/v1/inbox/summary";
function readSummary(auth: ReturnType<typeof createConveneAccess>) {
  return auth.withConvenePlatformAccess(account, (base, token) =>
    fetchConvene(base + summaryPath, undefined, token),
  );
}

type Request = {
  readonly path: string;
  readonly origin: string;
  readonly body: unknown;
  readonly bearer: string | null;
};

function stubPlatform(reply: (request: Request) => Promise<Response> | Response) {
  const requests: Request[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const parsed = new URL(url);
    const request: Request = {
      path: parsed.pathname,
      origin: parsed.origin,
      body: init.body ? JSON.parse(String(init.body)) : null,
      bearer: new Headers(init.headers).get("Authorization"),
    };
    requests.push(request);
    return Promise.resolve(reply(request));
  });
  return requests;
}

function ok(data: unknown) {
  return Response.json({ success: true, data });
}

it("rejects a malformed directory row instead of authorizing cleanup from a partial list", async () => {
  stubPlatform(() => ok([{ runner_id: "10000000-0000-4000-8000-000000000001", online: false }]));
  await expect(conveneApi(account.base).list(credential.access_token)).rejects.toBeDefined();
});

it.each([
  [401, { code: "REMOTE_SESSION_EXPIRED" }, "ended"],
  [401, { code: "REMOTE_SESSION_NOT_FOUND" }, "ended"],
  [401, { code: "RUNNER_REVOKED" }, "revoked"],
  [401, { code: "AUTH_INVALID_CREDENTIALS" }, "undecided"],
  [
    409,
    { code: "REMOTE_SESSION_UNAVAILABLE", detail: { reason: "CLIENT_BUILD_CHANGED" } },
    "ended",
  ],
  [
    409,
    { code: "REMOTE_SESSION_UNAVAILABLE", detail: { reason: "CONNECTION_REPLACED" } },
    "undecided",
  ],
  [
    503,
    { code: "REMOTE_SESSION_UNAVAILABLE", detail: { reason: "CLIENT_BUILD_CHANGED" } },
    "undecided",
  ],
] as const)(
  "classifies HTTP %s on the current CLOUD session as %j",
  async (status, error, decision) => {
    const response = Promise.withResolvers<Response>();
    const request = vi.fn(() => response.promise);
    vi.stubGlobal("fetch", request);
    const url = "https://relay.example/prefix/clients/runner/_sessions/current/";
    const probe = createConveneCloudSessionCheck(url, "route-bearer");
    probe.request();
    const first = probe.onRefresh();
    expect(probe.onRefresh()).toBe(first);
    expect(request).toHaveBeenCalledExactlyOnceWith(
      url + "api/auth/session",
      expect.objectContaining({
        method: "GET",
        credentials: "omit",
        redirect: "error",
        headers: expect.objectContaining({ Authorization: "Bearer route-bearer" }),
      }),
    );
    response.resolve(Response.json(error, { status }));
    await expect(first).resolves.toBe(decision);
  },
);

it.each(["503", "timeout", "unstructured"] as const)(
  "rechecks an undecided %s on a later refresh while the same fault continues",
  async (fault) => {
    vi.useRealTimers();
    vi.useFakeTimers();
    const probe = createConveneCloudSessionCheck("https://relay.example/session/", "route-bearer");
    const fetch = vi.fn((_url: string, options: RequestInit) =>
      fault === "timeout"
        ? new Promise<Response>((_resolve, reject) => {
            options.signal?.addEventListener("abort", () => reject(options.signal?.reason), {
              once: true,
            });
          })
        : Promise.resolve(new Response("Gateway error", { status: fault === "503" ? 503 : 401 })),
    );
    vi.stubGlobal("fetch", fetch);
    probe.request();
    const first = probe.onRefresh();
    if (fault === "timeout") await vi.advanceTimersByTimeAsync(12_000);
    await expect(first).resolves.toBe("undecided");
    fetch.mockResolvedValueOnce(Response.json({ code: "REMOTE_SESSION_EXPIRED" }, { status: 401 }));

    expect(probe.onRefresh()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fetch).toHaveBeenCalledTimes(1);
    await expect(probe.onRefresh()).resolves.toBe("ended");
    expect(probe.onRefresh()).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(2);
  },
);

it("rechecks an authenticated lease when the business socket is still disconnected", async () => {
  const probe = createConveneCloudSessionCheck("https://relay.example/session/", "route-bearer");
  let authenticated = true;
  const requests = stubPlatform(() =>
    authenticated
      ? Response.json({ authenticated: true })
      : Response.json({ code: "REMOTE_SESSION_NOT_FOUND" }, { status: 401 }),
  );
  probe.request();
  await expect(probe.onRefresh()).resolves.toBe("healthy");
  expect(probe.onRefresh()).toBeUndefined();
  expect(requests).toHaveLength(1);
  authenticated = false;
  vi.setSystemTime(Date.now() + 5_000);
  await expect(probe.onRefresh()).resolves.toBe("ended");
  expect(probe.onRefresh()).toBeUndefined();
  expect(requests).toHaveLength(2);
});

it("ignores a lease result that arrives after the business socket reconnects", async () => {
  const probe = createConveneCloudSessionCheck("https://relay.example/session/", "route-bearer");
  const delayed = Promise.withResolvers<Response>();
  stubPlatform(() => delayed.promise);
  probe.request();
  const late = probe.onRefresh();
  probe.connected();
  delayed.resolve(Response.json({ code: "REMOTE_SESSION_NOT_FOUND" }, { status: 401 }));
  await expect(late).resolves.toBe("undecided");
  expect(probe.onRefresh()).toBeUndefined();
});

it("preserves a non-JSON relay failure while closing the failed activation", async () => {
  const runner = "10000000-0000-4000-8000-000000000003";
  const other = "10000000-0000-4000-8000-000000000004";
  const session = "10000000-0000-4000-8000-000000000001";
  const base = `${account.base}/clients/${runner}/_sessions/${session}/`;
  let activated = false;
  const requests = stubPlatform(({ path, body }) => {
    if (path === refreshPath) return ok(credential);
    if (path === runnerPath)
      return ok(
        [runner, other].map((runner_id) => ({
          runner_id,
          name: runner_id,
          online: true,
          transport: "CLOUD",
          connection_id: session,
          client_version: null,
          last_seen_at: null,
        })),
      );
    if (path === "/api/v1/mobile/logout") return ok({});
    if (path === runnerPath + "/open" && (body as { runner_id: string }).runner_id === other)
      throw new Error(
        "fetch failed: java.net.ConnectException: Failed to connect to /127.0.0.1:17832",
      );
    if (path === runnerPath + "/open")
      return ok({
        runner_id: runner,
        session_id: session,
        http_base_url: base,
        expires_at: credential.expires_at,
        transport: "CLOUD",
        activation_url: base + "_session/mobile",
        activation_token: "handoff",
        no_heartbeat: true,
      });
    if (path === runnerPath + "/close") return ok({});
    if (path === new URL(base).pathname + "_session/mobile")
      return activated
        ? Response.json({ access_token: "convene-mobile-fixture" })
        : new Response("Internal Server Error", { status: 500 });
    throw new Error(path);
  });
  await expect(
    conveneApi(account.base).open(runner, credential.access_token),
  ).rejects.toMatchObject({
    _tag: "ConveneHttpError",
    status: 500,
    message: "HTTP 500",
  });
  expect(requests.at(-1)).toMatchObject({
    path: runnerPath + "/close",
    body: { session_id: session },
  });

  const api = conveneApi(account.base);
  const runners = await api.list(credential.access_token);
  const connect = async () =>
    refreshRunnerConnections(
      runners,
      new Map(),
      new Set(),
      ({ runner_id }) => api.open(runner_id, credential.access_token),
      () => {},
    );
  expect(await connect()).toEqual(
    new Map<string, number | string>([
      [runner, 500],
      [other, "network"],
    ]),
  );
  activated = true;
  await expect(
    conveneApi(account.base).open(runner, credential.access_token),
  ).resolves.toMatchObject({
    session_id: session,
    no_heartbeat: true,
  });
  expect(await connect()).toEqual(new Map([[other, "network"]]));
});

const fallbackRunner = "10000000-0000-4000-8000-000000000011";
const cloudSession = "10000000-0000-4000-8000-000000000012";
const platformSession = "10000000-0000-4000-8000-000000000013";
const cloudSessionBase = `${account.base}/clients/${fallbackRunner}/_sessions/${cloudSession}/`;
const activationPath = `${new URL(cloudSessionBase).pathname}_session/mobile`;
const platformSessionBase = `${account.base}/clients/${fallbackRunner}/_sessions/${platformSession}/`;
const cloudOpenRoute = {
  runner_id: fallbackRunner,
  session_id: cloudSession,
  http_base_url: cloudSessionBase,
  expires_at: credential.expires_at,
  transport: "CLOUD" as const,
  activation_url: cloudSessionBase + "_session/mobile",
  activation_token: "handoff",
  no_heartbeat: true,
};
const platformOpenRoute = {
  runner_id: fallbackRunner,
  session_id: platformSession,
  http_base_url: platformSessionBase,
  expires_at: "2026-12-13T01:00:00Z",
  transport: "PLATFORM" as const,
  access_token: "convene-platform-mobile-fixture",
  no_heartbeat: true,
};

it("retries one confirmed unstarted CLOUD open and never replays an ambiguous activation on refresh", async () => {
  vi.useFakeTimers();
  const unavailable = () =>
    Response.json(
      {
        success: false,
        error: {
          code: "RELAY_DIRECT_UNAVAILABLE",
          detail: { attempt_state: "not_started", retry_after_seconds: 2 },
        },
      },
      { status: 503 },
    );
  let opens = 0;
  const calls = stubPlatform(({ path }) => {
    if (path === runnerPath + "/open")
      return ++opens === 1 ? unavailable() : ok({ ...cloudOpenRoute, strict_cloud: true });
    if (path === activationPath) return unavailable();
    if (path === runnerPath + "/close") return ok({});
    throw new Error(path);
  });
  const api = conveneApi(account.base);
  const stopped = new Map<string, number>();
  const refresh = () =>
    refreshRunnerConnections(
      [
        {
          runner_id: fallbackRunner,
          name: "QA",
          online: true,
          transport: "CLOUD",
          connection_id: null,
          client_version: null,
          last_seen_at: null,
        },
      ],
      new Map(),
      new Set(),
      (runner) => api.openStrictCloud(runner.runner_id, credential.access_token),
      () => {},
      stopped,
    );
  const pending = refresh();
  await vi.advanceTimersByTimeAsync(1_999);
  expect(opens).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  await pending;
  expect(await refresh()).toEqual(new Map([[fallbackRunner, 503]]));
  expect(calls.map((call) => call.path)).toEqual([
    runnerPath + "/open",
    runnerPath + "/open",
    activationPath,
    runnerPath + "/close",
  ]);
  expect(calls[1]).toMatchObject({
    body: { runner_id: fallbackRunner, transport: "CLOUD" },
    bearer: "Bearer " + credential.access_token,
  });
});

it("keeps denied computers stopped until a targeted reconnect earns a fresh grant", async () => {
  const other = "10000000-0000-4000-8000-000000000014";
  let restored = false;
  const requests = stubPlatform(({ path, body }) => {
    if (path === runnerPath)
      return ok(
        [fallbackRunner, other].map((runner_id) => ({
          runner_id,
          name: runner_id,
          online: true,
          transport: "CLOUD",
          connection_id: cloudSession,
          client_version: null,
          last_seen_at: null,
        })),
      );
    if (path === runnerPath + "/open") {
      if ((body as { runner_id: string }).runner_id === other)
        return new Response(null, { status: 401 });
      if (!restored) return new Response(null, { status: 403 });
      return ok({ ...cloudOpenRoute, strict_cloud: true });
    }
    if (path === activationPath) return Response.json({ access_token: "convene-mobile-session" });
    throw new Error(path);
  });
  const api = conveneApi(account.base);
  const denied = new Map<string, 401 | 403>();
  const refresh = async (retry?: string) =>
    refreshRunnerConnections(
      await api.list(credential.access_token),
      new Map(),
      new Set(),
      (runner) => api.openStrictCloud(runner.runner_id, credential.access_token),
      () => {},
      denied,
      retry,
    );
  const opens = () =>
    requests.filter(({ path }) => path === runnerPath + "/open").map(({ body }) => body);
  await refresh();
  expect(denied).toEqual(
    new Map([
      [fallbackRunner, 403],
      [other, 401],
    ]),
  );
  await refresh(fallbackRunner);
  expect(denied.get(fallbackRunner)).toBe(403);
  restored = true;
  await refresh();
  expect(opens()).toHaveLength(3);
  expect(await refresh(fallbackRunner)).toEqual(new Map([[other, 401]]));
  expect(denied).toEqual(new Map([[other, 401]]));
  expect(opens()).toHaveLength(4);
  expect(opens().at(-1)).toEqual({ runner_id: fallbackRunner, transport: "CLOUD" });
  expect(requests.at(-1)).toMatchObject({ path: activationPath, bearer: null });
});

it("requests a strict mobile lease and uses only the handoff for activation", async () => {
  const calls = stubPlatform(({ path }) => {
    if (path === runnerPath + "/open") return ok({ ...cloudOpenRoute, strict_cloud: true });
    if (path === activationPath) return Response.json({ access_token: "convene-mobile-session" });
    throw new Error(path);
  });
  const result = await conveneApi(account.base).openStrictCloud(
    fallbackRunner,
    credential.access_token,
  );
  expect(result.access_token).toBe("convene-mobile-session");
  expect(calls).toMatchObject([
    { body: { runner_id: fallbackRunner, transport: "CLOUD" }, bearer: "Bearer original-access" },
    { path: activationPath, body: { handoff: "handoff" }, bearer: null },
  ]);
});

it.each(["legacy", "platform", "heartbeat", "denied", "unavailable", "offline"] as const)(
  "never reopens through PLATFORM on strict %s",
  async (failure) => {
    const calls = stubPlatform(({ path }) => {
      if (path === runnerPath + "/open")
        return ok(
          failure === "platform"
            ? platformOpenRoute
            : failure === "legacy"
              ? cloudOpenRoute
              : { ...cloudOpenRoute, strict_cloud: true, no_heartbeat: failure !== "heartbeat" },
        );
      if (path === activationPath) {
        if (failure === "offline") throw new TypeError("Network request failed");
        return new Response(null, { status: failure === "denied" ? 403 : 503 });
      }
      if (path === runnerPath + "/close") return ok({});
      throw new Error(path);
    });
    await expect(
      conveneApi(account.base).openStrictCloud(fallbackRunner, credential.access_token),
    ).rejects.toThrow();
    expect(calls.map((call) => call.path)).toEqual([
      runnerPath + "/open",
      ...(["legacy", "platform", "heartbeat"].includes(failure) ? [] : [activationPath]),
      runnerPath + "/close",
    ]);
  },
);

it.each([502, 503, 504] as const)(
  "switches a %s CLOUD activation failure to one PLATFORM open after closing the session",
  async (status) => {
    let opens = 0;
    const calls = stubPlatform(({ path }) => {
      if (path === runnerPath + "/open") {
        opens += 1;
        return ok(opens === 1 ? cloudOpenRoute : platformOpenRoute);
      }
      if (path === activationPath) return new Response("Gateway error", { status });
      if (path === runnerPath + "/close") return ok({});
      throw new Error(path);
    });
    await expect(
      conveneApi(account.base).open(fallbackRunner, credential.access_token),
    ).resolves.toEqual({ ...platformOpenRoute, platformFallback: true });
    expect(calls.map(({ path, body }) => ({ path, body }))).toEqual([
      { path: runnerPath + "/open", body: { runner_id: fallbackRunner } },
      { path: activationPath, body: { handoff: "handoff" } },
      { path: runnerPath + "/close", body: { session_id: cloudSession } },
      { path: runnerPath + "/open", body: { runner_id: fallbackRunner, transport: "PLATFORM" } },
    ]);
  },
);

it("switches a CLOUD activation network failure to one PLATFORM open after closing the session", async () => {
  let opens = 0;
  const calls = stubPlatform(({ path }) => {
    if (path === runnerPath + "/open") {
      opens += 1;
      return ok(opens === 1 ? cloudOpenRoute : platformOpenRoute);
    }
    if (path === activationPath) throw new TypeError("Network request failed");
    if (path === runnerPath + "/close") return ok({});
    throw new Error(path);
  });
  await expect(
    conveneApi(account.base).open(fallbackRunner, credential.access_token),
  ).resolves.toEqual({ ...platformOpenRoute, platformFallback: true });
  expect(calls.map(({ path, body }) => ({ path, body }))).toEqual([
    { path: runnerPath + "/open", body: { runner_id: fallbackRunner } },
    { path: activationPath, body: { handoff: "handoff" } },
    { path: runnerPath + "/close", body: { session_id: cloudSession } },
    { path: runnerPath + "/open", body: { runner_id: fallbackRunner, transport: "PLATFORM" } },
  ]);
});

it("switches a CLOUD activation timeout to one PLATFORM open after closing the session", async () => {
  vi.useFakeTimers();
  let opens = 0;
  const calls: Array<{ path: string; body: unknown }> = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    calls.push({ path, body: init.body ? JSON.parse(String(init.body)) : null });
    if (path === runnerPath + "/open") {
      opens += 1;
      return Promise.resolve(ok(opens === 1 ? cloudOpenRoute : platformOpenRoute));
    }
    if (path === activationPath)
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      });
    if (path === runnerPath + "/close") return Promise.resolve(ok({}));
    throw new Error(path);
  });
  const assertion = expect(
    conveneApi(account.base).open(fallbackRunner, credential.access_token),
  ).resolves.toEqual({ ...platformOpenRoute, platformFallback: true });
  await vi.advanceTimersByTimeAsync(12_000);
  await assertion;
  expect(calls).toEqual([
    { path: runnerPath + "/open", body: { runner_id: fallbackRunner } },
    { path: activationPath, body: { handoff: "handoff" } },
    { path: runnerPath + "/close", body: { session_id: cloudSession } },
    { path: runnerPath + "/open", body: { runner_id: fallbackRunner, transport: "PLATFORM" } },
  ]);
});

it.each([401, 403, 500] as const)(
  "closes the failed CLOUD session without switching routes on activation HTTP %s",
  async (status) => {
    const calls = stubPlatform(({ path }) => {
      if (path === runnerPath + "/open") return ok(cloudOpenRoute);
      if (path === activationPath) return new Response("failure", { status });
      if (path === runnerPath + "/close") return ok({});
      throw new Error(path);
    });
    await expect(
      conveneApi(account.base).open(fallbackRunner, credential.access_token),
    ).rejects.toMatchObject({ _tag: "ConveneHttpError", status });
    expect(calls.map(({ path, body }) => ({ path, body }))).toEqual([
      { path: runnerPath + "/open", body: { runner_id: fallbackRunner } },
      { path: activationPath, body: { handoff: "handoff" } },
      { path: runnerPath + "/close", body: { session_id: cloudSession } },
    ]);
  },
);

it("closes the CLOUD session without switching on an invalid activation credential", async () => {
  const calls = stubPlatform(({ path }) => {
    if (path === runnerPath + "/open") return ok(cloudOpenRoute);
    if (path === activationPath) return ok({ access_token: "not-a-mobile-grant" });
    if (path === runnerPath + "/close") return ok({});
    throw new Error(path);
  });
  await expect(
    conveneApi(account.base).open(fallbackRunner, credential.access_token),
  ).rejects.toThrow("Convene returned an invalid relay credential");
  expect(calls.map(({ path, body }) => ({ path, body }))).toEqual([
    { path: runnerPath + "/open", body: { runner_id: fallbackRunner } },
    { path: activationPath, body: { handoff: "handoff" } },
    { path: runnerPath + "/close", body: { session_id: cloudSession } },
  ]);
});

function abortedBodyResponse(status: number) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.reject(new DOMException("Aborted", "AbortError")),
  } as unknown as Response;
}

it.each([401, 403, 500] as const)(
  "preserves HTTP %s when reading the error response body aborts",
  async (status) => {
    const calls = stubPlatform(({ path }) => {
      if (path === runnerPath + "/open") return ok(cloudOpenRoute);
      if (path === activationPath) return abortedBodyResponse(status);
      if (path === runnerPath + "/close") return ok({});
      throw new Error(path);
    });
    await expect(
      conveneApi(account.base).open(fallbackRunner, credential.access_token),
    ).rejects.toMatchObject({ _tag: "ConveneHttpError", status });
    expect(calls.map(({ path, body }) => ({ path, body }))).toEqual([
      { path: runnerPath + "/open", body: { runner_id: fallbackRunner } },
      { path: activationPath, body: { handoff: "handoff" } },
      { path: runnerPath + "/close", body: { session_id: cloudSession } },
    ]);
  },
);

it("still falls back when reading a successful activation response body aborts", async () => {
  let opens = 0;
  const calls = stubPlatform(({ path }) => {
    if (path === runnerPath + "/open") {
      opens += 1;
      return ok(opens === 1 ? cloudOpenRoute : platformOpenRoute);
    }
    if (path === activationPath) return abortedBodyResponse(200);
    if (path === runnerPath + "/close") return ok({});
    throw new Error(path);
  });
  await expect(
    conveneApi(account.base).open(fallbackRunner, credential.access_token),
  ).resolves.toEqual({ ...platformOpenRoute, platformFallback: true });
  expect(calls.map(({ path, body }) => ({ path, body }))).toEqual([
    { path: runnerPath + "/open", body: { runner_id: fallbackRunner } },
    { path: activationPath, body: { handoff: "handoff" } },
    { path: runnerPath + "/close", body: { session_id: cloudSession } },
    { path: runnerPath + "/open", body: { runner_id: fallbackRunner, transport: "PLATFORM" } },
  ]);
});

function oldPlatformTransportRejection() {
  return Response.json(
    {
      success: false,
      error: {
        code: "INVALID_PARAMS",
        message: "参数错误: Extra inputs are not permitted",
        detail: {
          field: "body/transport",
          errors: [{ field: "body/transport", message: "Extra inputs are not permitted" }],
        },
      },
    },
    { status: 400 },
  );
}

it("preserves the original activation error when an old platform rejects transport as an unknown field", async () => {
  let opens = 0;
  const calls = stubPlatform(({ path }) => {
    if (path === runnerPath + "/open") {
      opens += 1;
      return opens === 1 ? ok(cloudOpenRoute) : oldPlatformTransportRejection();
    }
    if (path === activationPath) return new Response("Gateway error", { status: 503 });
    if (path === runnerPath + "/close") return ok({});
    throw new Error(path);
  });
  await expect(
    conveneApi(account.base).open(fallbackRunner, credential.access_token),
  ).rejects.toMatchObject({ _tag: "ConveneHttpError", status: 503, message: "HTTP 503" });
  expect(opens).toBe(2);
  expect(calls.map(({ path, body }) => ({ path, body }))).toEqual([
    { path: runnerPath + "/open", body: { runner_id: fallbackRunner } },
    { path: activationPath, body: { handoff: "handoff" } },
    { path: runnerPath + "/close", body: { session_id: cloudSession } },
    { path: runnerPath + "/open", body: { runner_id: fallbackRunner, transport: "PLATFORM" } },
  ]);
});

it.each([
  [400, "INVALID_PARAMS", "参数错误: Input should be a valid UUID"],
  [403, "PERMISSION_DENIED", "无权访问该电脑"],
] as const)(
  "does not hide a real fallback %s %s error behind the activation error",
  async (status, code, message) => {
    let opens = 0;
    const calls = stubPlatform(({ path }) => {
      if (path === runnerPath + "/open") {
        opens += 1;
        return opens === 1
          ? ok(cloudOpenRoute)
          : Response.json({ success: false, error: { code, message } }, { status });
      }
      if (path === activationPath) return new Response("Gateway error", { status: 503 });
      if (path === runnerPath + "/close") return ok({});
      throw new Error(path);
    });
    await expect(
      conveneApi(account.base).open(fallbackRunner, credential.access_token),
    ).rejects.toMatchObject({ _tag: "ConveneHttpError", status, code, message });
    expect(opens).toBe(2);
    expect(calls.filter(({ path }) => path === runnerPath + "/open")).toHaveLength(2);
  },
);

it("does not retry the initial open when no temporary session was created", async () => {
  const calls = stubPlatform(({ path }) => {
    if (path === runnerPath + "/open") return new Response("busy", { status: 503 });
    throw new Error(path);
  });
  await expect(
    conveneApi(account.base).open(fallbackRunner, credential.access_token),
  ).rejects.toMatchObject({ _tag: "ConveneHttpError", status: 503 });
  expect(calls.map(({ path, body }) => ({ path, body }))).toEqual([
    { path: runnerPath + "/open", body: { runner_id: fallbackRunner } },
  ]);
});

it("keeps the initial open compatible with old platforms that reject unknown fields", async () => {
  const calls = stubPlatform(({ path }) => {
    if (path === runnerPath + "/open") return ok(platformOpenRoute);
    throw new Error(path);
  });
  await expect(
    conveneApi(account.base).open(fallbackRunner, credential.access_token),
  ).resolves.toEqual(platformOpenRoute);
  expect(calls.map(({ path, body }) => ({ path, body }))).toEqual([
    { path: runnerPath + "/open", body: { runner_id: fallbackRunner } },
  ]);
});

it("rejects an invalid PLATFORM fallback without retrying or activating it", async () => {
  let opens = 0;
  let activations = 0;
  const calls = stubPlatform(({ path }) => {
    if (path === runnerPath + "/open") {
      opens += 1;
      if (opens === 1) return ok(cloudOpenRoute);
      if (opens === 2)
        return ok({
          ...platformOpenRoute,
          transport: "CLOUD",
          activation_url: platformSessionBase + "_session/mobile",
          activation_token: "handoff",
          access_token: undefined,
        });
      throw new Error("unexpected loop");
    }
    if (path === activationPath) {
      activations += 1;
      return new Response("Gateway error", { status: 503 });
    }
    if (path === runnerPath + "/close") return ok({});
    throw new Error(path);
  });
  await expect(
    conveneApi(account.base).open(fallbackRunner, credential.access_token),
  ).rejects.toThrow("Convene returned an invalid relay credential");
  expect(opens).toBe(2);
  expect(activations).toBe(1);
  expect(calls.filter(({ path }) => path === runnerPath + "/open")).toHaveLength(2);
  expect(calls.filter(({ path }) => path === runnerPath + "/close")).toEqual([
    expect.objectContaining({ body: { session_id: cloudSession } }),
    expect.objectContaining({ body: { session_id: platformSession } }),
  ]);
});

it("does not retry when the PLATFORM fallback itself fails", async () => {
  let opens = 0;
  const calls = stubPlatform(({ path }) => {
    if (path === runnerPath + "/open") {
      opens += 1;
      return opens === 1 ? ok(cloudOpenRoute) : new Response("busy", { status: 503 });
    }
    if (path === activationPath) return new Response("Gateway error", { status: 503 });
    if (path === runnerPath + "/close") return ok({});
    throw new Error(path);
  });
  await expect(
    conveneApi(account.base).open(fallbackRunner, credential.access_token),
  ).rejects.toMatchObject({ _tag: "ConveneHttpError", status: 503 });
  expect(opens).toBe(2);
  expect(calls.map(({ path, body }) => ({ path, body }))).toEqual([
    { path: runnerPath + "/open", body: { runner_id: fallbackRunner } },
    { path: activationPath, body: { handoff: "handoff" } },
    { path: runnerPath + "/close", body: { session_id: cloudSession } },
    { path: runnerPath + "/open", body: { runner_id: fallbackRunner, transport: "PLATFORM" } },
  ]);
});

it("distinguishes transport failures from an expired grant and unclassified errors", async () => {
  expect(connectionFailure(new TypeError("Network request failed"))).toBe("network");
  expect(connectionFailure(new DOMException("Aborted", "AbortError"))).toBe("network");
  expect(connectionFailure(new TypeError("Invalid response"))).toBe("unavailable");
  expect(connectionFailure(new Error("offline"))).toBe("unavailable");
  const auth = createConveneAccess(
    () => account,
    () => 0,
  );
  stubPlatform(() => {
    throw new Error("fetch failed: The operation was aborted.");
  });
  await expect(auth.listRunners(account, 0).catch(connectionFailure)).resolves.toBe("network");
  stubPlatform(() => new Response("not JSON"));
  await expect(auth.listRunners(account, 0).catch(connectionFailure)).resolves.toBe("unavailable");
  stubPlatform(() =>
    Response.json({ message: "fetch failed: upstream unavailable" }, { status: 401 }),
  );
  await expect(auth.listRunners(account, 0).catch(connectionFailure)).resolves.toBe("revoked");
  await expect(fetchConvene(account.base).catch(connectionFailure)).resolves.toBe("unavailable");
});

it("keeps the HTTP status and available error fields when a code is absent", async () => {
  stubPlatform(() => Response.json({ message: "Access denied" }, { status: 403 }));
  await expect(fetchConvene(account.base)).rejects.toMatchObject({
    _tag: "ConveneHttpError",
    status: 403,
    message: "Access denied",
  });
});

it("keeps the platform consent code when the error message is not text", async () => {
  const code = "MOBILE_PLATFORM_CONSENT_REQUIRED";
  stubPlatform(() =>
    Response.json({ error: { code, message: {} }, message: "Approval required" }, { status: 403 }),
  );
  await expect(fetchConvene(account.base)).rejects.toMatchObject({
    _tag: "ConveneHttpError",
    status: 403,
    code,
    message: "Approval required",
  });
});

it("uses one mobile refresh when cold-start computer and inbox reads overlap", async () => {
  const firstRefresh = Promise.withResolvers<void>();
  const refreshResponse = Promise.withResolvers<void>();
  const requests = stubPlatform(async ({ path }) => {
    if (path === refreshPath) {
      firstRefresh.resolve();
      await refreshResponse.promise;
      return ok(credential);
    }
    if (path === runnerPath) return ok([]);
    if (path === summaryPath) return ok(inbox);
    throw new Error(path);
  });
  const auth = createConveneAccess(
    () => account,
    () => 0,
  );
  const computers = auth.listRunners(account, 0);
  await firstRefresh.promise;
  const messages = readSummary(auth);
  refreshResponse.resolve();
  await expect(messages).resolves.toEqual(inbox);
  await computers;

  expect(requests.filter(({ path }) => path === refreshPath)).toEqual([
    expect.objectContaining({
      body: { device_id: account.identity.device_id, refresh_token: account.refreshToken },
    }),
  ]);
  expect(
    requests
      .filter(({ bearer }) => bearer === `Bearer ${credential.access_token}`)
      .map(({ path }) => path)
      .sort(),
  ).toEqual([summaryPath, runnerPath]);
});

function unauthorized() {
  return Response.json(
    { success: false, error: { code: "AUTH_INVALID_CREDENTIALS", message: "Authorization ended" } },
    { status: 401 },
  );
}

it("reports a revoked grant when both reads are waiting on its refresh", async () => {
  const started = Promise.withResolvers<void>();
  const response = Promise.withResolvers<void>();
  const requests = stubPlatform(async ({ path }) => {
    if (path !== refreshPath) throw new Error(path);
    started.resolve();
    await response.promise;
    return unauthorized();
  });
  const auth = createConveneAccess(
    () => account,
    () => 0,
  );
  const computers = auth.listRunners(account, 0);
  await started.promise;
  const messages = readSummary(auth);
  response.resolve();
  await Promise.all([
    expect(computers).rejects.toMatchObject({ _tag: "AuthorizationEnded" }),
    expect(messages).rejects.toMatchObject({ status: 401 }),
  ]);
  expect(requests.map(({ path }) => path)).toEqual([refreshPath]);
});

it("uses the new credential for a late rejection of a token already replaced by the inbox", async () => {
  const rejectedRunner = Promise.withResolvers<void>();
  const runnerResponse = Promise.withResolvers<Response>();
  const fresh = { ...credential, access_token: "fresh-access" };
  let denyOld = false;
  const requests = stubPlatform(({ path, bearer }) => {
    if (path === refreshPath) return ok(denyOld ? fresh : credential);
    if (path === runnerPath) {
      if (!denyOld || bearer === `Bearer ${fresh.access_token}`) return ok([]);
      rejectedRunner.resolve();
      return runnerResponse.promise;
    }
    if (path === summaryPath) {
      return bearer === `Bearer ${fresh.access_token}` ? ok(inbox) : unauthorized();
    }
    throw new Error(path);
  });
  const auth = createConveneAccess(
    () => account,
    () => 0,
  );
  await auth.listRunners(account, 0);
  denyOld = true;
  const computers = auth.listRunners(account, 0);
  await rejectedRunner.promise;
  const messages = await readSummary(auth);
  runnerResponse.resolve(new Response(null, { status: 401 }));
  await computers;

  expect(messages).toEqual(inbox);
  expect(requests.filter(({ path }) => path === refreshPath)).toHaveLength(2);
  expect(
    requests
      .filter(({ bearer }) => bearer === `Bearer ${fresh.access_token}`)
      .map(({ path }) => path),
  ).toEqual([summaryPath, runnerPath]);
});

it("discards a late refresh when switching to an account with the same device ID", async () => {
  const switched: SavedConveneAccount = {
    ...account,
    base: "https://other-convene.example",
    identity: { ...account.identity, user_id: "another-owner", username: "another-owner" },
    refreshToken: "new-refresh",
  };
  const switchedAccess: ConveneAccess = {
    ...credential,
    ...switched.identity,
    access_token: "new-account-access",
    expires_at: "2026-12-13T01:15:00Z",
  };
  const heldStarted = Promise.withResolvers<void>();
  const heldResponse = Promise.withResolvers<void>();
  let active = account;
  let epoch = 0;
  const auth = createConveneAccess(
    () => active,
    () => epoch,
  );
  const requests = stubPlatform(async ({ origin, path }) => {
    if (path !== refreshPath) throw new Error(path);
    if (origin === switched.base) return ok(switchedAccess);
    heldStarted.resolve();
    await heldResponse.promise;
    return ok(credential);
  });
  const oldRead = vi.fn();
  const lateRead = auth
    .withConvenePlatformAccess(account, oldRead)
    .catch((error: unknown) => error);
  await heldStarted.promise;

  active = switched;
  epoch++;
  await auth.withConvenePlatformAccess(switched, async () => undefined);
  heldResponse.resolve();
  await expect(lateRead).resolves.toMatchObject({ status: 401 });

  await expect(auth.withConvenePlatformAccess(account, oldRead)).rejects.toMatchObject({
    status: 401,
  });
  expect(oldRead).not.toHaveBeenCalled();
  const newRead = vi.fn(async (_base: string, token: string) => token);
  await expect(auth.withConvenePlatformAccess(switched, newRead)).resolves.toBe(
    switchedAccess.access_token,
  );
  expect(newRead).toHaveBeenCalledExactlyOnceWith(switched.base, switchedAccess.access_token);
  expect(requests.filter(({ path }) => path === refreshPath)).toHaveLength(2);
});

const pushPath = "/api/v1/mobile/push";

it("reads only the authorized phone's push status and preserves unknown delivery", async () => {
  const accepted = {
    provider: "timpush",
    binding: "bound",
    disabled_kinds: ["task_completed"],
    provider_configured: true,
    last_registration_at: now,
    last_delivery: { status: "accepted", at: now },
  };
  const unbound = {
    provider: null,
    binding: "unbound",
    disabled_kinds: [],
    provider_configured: null,
    last_registration_at: null,
    last_delivery: { status: "unknown", at: null },
  };
  let response: () => Response | Promise<Response> = () => ok(accepted);
  const requests = stubPlatform(({ path }) => (path === refreshPath ? ok(credential) : response()));
  let authorized = account;
  const auth = createConveneAccess(
    () => authorized,
    () => 0,
  );
  const read = () => auth.withConvenePlatformAccess(account, readConvenePushStatus);
  await expect(read()).resolves.toEqual(accepted);
  expect(requests.at(-1)).toEqual({
    path: `${pushPath}/status`,
    origin: account.base,
    body: null,
    bearer: "Bearer original-access",
  });
  response = () => ok(unbound);
  await expect(read()).resolves.toEqual(unbound);
  response = () => new Response(null, { status: 503 });
  await expect(read()).rejects.toMatchObject({ status: 503 });
  response = () => ok(accepted);
  await expect(read()).resolves.toEqual(accepted);
  response = () => new Response(null, { status: 404 });
  await expect(read()).rejects.toMatchObject({ status: 404 });
  const pendingResponse = Promise.withResolvers<Response>();
  const requested = Promise.withResolvers<void>();
  response = () => {
    requested.resolve();
    return pendingResponse.promise;
  };
  const staleResult = expect(read()).rejects.toMatchObject({ status: 401 });
  await requested.promise;
  authorized = { ...account, identity: { ...account.identity, device_id: "new-phone" } };
  pendingResponse.resolve(ok(accepted));
  await staleResult;
  const count = requests.length;
  await expect(read()).rejects.toMatchObject({ status: 401 });
  expect(requests).toHaveLength(count);
});

function phone(
  provider: "apns" | "timpush",
  registrationId: (channel: string, manual: boolean, token?: string) => Promise<string | null>,
) {
  let device: SavedConveneAccount | null = account;
  const auth = createConveneAccess(
    () => device ?? undefined,
    () => 0,
  );
  const unregister = vi.fn(async () => {});
  const { syncConvenePush, pushPreferences } = createConvenePushBinding({
    provider,
    currentConveneAccount: async () => device,
    setConvenePushDisabled: async (current, pushDisabled) => {
      device = { ...current, pushDisabled };
    },
    withConvenePlatformAccess: auth.withConvenePlatformAccess,
    registrationId,
    unregister,
  });
  return {
    syncConvenePush,
    pushPreferences,
    unregister,
    get device() {
      return device;
    },
    signOut() {
      device = null;
    },
  };
}

it("requires a choice for unconfigured Android phones and scopes explicit choices to the account", () => {
  const fresh = { installation: "installation" };
  const owner = "owner-phone";
  const changed = "other-account-phone";
  const builtIn = { ...fresh, account: owner, generation: "generation" };
  const timPush = { ...fresh, vendorAccount: owner };
  expect(describeConvenePushSelection(fresh, owner, true, false)).toMatchObject({
    selected: false,
    needsSetup: true,
  });
  expect(describeConvenePushSelection(builtIn, owner, true, false)).toMatchObject({
    selected: true,
    needsSetup: false,
  });
  expect(describeConvenePushSelection(timPush, owner, true, false)).toMatchObject({
    selected: false,
    needsSetup: false,
  });
  for (const selection of [builtIn, timPush]) {
    expect(describeConvenePushSelection(selection, changed, true, false)).toMatchObject({
      selected: false,
      needsSetup: true,
    });
  }
  expect(describeConvenePushSelection(fresh, owner, true, true).needsSetup).toBe(false);
  expect(describeConvenePushSelection(fresh, owner, false, false).needsSetup).toBe(false);
});

it("keeps failed built-in setup actionable while a pending stop retains its selected channel", () => {
  const selection = { installation: "installation", account: "owner-phone" };
  expect(
    describeConvenePushSelection({ ...selection, pending: "bind" }, "owner-phone", true, false),
  ).toMatchObject({ selected: true, needsSetup: true });
  expect(
    describeConvenePushSelection(
      { ...selection, pending: "clear", generation: "generation" },
      "owner-phone",
      true,
      false,
    ),
  ).toMatchObject({ selected: true, needsSetup: false });
});

it("reads and replaces only this phone's notification exclusions without changing the binding", async () => {
  const path = pushPath + "/preferences";
  const requests = stubPlatform((request) => {
    if (request.path === refreshPath) return ok(credential);
    if (request.path !== path) throw new Error(request.path);
    return ok(request.body ?? { disabled_kinds: ["issue_mentioned", "future_kind"] });
  });
  const push = phone("timpush", async () => "unused");
  const initial = await push.pushPreferences(account);
  expect(initial).toEqual({ disabled_kinds: ["issue_mentioned", "future_kind"] });
  const saved = await push.pushPreferences(account, {
    disabled: initial.disabled_kinds,
    kind: "user_input_required",
  });
  expect(saved).toEqual({
    disabled_kinds: ["issue_mentioned", "future_kind", "user_input_required"],
  });
  expect(
    await push.pushPreferences(account, { disabled: ["task_completed"], kind: "task_completed" }),
  ).toEqual({ disabled_kinds: [] });
  expect(requests.slice(1)).toEqual(
    [null, saved, { disabled_kinds: [] }].map((body) => ({
      path,
      body,
      origin: account.base,
      bearer: "Bearer original-access",
    })),
  );
  expect(push.device?.pushDisabled).toBeUndefined();
});

it("toggles each issue notification without changing the other exclusions", async () => {
  const path = pushPath + "/preferences";
  stubPlatform((request) => {
    if (request.path === refreshPath) return ok(credential);
    if (request.path !== path) throw new Error(request.path);
    return ok(request.body);
  });
  const push = phone("apns", async () => "unused");
  const kinds = ["issue_commented", "issue_status_changed", "issue_assigned"] as const;
  for (const kind of kinds) {
    const disabled = ["future_kind", ...kinds.filter((other) => other !== kind)];
    const off = await push.pushPreferences(account, { disabled, kind });
    expect(off.disabled_kinds).toEqual([...disabled, kind]);
    const on = await push.pushPreferences(account, { disabled: off.disabled_kinds, kind });
    expect(on.disabled_kinds).toEqual(disabled);
  }
});

it("detects lock screen support and keeps unknown categories when changing the detail", async () => {
  const path = pushPath + "/preferences";
  const requests = stubPlatform((request) => {
    if (request.path === refreshPath) return ok(credential);
    if (request.path !== path) throw new Error(request.path);
    return ok(request.body ?? { disabled_kinds: ["future_kind"], lock_screen_detail: "hidden" });
  });
  const push = phone("timpush", async () => "unused");
  const initial = await push.pushPreferences(account);
  expect(initial.lock_screen_detail).toBe("hidden");
  const saved = await push.pushPreferences(account, {
    disabled: initial.disabled_kinds,
    lockScreenDetail: "title_and_project",
  });
  expect(saved).toEqual({
    disabled_kinds: ["future_kind"],
    lock_screen_detail: "title_and_project",
  });
  expect(requests.at(-1)?.body).toEqual(saved);
});

it("rejects unavailable or malformed preferences and never writes under a stale grant", async () => {
  let reply = new Response("", { status: 404 });
  const requests = stubPlatform(({ path }) => (path === refreshPath ? ok(credential) : reply));
  const push = phone("apns", async () => "unused");
  await expect(push.pushPreferences(account)).rejects.toMatchObject({ status: 404 });
  reply = ok({ message: "old response" });
  await expect(push.pushPreferences(account)).rejects.toThrow();
  const change = { disabled: [], kind: "approval_required" } as const;
  reply = new Response("", { status: 503 });
  await expect(push.pushPreferences(account, change)).rejects.toMatchObject({ status: 503 });
  await expect(
    push.pushPreferences({ ...account, refreshToken: "another" }, change),
  ).rejects.toThrow();
  push.signOut();
  await expect(push.pushPreferences(account, change)).rejects.toThrow();
  expect(requests.filter((r) => r.path !== refreshPath && r.body)).toHaveLength(1);
});

it("retries TIMPush after a failed bind and keeps a manual unbind across foreground refresh", async () => {
  let offline = true;
  const requests = stubPlatform(({ path }) => {
    if (path === refreshPath) return ok(credential);
    if (path !== pushPath) throw new Error(path);
    if (offline) return new Response(null, { status: 503 });
    return ok({ message: "ok" });
  });
  const push = phone("timpush", async () => "tim-id");
  const device = account;
  await expect(push.syncConvenePush(device, "channel")).rejects.toMatchObject({ status: 503 });
  offline = false;
  await push.syncConvenePush(device, "channel");
  await push.syncConvenePush(device, "channel");
  await push.syncConvenePush(device, "channel", "unregister");
  await push.syncConvenePush(device, "channel");
  expect(push.unregister).toHaveBeenCalledWith(true);
  expect(push.device?.pushDisabled).toBe(true);
  const binding = {
    path: pushPath,
    origin: account.base,
    bearer: "Bearer original-access",
    body: { provider: "timpush", registration_id: "tim-id" },
  };
  expect(requests.filter(({ path }) => path === pushPath)).toEqual([
    binding,
    binding,
    { ...binding, body: { provider: null, registration_id: null } },
  ]);
  offline = true;
  await expect(push.syncConvenePush(device, "channel", "register")).rejects.toMatchObject({
    status: 503,
  });
  expect(push.device?.pushDisabled).toBe(true);
  offline = false;
  await push.syncConvenePush(device, "channel", "register");
  expect(push.device?.pushDisabled).toBe(false);
  expect(requests.at(-1)).toEqual(binding);
});

it("updates APNs on rotation and removes the binding when permission is withdrawn", async () => {
  const requests = stubPlatform(({ path }) =>
    path === refreshPath ? ok(credential) : ok({ message: "ok" }),
  );
  let denied = false;
  const device = account;
  const push = phone("apns", async (_channel, _manual, token) =>
    denied ? null : (token ?? "apns-id"),
  );
  await push.syncConvenePush(device, "channel");
  await push.syncConvenePush(device, "channel", "auto", "rotated");
  denied = true;
  await push.syncConvenePush(device, "channel");

  expect(requests.filter(({ path }) => path === pushPath).map(({ body }) => body)).toEqual([
    { provider: "apns", registration_id: "apns-id" },
    { provider: "apns", registration_id: "rotated" },
    { provider: null, registration_id: null },
  ]);
});

it("rejects a registration that returns after sign-out", async () => {
  const requests = stubPlatform(({ path }) => {
    if (path === "/api/v1/mobile/logout") return ok({});
    throw new Error(path);
  });
  const started = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<string>();
  const push = phone("timpush", () => {
    started.resolve();
    return pending.promise;
  });
  const result = push.syncConvenePush(account, "channel");
  await started.promise;
  push.signOut();
  pending.resolve("stale-id");
  await expect(result).rejects.toMatchObject({ status: 401 });
  expect(requests.map(({ path }) => path)).toEqual([]);
});

it("routes TIMPush Ext and native APNs only to this device's runner or exact issue comment", async () => {
  const thread = { device_id: "phone", runner_id: "computer", thread_id: "session" };
  const resource_uri = "convene://issues/owner/project/module/47/comments/103";
  const accountKey = JSON.stringify([account.base, "owner", "phone"]);
  const handoff = {
    name: "ConveneHandoff",
    params: { platform: account.base, runnerId: "computer", threadId: "session", accountKey },
  };
  for (const kind of ["approval_required", "user_input_required", "task_completed"]) {
    expect(convenePushTarget(account, { ...thread, kind })).toEqual(handoff);
    expect(convenePushTarget({ ...account, pushDisabled: true }, { ...thread, kind })).toBeNull();
    expect(convenePushTarget(null, { ...thread, kind })).toBeNull();
    expect(convenePushTarget(account, { ...thread, kind, device_id: "old-phone" })).toBeNull();
  }
  const issueUri = "convene://issues/owner/project/module/47";
  for (const [kind, resourceUri] of [
    ["issue_mentioned", resource_uri],
    ["issue_commented", resource_uri],
    ["issue_status_changed", issueUri],
    ["issue_assigned", issueUri],
  ] as const) {
    const issue = { device_id: "phone", kind, resource_uri: resourceUri, activity_id: "event" };
    expect(convenePushTarget(account, issue)).toEqual({
      name: "ConveneIssue",
      params: { accountKey, resourceUri, mentionActivityId: "event" },
    });
    expect(convenePushTarget(account, { ...issue, device_id: "old-phone" })).toBeNull();
    expect(
      convenePushTarget(account, { ...issue, resource_uri: "https://external.example/issues/1" }),
    ).toBeNull();
    expect(convenePushTarget({ ...account, platformData: false }, issue)).toBeNull();
    expect(convenePushTarget({ ...account, pushDisabled: true }, issue)).toBeNull();
    expect(convenePushTarget(null, issue)).toBeNull();
  }
  expect(
    convenePushTarget(account, { device_id: "phone", kind: "issue_mentioned", resource_uri }),
  ).toEqual({
    name: "ConveneIssue",
    params: { accountKey, resourceUri: resource_uri },
  });
});

it("pages through the original snapshot but marks through the displayed count and accepts the surviving page", async () => {
  const calls = stubPlatform(({ path }) => {
    if (path === refreshPath) return ok(credential);
    if (path === "/api/v1/inbox/list") return ok({ page: 1, total_pages: 1, items: [] });
    if (path === "/api/v1/inbox/read-all") return ok({});
    throw new Error(path);
  });
  const auth = createConveneAccess(
    () => account,
    () => 0,
  );
  const api = createConvenePlatformApi(account, auth.withConvenePlatformAccess);
  const first = await api.messages("unread", { page: 1, through: null }, inbox);
  const next = { unread_count: 4, server_time: "2026-12-13T00:01:00Z" };
  const page = await api.messages("unread", { page: 2, through: first.through }, next);
  expect(calls.at(-1)?.body).toMatchObject({
    through: now,
    page: 2,
    unread_only: true,
    read_only: false,
  });
  expect(page.messages.page).toBe(1);
  await api.markAllRead(next);
  expect(calls.at(-1)?.body).toEqual({ through: next.server_time });
  await api.messages("read", { page: 1, through: null }, next);
  expect(calls.at(-1)?.body).toMatchObject({
    through: next.server_time,
    page: 1,
    unread_only: false,
    read_only: true,
  });
});

it("marks both inbox sources through one cutoff and surfaces partial failure for retry", async () => {
  let fail = true;
  const calls = stubPlatform(({ path }) => {
    if (path === refreshPath) return ok(credential);
    if (path === "/api/v1/inbox/read-all") return ok({});
    if (path === "/api/v1/inbox/issue/read-all") {
      if (fail) throw new Error("agent write failed");
      return ok({});
    }
    throw new Error(path);
  });
  const auth = createConveneAccess(
    () => account,
    () => 0,
  );
  const api = createConvenePlatformApi(account, auth.withConvenePlatformAccess);
  const mixed = { ...inbox, unread_agent_issue_count: 8 };
  const retryable = api.startMarkAllRead(mixed);
  await expect(retryable()).rejects.toThrow("agent write failed");
  expect(calls.slice(-2)).toMatchObject([
    { path: "/api/v1/inbox/read-all", body: { through: now } },
    { path: "/api/v1/inbox/issue/read-all", body: { through: now, source_group: "AGENT" } },
  ]);
  fail = false;
  const before = calls.length;
  await retryable();
  expect(calls.slice(before)).toMatchObject([
    { path: "/api/v1/inbox/issue/read-all", body: { through: now, source_group: "AGENT" } },
  ]);
  const beforeAgentOnly = calls.length;
  await api.markAllRead({ ...mixed, unread_count: 0 });
  expect(calls.slice(beforeAgentOnly)).toMatchObject([
    { path: "/api/v1/inbox/issue/read-all", body: { through: now, source_group: "AGENT" } },
  ]);
});

it("keeps announcements distinct from issue reads and requests the linked comment directly", async () => {
  const calls = stubPlatform(({ path }) => (path === refreshPath ? ok(credential) : ok({})));
  const auth = createConveneAccess(
    () => account,
    () => 0,
  );
  const api = createConvenePlatformApi(account, auth.withConvenePlatformAccess);
  const announcement = {
    title: "Release",
    slug: "release",
    kind: "notice",
    attention_at: now,
    unread: true,
    summary: "Notes",
    href: "/announcements/posts/release/",
  } as const;
  expect(inboxTarget(announcement, "key")).toEqual({
    name: "ConveneAnnouncement",
    params: { accountKey: "key", slug: "release", title: "Release" },
  });
  expect(inboxTarget({ ...announcement, href: "https://example.com" }, "key")).toBeNull();
  await api.markRead(announcement);
  expect(calls.at(-1)).toMatchObject({
    path: "/api/v1/inbox/read",
    body: { slug: "release", attention_at: now },
  });
  const localTime = new Date(2026, 11, 12, 23, 46);
  vi.setSystemTime(localTime);
  expect(formatConveneInboxTimestamp(localTime.toISOString(), "zh-CN", "昨天")).toBe("23:46");
  for (const number of [22, 23]) {
    const issue: ConveneMobileMessage = {
      kind: "issue",
      title: "Same issue",
      number: 3,
      activity_id: String(number),
      event: "COMMENT_CREATED",
      actor_name: "Same author",
      attention_at: now,
      unread: true,
      resource_uri: `convene://issues/owner/project/module/3/comments/${number}`,
    };
    const target = inboxTarget(issue, "key");
    if (target?.name !== "ConveneIssue") throw new Error("Expected an issue");
    const { issue: locator, comment } = parseConveneMobileIssueUri(target.params.resourceUri)!;
    expect(comment).toBe(number);
    await api.comment(locator, comment!);
    expect(calls.at(-1)).toMatchObject({
      path: "/api/v1/issues/comments/get",
      body: { module_path: "owner/project/module", number: 3, comment_number: number },
    });
    await api.markRead(issue);
    expect(calls.at(-1)).toMatchObject({
      path: "/api/v1/inbox/issue/read",
      body: { activity_id: String(number) },
    });
  }
});

// TIMPush Ext samples captured from the platform's delivery serializer. The
// comment author removed the mention and then mentioned the same user again.
const mentions = [
  '{"kind":"issue_mentioned","device_id":"b7ca6c50-a951-4a78-b1fc-6ed8e901db74","activity_id":"847a13a9-61a4-4463-9d45-39a26bdf30ce","resource_uri":"convene://issues/testuser_3d17e5db/test-project-d1a91019/test-module-a6993f8b/1"}',
  '{"kind":"issue_mentioned","device_id":"b7ca6c50-a951-4a78-b1fc-6ed8e901db74","activity_id":"de7b8104-939e-4a2c-a1c3-3c6c17ff460b","resource_uri":"convene://issues/testuser_3d17e5db/test-project-d1a91019/test-module-a6993f8b/1/comments/1"}',
  '{"kind":"issue_mentioned","device_id":"b7ca6c50-a951-4a78-b1fc-6ed8e901db74","activity_id":"6a54cdce-055d-474e-a1d3-8fe79208f91e","resource_uri":"convene://issues/testuser_3d17e5db/test-project-d1a91019/test-module-a6993f8b/1/comments/1"}',
].map(
  (value) =>
    JSON.parse(value) as {
      device_id: string;
      activity_id: string;
      resource_uri: string;
      kind: string;
    },
);

it("consumes only the exact push after successful location and updates the badge once", async () => {
  const [issue, earlier, latest] = mentions;
  if (!issue || !earlier || !latest) throw new Error("Missing platform samples");
  expect(earlier.resource_uri).toBe(latest.resource_uri);
  expect(earlier.activity_id).not.toBe(latest.activity_id);
  const phone = { ...account, identity: { ...account.identity, device_id: latest.device_id } };
  const target = convenePushTarget(phone, latest);
  if (target?.name !== "ConveneIssue") throw new Error("Expected issue notification");
  expect(target.params.mentionActivityId).toBe(latest.activity_id);
  const unread = new Set(mentions.map((item) => item.activity_id));
  const calls = stubPlatform(({ path, body }) => {
    if (path === refreshPath) return ok({ ...credential, ...phone.identity });
    if (path === "/api/v1/inbox/issue/read") {
      unread.delete((body as { activity_id: string }).activity_id);
      return ok({});
    }
    throw new Error(path);
  });
  const auth = createConveneAccess(
    () => phone,
    () => 0,
  );
  const api = createConvenePlatformApi(phone, auth.withConvenePlatformAccess);
  const store = createConveneInboxSummary(async () => ({ ...inbox, unread_count: unread.size }));
  store.setAccount(phone);
  await store.refresh();
  const consume = (resolved: string | undefined) =>
    store.readMention(phone, target.params, resolved, api.markIssueRead);
  const { mentionActivityId: _activityId, ...legacy } = target.params;
  await store.readMention(phone, legacy, latest.resource_uri, api.markIssueRead);
  await consume(undefined);
  await consume(issue.resource_uri);
  expect(calls).toHaveLength(0);
  await Promise.all([consume(latest.resource_uri), consume(latest.resource_uri)]);
  await consume(latest.resource_uri);
  expect(calls.filter(({ path }) => path === "/api/v1/inbox/issue/read")).toHaveLength(1);
  expect(unread).toEqual(new Set([issue.activity_id, earlier.activity_id]));
  expect(store.badge()).toBe("2");
  const writing = Promise.withResolvers<void>();
  const waiting = store.readMention(
    phone,
    { ...target.params, mentionActivityId: earlier.activity_id },
    earlier.resource_uri,
    () => writing.promise,
  );
  store.setAccount(account);
  writing.resolve();
  await waiting;
  await store.readMention(
    phone,
    { ...target.params, mentionActivityId: earlier.activity_id },
    earlier.resource_uri,
    api.markIssueRead,
  );
  expect(unread.size).toBe(2);
  expect(store.badge()).toBeUndefined();
});

it("uses distinct Centrifugo binding operations and generation-scoped deletion", async () => {
  const device = "00000000-0000-4000-8000-000000000001";
  const generation = "00000000-0000-4000-8000-000000000002";
  const installation = "00000000-0000-4000-8000-000000000003";
  const response = {
    device_id: device,
    binding_generation: generation,
    url: "wss://push.example/connection/websocket",
    credential: "receive-only",
    expires_at: "2026-12-13T00:15:00.000Z",
  };
  const fetch = vi.fn((_url: string, init: RequestInit) =>
    Promise.resolve(init.method === "DELETE" ? ok({ message: "Cleared" }) : ok(response)),
  );
  vi.stubGlobal("fetch", fetch);
  const token = credential.access_token;
  for (const operation of [
    {},
    { expected_generation: generation },
    { replace_generation: generation },
  ]) {
    const request = { installation_id: installation, ...operation };
    await expect(bindCentrifugo(account.base, token, request)).resolves.toEqual(response);
    expect(fetch).toHaveBeenLastCalledWith(
      account.base + pushPath + "/centrifugo/binding",
      expect.objectContaining({ method: "POST", body: JSON.stringify(request) }),
    );
  }
  await clearCentrifugo(account.base, token, generation);
  expect(fetch).toHaveBeenLastCalledWith(
    account.base + pushPath + "/centrifugo/binding?generation=" + generation,
    expect.objectContaining({
      method: "DELETE",
      headers: expect.objectContaining({ Authorization: "Bearer original-access" }),
    }),
  );
});
