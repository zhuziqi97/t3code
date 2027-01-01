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

it.each([true, false])(
  "bounds confirmed CLOUD recovery and respects cancellation (%s)",
  async (cancel) => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      using requests = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
        Response.json(
          {
            success: false,
            error: { code: "RELAY_DIRECT_UNAVAILABLE", detail: { attempt_state: "not_started" } },
          },
          { status: 503 },
        ),
      );
      const opening = conveneDesktopApi("https://qa.invalid").open(
        "runner",
        "token",
        controller.signal,
      );
      const failed = expect(opening).rejects.toMatchObject({ unavailableAt: "relay" });
      await vi.advanceTimersByTimeAsync(1000);
      expect(requests).toHaveBeenCalledOnce();
      if (cancel) controller.abort();
      else await vi.advanceTimersByTimeAsync(4000);
      await failed;
      expect(requests).toHaveBeenCalledTimes(cancel ? 1 : 2);
    } finally {
      vi.useRealTimers();
    }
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
