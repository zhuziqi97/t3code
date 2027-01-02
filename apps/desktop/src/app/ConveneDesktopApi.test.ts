import {
  findAuthorization,
  permitRenewal,
  permitTimer,
  grantRequest,
  updateDirectory,
} from "@t3tools/client-runtime/convene-preauth";
import { installationSigner, verifySignature } from "@t3tools/shared/convenePreauth";
import * as DateTime from "effect/DateTime";
import * as Base64Url from "effect/encoding/Base64Url";
import { expect, it, vi } from "vite-plus/test";
import { conveneDesktopApi } from "./ConveneDesktopApi.ts";

it("distinguishes revoked desktop credentials from an intermediary or permission denial", async () => {
  const account = {
    base: "https://qa.invalid",
    deviceId: "be03eac9-150e-4d78-99ad-02906fd650fd",
    username: "Owner",
    displayName: null,
    refreshToken: "refresh",
  };
  const api = conveneDesktopApi(account.base);
  const failure = { success: false, error: { code: "AUTH_INVALID_CREDENTIALS" } };
  using _responses = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("unexpected request"))
    .mockResolvedValueOnce(new Response("Unauthorized", { status: 401 }))
    .mockResolvedValueOnce(Response.json(failure, { status: 403 }))
    .mockResolvedValueOnce(Response.json(failure, { status: 401 }));
  await expect(api.refresh(account)).rejects.toMatchObject({ invalidCredentials: false });
  await expect(api.refresh(account)).rejects.toMatchObject({ invalidCredentials: false });
  await expect(api.refresh(account)).rejects.toMatchObject({ invalidCredentials: true });
});

it("reports a failed session open without activating or retrying", async () => {
  const api = conveneDesktopApi("https://qa.invalid");
  using requests = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response("private upstream details", { status: 503 }));
  await expect(api.open("runner", "token")).rejects.toMatchObject({
    status: 503,
    unavailableAt: "open",
  });
  expect(requests).toHaveBeenCalledOnce();
});

it.each([
  { hint: 2, delay: 2_000, cancel: true },
  { hint: 2, delay: 2_000, cancel: false },
  { hint: undefined, delay: 5_000, cancel: false },
  { hint: "2", delay: 5_000, cancel: false },
  { hint: 1, delay: 5_000, cancel: false },
])(
  "bounds one confirmed CLOUD retry after a slow response (hint=$hint, cancel=$cancel)",
  async ({ hint, delay, cancel }) => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const unavailable = () =>
        Response.json(
          {
            success: false,
            error: {
              code: "RELAY_DIRECT_UNAVAILABLE",
              detail: { attempt_state: "not_started", retry_after_seconds: hint },
            },
          },
          { status: 503 },
        );
      const first = Promise.withResolvers<Response>();
      using requests = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => unavailable())
        .mockReturnValueOnce(first.promise);
      const opening = conveneDesktopApi("https://qa.invalid").open(
        "runner",
        "token",
        controller.signal,
      );
      const failed = expect(opening).rejects.toMatchObject({ unavailableAt: "relay" });
      await vi.advanceTimersByTimeAsync(10_058);
      first.resolve(unavailable());
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(requests).toHaveBeenCalledOnce();
      if (cancel) controller.abort();
      else await vi.advanceTimersByTimeAsync(1);
      await failed;
      expect(requests).toHaveBeenCalledTimes(cancel ? 1 : 2);
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each([
  { status: 403, code: "RELAY_DIRECT_UNAVAILABLE", attempt: "not_started" },
  { status: 503, code: "REMOTE_SESSION_UNAVAILABLE", attempt: "not_started" },
  { status: 503, code: "RELAY_DIRECT_UNAVAILABLE", attempt: "unknown" },
])(
  "does not let a retry hint authorize $status $code ($attempt)",
  async ({ status, code, attempt }) => {
    using requests = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json(
        {
          success: false,
          error: { code, detail: { attempt_state: attempt, retry_after_seconds: 2 } },
        },
        { status },
      ),
    );
    await expect(
      conveneDesktopApi("https://qa.invalid").open("runner", "token"),
    ).rejects.toMatchObject({
      status,
    });
    expect(requests).toHaveBeenCalledOnce();
  },
);

it.each([503, 403])(
  "closes once after activation HTTP %s and preserves the failure",
  async (status) => {
    const base = "https://qa.invalid";
    const runnerId = "be03eac9-150e-4d78-99ad-02906fd650fd";
    const sessionId = "10000000-0000-4000-8000-000000000001";
    const httpBaseUrl = `${base}/clients/${runnerId}/_sessions/${sessionId}/`;
    const activationUrl = httpBaseUrl + "_session/desktop";
    using requests = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("unexpected request"))
      .mockResolvedValueOnce(
        Response.json({
          success: true,
          data: {
            runner_id: runnerId,
            session_id: sessionId,
            transport: "CLOUD",
            http_base_url: httpBaseUrl,
            activation_url: activationUrl,
            activation_token: "handoff",
            expires_at: "2099-01-01T00:00:00Z",
          },
        }),
      )
      .mockResolvedValueOnce(new Response("private upstream details", { status }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    const opening = conveneDesktopApi(base).open(runnerId, "token");
    await expect(opening).rejects.toMatchObject({ status });
    if (status === 503) {
      await expect(opening).rejects.toMatchObject({ unavailableAt: "activation" });
    } else {
      await expect(opening).rejects.toHaveProperty("unavailableAt", undefined);
    }
    expect(requests.mock.calls.map(([url]) => url)).toEqual([
      `${base}/api/v1/desktop/runners/open`,
      activationUrl,
      `${base}/api/v1/desktop/runners/close`,
    ]);
  },
);

it("keeps a directory 503 distinct from session failures without exposing upstream details", async () => {
  using _requests = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response("private upstream details", { status: 503 }));
  const listing = conveneDesktopApi("https://qa.invalid").list("secret");
  await expect(listing).rejects.toMatchObject({
    message: "Convene list failed (HTTP 503).",
  });
  await expect(listing).rejects.toHaveProperty("unavailableAt", "list");
});

it("uses a listed desktop permit only at the signed relay and checks both ends before activation", async () => {
  const secret = (n: number) => Base64Url.encode(new Uint8Array(32).fill(n));
  const platform = installationSigner(secret(1)),
    desktop = installationSigner(secret(2)),
    target = installationSigner(secret(3));
  const base = "https://platform.invalid",
    relay_url = "https://relay.invalid:4443";
  const runner_id = "00000000-0000-4000-8000-000000000000",
    grant_id = "00000000-0000-4000-8000-000000000001",
    deviceId = "00000000-0000-4000-8000-000000000002",
    userId = "00000000-0000-4000-8000-000000000003";
  const now = 1_767_225_600;
  using _clock = vi.spyOn(Date, "now").mockReturnValue(now * 1000);
  const binding = {
    session_id: "00000000-0000-4000-8000-000000000004",
    connection_id: "00000000-0000-4000-8000-000000000005",
    nonce: "one-use",
  };
  const claims = {
    kind: "permit",
    iss: base,
    device_id: deviceId,
    owner_user_id: userId,
    runner_id,
    environment_id: "office",
    access: "DESKTOP",
    routes: ["CLOUD"],
    relay_url,
    grant_id,
    source_jwk: desktop.jwk,
    target_jwk: target.jwk,
    iat: now,
    exp: now + 300,
  };
  const permit = platform.sign(claims);
  const old = {
    runner_id,
    online: true,
    transport: "CLOUD" as const,
    name: "Office",
    last_seen_at: null,
    client_version: null,
    connection_id: null,
  };
  const source = { deviceId, userId, base, access: "DESKTOP" as const };
  const path = relay_url + "/clients/" + runner_id + "/_sessions/" + binding.session_id + "/";
  const api = conveneDesktopApi(base);
  const ok = (data: object) => Response.json({ success: true, data });
  const access_token = "convene-desktop-session-test";
  let reply = target;
  const controller = new AbortController();
  let cancel = false;
  using requests = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    const bearer = new Headers(init?.headers).get("Authorization");
    if (url === base + "/api/v1/desktop/runners?preauth=1")
      return ok([{ ...old, preauth: { permit, issuer_jwk: platform.jwk } }]);
    if (url === relay_url + "/_convene/preauth/close") {
      expect(bearer).toBe("Bearer " + access_token);
      expect(body).toEqual({ session_id: binding.session_id });
      return ok({});
    }
    expect(bearer).toBeNull();
    if (url === relay_url + "/_convene/preauth/challenge") {
      expect(body).toEqual({ permit });
      return ok(binding);
    }
    if (url === relay_url + "/_convene/preauth/open") {
      expect(verifySignature(body.proof, desktop.jwk)).toMatchObject({
        ...binding,
        grant_id,
        kind: "open",
      });
      return ok({
        session_id: binding.session_id,
        runner_id,
        transport: "CLOUD",
        strict_cloud: true,
        no_heartbeat: true,
        expires_at: "2026-01-01T00:05:00Z",
        http_base_url: path,
        activation_url: path + "_session/desktop",
        activation_token: "handoff",
        target_proof: reply.sign({ ...binding, kind: "accept", grant_id, iat: now }),
      });
    }
    expect(url).toBe(path + "_session/desktop");
    expect(body).toEqual({ handoff: "handoff" });
    if (cancel) controller.abort();
    return Response.json({ access_token });
  });
  const key = () => secret(2);
  expect(updateDirectory(undefined, [old], key)).toBeUndefined();
  const directory = updateDirectory(undefined, await api.list("device"), key)!;
  const ready = { ...old, preauth: null, preauth_status: "READY" as const };
  const grant = (entry: (typeof directory.runners)[number]) =>
    grantRequest(updateDirectory(directory, [entry], key)!, deviceId, runner_id, now);
  for (const entry of [
    { ...old, preauth: null },
    { ...ready, preauth_status: "NOT_READY" as const },
    { ...ready, preauth_status: "UNSUPPORTED" as const },
    { ...old, preauth_status: "READY" as const },
    old,
  ]) {
    expect(() => grant(entry)).toThrow("not ready");
  }
  expect(verifySignature(grant(ready).proof, desktop.jwk)).toMatchObject({
    kind: "grant",
    runner_id,
    device_id: deviceId,
  });
  const offline = updateDirectory(
    directory,
    [{ ...directory.runners[0]!, online: false, preauth_status: "NOT_READY" }],
    key,
  )!;
  expect(findAuthorization(source, offline, runner_id, now).token).toBe(permit);
  expect(updateDirectory(directory, [old], key)?.runners[0]?.preauth).toBeNull();
  expect(() =>
    findAuthorization(
      { ...source, userId: "00000000-0000-4000-8000-000000000006" },
      directory,
      runner_id,
      now,
    ),
  ).toThrow();
  expect(() => findAuthorization(source, directory, runner_id, now, "wrong")).toThrow();
  expect(() => findAuthorization(source, directory, runner_id, claims.exp)).toThrow();
  const auth = findAuthorization(source, directory, runner_id, now);
  reply = platform;
  await expect(api.authorized(auth, controller.signal)).rejects.toThrow();
  expect(requests).toHaveBeenCalledTimes(3);
  reply = target;
  const session = await api.authorized(auth, controller.signal);
  expect(session.accessToken).toBe(access_token);
  await session.close();
  cancel = true;
  await expect(api.authorized(auth, controller.signal)).rejects.toThrow("activation rejected");
  expect(requests).toHaveBeenCalledTimes(11);
});

it.each(["CLOUD", "P2P"] as const)(
  "renews %s only on a bound acknowledgement and never revives expired sessions",
  async (transport) => {
    const key = (n: number) => installationSigner(Base64Url.encode(new Uint8Array(32).fill(n)));
    const signer = key(1),
      target = key(2),
      platform = key(3);
    const issued = 1_767_225_600;
    const hour = 3600;
    const session_id = "00000000-0000-4000-8000-000000000001";
    const grant_id = "00000000-0000-4000-8000-000000000002";
    const permit = {
      kind: "permit",
      grant_id,
      iss: "https://p.invalid",
      relay_url: "https://r.invalid",
      owner_user_id: "owner",
      device_id: "device",
      runner_id: "runner",
      environment_id: "office",
      access: transport === "P2P" ? "MOBILE" : "DESKTOP",
      routes: [transport],
      source_jwk: signer.jwk,
      target_jwk: target.jwk,
      iat: issued,
      exp: issued + 72 * hour,
    } as const;
    const start = () =>
      permitRenewal({
        permit,
        sessionId: session_id,
        expiresAt: permit.exp * 1000,
        transport,
        relayToken: "activated",
      });
    const renewal = start();
    const next = { ...permit, iat: issued + 48 * hour, exp: issued + 120 * hour };
    const auth = { permit: next, signer, token: platform.sign(next) };
    let now = next.iat * 1000;
    const current = () => true;
    const applied = vi.fn(() => true);
    const post = vi.fn(async () => {
      const iat = Math.floor(now / 1000);
      return {
        session_id,
        expires_at: DateTime.formatIso(DateTime.makeUnsafe(next.exp * 1000)),
        target_proof: target.sign({
          kind: "renewed",
          iat,
          grant_id,
          session_id,
          exp: next.exp,
        }),
      };
    });
    const check = (session = renewal) =>
      session.check(
        auth,
        "device-token",
        post,
        current,
        applied,
        () => now,
        () => 0,
      );
    expect(renewal.wakeAt(issued * 1000)).toBe(now);
    const wake = vi.fn();
    const timer = permitTimer(wake);
    vi.useFakeTimers();
    try {
      timer.arm([{ renewal }, { renewal: start() }], now - 100);
      vi.advanceTimersByTime(99);
      expect(wake).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(wake).toHaveBeenCalledTimes(1);
    } finally {
      timer.clear();
      vi.useRealTimers();
    }
    post.mockRejectedValueOnce({ status: 503 });
    await Promise.all([check(), check()]);
    expect(post).toHaveBeenCalledTimes(1);
    expect(renewal.expiresAt).toBe(permit.exp * 1000);
    now += 59_999;
    await check();
    expect(post).toHaveBeenCalledTimes(1);
    now += 1;
    await Promise.all([check(), check()]);
    expect(post).toHaveBeenCalledWith(
      transport === "CLOUD"
        ? "https://r.invalid/_convene/preauth/renew"
        : "https://p.invalid/api/v1/mobile/p2p/renew",
      { session_id, permit: auth.token, proof: expect.any(String) },
      transport === "CLOUD" ? "activated" : "device-token",
    );
    await check();
    expect(post).toHaveBeenCalledTimes(2);
    expect(applied).toHaveBeenCalledExactlyOnceWith(next.exp * 1000);
    expect(renewal.wakeAt(now)).toBe((issued + 96 * hour) * 1000);
    const capped = start();
    await capped.check(
      { signer, permit, token: platform.sign(permit) },
      "device-token",
      post,
      current,
      applied,
      () => now,
      () => 0,
    );
    expect(capped.wakeAt(now)).toBe(Infinity);
    post.mockRejectedValueOnce({ status: 403 });
    const denied = start();
    expect(await check(denied)).toBe(false);
    expect(denied.wakeAt(now)).toBe(Infinity);
    const revoked = start();
    const pending = check(revoked);
    revoked.stop();
    expect(await pending).toBe(false);
    const late = check(start());
    now = permit.exp * 1000;
    expect(await late).toBe(false);
    expect(applied).toHaveBeenCalledTimes(1);
  },
);
