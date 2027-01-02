import {
  CloudOpenRetrySeconds,
  cloudOpenRetry,
  decodeConveneRunners,
  openConveneCloud,
  type ConveneRunner,
} from "@t3tools/client-runtime/convene-computer-directory";
import * as Schema from "effect/Schema";

export type { ConveneRunner };

export const PUBLIC_CONVENE_URL = "https://frps.ziqi.ac.cn:11001";
export const CONVENE_CALLBACK = "t3code-convene://connections/convene/callback";

export function convenePlatformUrl(raw: unknown, allowLoopback = false): string | null {
  if (typeof raw !== "string") return null;
  try {
    const url = new URL(raw.trim());
    if (
      (url.protocol !== "https:" &&
        !(
          allowLoopback &&
          url.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]", "10.0.2.2"].includes(url.hostname)
        )) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return null;
    return url.href.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export function convenePrivacyUrl(baseUrl?: string | null, configuredBaseUrl?: unknown): string {
  const base =
    convenePlatformUrl(baseUrl) ?? convenePlatformUrl(configuredBaseUrl) ?? PUBLIC_CONVENE_URL;
  return `${base}/announcements/c3/privacy/`;
}

export function isConveneAuthCallback(url: string) {
  return url.split(/[?#]/)[0] === CONVENE_CALLBACK;
}

export function parseConveneCallback(url: string, expectedState: string) {
  const callback = new URL(url);
  if (
    !isConveneAuthCallback(url) ||
    callback.searchParams.get("state") !== expectedState ||
    callback.hash
  )
    throw new Error("Invalid Convene authorization response");
  const code = callback.searchParams.get("code");
  if (callback.searchParams.get("error") === "access_denied" && !code) return null;
  if (!code || !/^[A-Za-z0-9_-]{43}$/.test(code) || callback.searchParams.has("error")) {
    throw new Error("Convene authorization failed");
  }
  return code;
}

export type ConveneIdentity = {
  readonly device_id: string;
  readonly user_id: string;
  readonly username: string;
  readonly display_name: string | null;
};

export type ConveneAccess = ConveneIdentity & {
  readonly access_token: string;
  readonly platform_data?: boolean;
  readonly expires_at: string;
};

type OpenRoute = {
  readonly runner_id: string;
  readonly session_id: string;
  readonly http_base_url: string;
  readonly expires_at: string;
  readonly transport: "PLATFORM" | "CLOUD";
  readonly access_token?: string;
  readonly strict_cloud?: boolean;
  readonly activation_url?: string;
  readonly activation_token?: string;
  readonly no_heartbeat?: boolean;
  readonly platformFallback?: true;
};

export class ConveneHttpError extends Schema.TaggedError<ConveneHttpError>()("ConveneHttpError", {
  status: Schema.Number,
  cloudOpenRetrySeconds: Schema.optionalKey(CloudOpenRetrySeconds),
  code: Schema.optionalKey(Schema.String),
  message: Schema.String,
}) {}

const isConveneHttpErrorResponse = Schema.is(ConveneHttpError);

function isNetworkOrTimeoutFailure(error: unknown) {
  if (
    error instanceof TypeError &&
    ["Network request failed", "Failed to fetch"].includes(error.message)
  )
    return true;
  if (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  )
    return true;
  return (
    error instanceof Error &&
    (error.message.startsWith("fetch failed: ") ||
      error.message === "Aborted" ||
      error.message.startsWith("The operation was aborted"))
  );
}

function isTransientActivationFailure(error: unknown) {
  if (isConveneHttpErrorResponse(error))
    return error.status === 502 || error.status === 503 || error.status === 504;
  return isNetworkOrTimeoutFailure(error);
}

// 7.11.0 rejects the optional `transport` field on MobileOpenRequest with
// HTTP 400 INVALID_PARAMS before it can create a fallback session.
function isOldPlatformTransportRejection(error: unknown) {
  return (
    isConveneHttpErrorResponse(error) &&
    error.status === 400 &&
    error.code === "INVALID_PARAMS" &&
    /extra inputs are not permitted/i.test(error.message)
  );
}

function validateOpenRoute(route: OpenRoute, runnerId: string, base: string) {
  const expected = `${base}/clients/${runnerId}/_sessions/${route.session_id}/`;
  if (
    route.runner_id !== runnerId ||
    !/^[0-9a-f-]{36}$/.test(route.session_id) ||
    route.http_base_url !== expected ||
    !Number.isFinite(Date.parse(route.expires_at))
  )
    throw new Error("Convene returned a different computer or session address");
  return expected;
}

function errorText(value: unknown) {
  return typeof value === "string" && value.trim() ? value : undefined;
}

async function requestConvene<T>(
  url: string,
  body: object | undefined,
  token: string | undefined,
  read: (response: Response) => Promise<T>,
  method = body ? "POST" : "GET",
  timeoutMs = 12_000,
  signal?: AbortSignal,
): Promise<T> {
  const timeout = new AbortController();
  const abort = () => timeout.abort();
  if (signal?.aborted) abort();
  else signal?.addEventListener("abort", abort);
  const timer = setTimeout(abort, timeoutMs);
  try {
    const response = await fetch(url, {
      method,
      redirect: "error",
      credentials: "omit",
      headers: {
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: timeout.signal,
    });
    return await read(response);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

export function fetchConvene<T>(
  url: string,
  body?: object,
  token?: string,
  method?: "DELETE",
  timeoutMs?: number,
  signal?: AbortSignal,
): Promise<T> {
  return requestConvene(
    url,
    body,
    token,
    async (response) => {
      const json = await response.json().catch((error) => {
        if (response.ok && isNetworkOrTimeoutFailure(error)) throw error;
        return null;
      });
      if (!response.ok) {
        const code = errorText(json?.error?.code) ?? errorText(json?.code);
        const message = errorText(json?.error?.message) ?? errorText(json?.message);
        throw new ConveneHttpError({
          status: response.status,
          ...cloudOpenRetry(response.status, json),
          ...(code ? { code } : {}),
          message: message ?? `HTTP ${response.status}`,
        });
      }
      if (
        !json ||
        typeof json !== "object" ||
        (json.success !== true && !("access_token" in json))
      ) {
        throw new Error("Invalid Convene response");
      }
      return json.success === true ? json.data : json;
    },
    method,
    timeoutMs,
    signal,
  );
}

export function createConveneCloudSessionCheck(base: string, token: string) {
  type Decision = "ended" | "revoked" | "healthy" | "undecided";
  let checking: Promise<Decision> | undefined;
  let generation = 0;
  let pending: number | undefined;
  let retryAt = 0;

  function onRefresh() {
    if (checking) return checking;
    const request = pending;
    if (request === undefined || Date.now() < retryAt) return;
    checking = requestConvene<Decision>(
      `${base.replace(/\/$/u, "")}/api/auth/session`,
      undefined,
      token,
      async (response) => {
        if (response.status !== 200 && response.status !== 401 && response.status !== 409)
          return "undecided";
        const body: {
          authenticated?: unknown;
          code?: unknown;
          detail?: { reason?: unknown };
        } | null = await response.json();
        if (response.status === 200 && body?.authenticated === true) return "healthy";
        if (response.status === 401 && body?.code === "RUNNER_REVOKED") return "revoked";
        if (
          (response.status === 401 &&
            (body?.code === "REMOTE_SESSION_EXPIRED" ||
              body?.code === "REMOTE_SESSION_NOT_FOUND")) ||
          (response.status === 409 &&
            body?.code === "REMOTE_SESSION_UNAVAILABLE" &&
            body.detail?.reason === "CLIENT_BUILD_CHANGED")
        )
          return "ended";
        return "undecided";
      },
    )
      .catch(() => "undecided" as const)
      .then((result) => {
        if (pending !== request) return "undecided";
        if (result === "ended" || result === "revoked") pending = undefined;
        // An authenticated lease doesn't mean the business socket has recovered.
        else retryAt = Date.now() + 5_000;
        return result;
      })
      .finally(() => {
        checking = undefined;
      });
    return checking;
  }

  return {
    onRefresh,
    request() {
      pending ??= ++generation;
    },
    connected() {
      pending = undefined;
      retryAt = 0;
    },
  };
}

const LockScreenDetail = Schema.Literals(["hidden", "title", "title_and_project"]);
export type LockScreenDetail = typeof LockScreenDetail.Type;
const PushPreferences = Schema.Struct({
  disabled_kinds: Schema.Array(Schema.String),
  lock_screen_detail: Schema.optionalKey(LockScreenDetail),
});
export type ConvenePushPreferences = typeof PushPreferences.Type;
const decodePreferences = Schema.decodeUnknownSync(PushPreferences);

type CandidateBatch = {
  session_id: string;
  connection_id: string;
  seq: number;
  candidates: readonly { candidate: string; mid: string }[];
  end: boolean;
};

export function conveneApi(base: string) {
  const root = base + "/api/v1/mobile";
  return {
    exchange: (
      code: string,
      code_verifier: string,
      upgrade?: { device_id: string; refresh_token: string },
    ) =>
      fetchConvene<ConveneAccess & { refresh_token: string }>(root + "/exchange", {
        code,
        code_verifier,
        ...(upgrade ? { upgrade } : {}),
      }),
    refresh: (device_id: string, refresh_token: string) =>
      fetchConvene<ConveneAccess>(root + "/refresh", { device_id, refresh_token }),
    push: (
      token: string,
      binding: { provider: "timpush" | "apns"; registration_id: string } | null,
    ) =>
      fetchConvene<{ message: string }>(
        root + "/push",
        binding ?? { provider: null, registration_id: null },
        token,
      ),
    pushPreferences: async (token: string, change?: ConvenePushPreferences) => {
      const result = await fetchConvene<unknown>(root + "/push/preferences", change, token);
      return decodePreferences(result);
    },
    offer: (
      body: {
        runner_id: string;
        environment_id: string;
        session_id: string;
        sdp: string;
        preauth?: { permit: string; proof: string };
        trickle?: true;
        connection_id?: string;
      },
      token: string,
      signal: AbortSignal,
    ) =>
      fetchConvene<{
        session_id: string;
        sdp: string;
        expires_at: string;
        target_proof?: string;
        trickle?: true;
        connection_id?: string;
      }>(root + "/p2p/offer", body, token, undefined, 18_000, signal),
    candidates: (body: CandidateBatch, token: string, signal: AbortSignal) =>
      fetchConvene<Omit<CandidateBatch, "candidates"> & { accepted: boolean }>(
        root + "/p2p/candidates",
        body,
        token,
        undefined,
        15_000,
        signal,
      ),
    cancel: async (session_id: string, token: string) => {
      const result = await fetchConvene<{ message: string }>(
        root + "/p2p/cancel",
        { session_id },
        token,
        undefined,
        5000,
      );
      if (!result?.message) throw new Error("Missing cancellation confirmation");
    },
    changeGrant: (token: string, allow: boolean, body: object) =>
      fetchConvene(root + "/runners/preauth/" + (allow ? "grant" : "revoke"), body, token),
    list: async (token: string, capabilities = false) =>
      decodeConveneRunners(
        await fetchConvene<unknown>(
          root +
            (capabilities
              ? "/runners?capabilities=true&trickle=true&preauth=1"
              : "/runners?preauth=1"),
          undefined,
          token,
        ),
      ),
    close: (session_id: string, token: string) =>
      fetchConvene(root + "/runners/close", { session_id }, token),
    logout: (device_id: string, refresh_token: string) =>
      fetchConvene(root + "/logout", { device_id, refresh_token }),
    openStrictCloud: async (
      runnerId: string,
      token: string,
      current = () => true,
      signal?: AbortSignal,
    ) => {
      const route = await openConveneCloud(
        () =>
          fetchConvene<OpenRoute>(
            root + "/runners/open",
            { runner_id: runnerId, transport: "CLOUD" },
            token,
          ),
        current,
        signal,
      );
      try {
        if (!current()) throw new Error("Connection cancelled");
        const expected = validateOpenRoute(route, runnerId, base);
        if (
          route.transport !== "CLOUD" ||
          route.strict_cloud !== true ||
          route.no_heartbeat !== true ||
          route.access_token != null ||
          route.activation_url !== expected + "_session/mobile" ||
          !route.activation_token
        ) {
          throw new Error("Convene did not grant a strict cloud session");
        }
        const grant = await fetchConvene<{ access_token: string }>(route.activation_url, {
          handoff: route.activation_token,
        });
        if (!current()) throw new Error("Connection cancelled");
        if (!grant.access_token?.startsWith("convene-mobile-"))
          throw new Error("Convene returned an invalid relay credential");
        return {
          session_id: route.session_id,
          http_base_url: expected,
          expires_at: route.expires_at,
          transport: route.transport,
          access_token: grant.access_token,
        };
      } catch (error) {
        if (route?.runner_id === runnerId && /^[0-9a-f-]{36}$/.test(route.session_id))
          await fetchConvene(
            root + "/runners/close",
            { session_id: route.session_id },
            token,
          ).catch(() => {});
        throw error;
      }
    },
    open: async (runnerId: string, token: string) => {
      const closeSession = (sessionId: string) =>
        fetchConvene(root + "/runners/close", { session_id: sessionId }, token).catch(() => {});
      const openPlatformRoute = async () => {
        const fallback = await fetchConvene<OpenRoute>(
          root + "/runners/open",
          { runner_id: runnerId, transport: "PLATFORM" },
          token,
        );
        validateOpenRoute(fallback, runnerId, base);
        if (
          fallback.transport !== "PLATFORM" ||
          !fallback.access_token?.startsWith("convene-platform-mobile-")
        ) {
          await closeSession(fallback.session_id);
          throw new Error("Convene returned an invalid relay credential");
        }
        return { ...fallback, access_token: fallback.access_token, platformFallback: true };
      };
      const route = await fetchConvene<OpenRoute>(
        root + "/runners/open",
        { runner_id: runnerId },
        token,
      );
      const expected = validateOpenRoute(route, runnerId, base);
      let closed = false;
      const closeOriginal = async () => {
        if (closed) return;
        closed = true;
        await closeSession(route.session_id);
      };
      try {
        if (
          route.transport === "PLATFORM" &&
          route.access_token?.startsWith("convene-platform-mobile-")
        ) {
          return { ...route, access_token: route.access_token };
        }
        if (
          route.transport === "CLOUD" &&
          route.activation_url === expected + "_session/mobile" &&
          route.activation_token
        ) {
          try {
            const grant = await fetchConvene<{ access_token: string }>(route.activation_url, {
              handoff: route.activation_token,
            });
            if (grant.access_token?.startsWith("convene-mobile-")) {
              return { ...route, access_token: grant.access_token };
            }
            throw new Error("Convene returned an invalid relay credential");
          } catch (error) {
            if (!isTransientActivationFailure(error)) throw error;
            await closeOriginal();
            try {
              return await openPlatformRoute();
            } catch (fallbackError) {
              if (isOldPlatformTransportRejection(fallbackError)) throw error;
              throw fallbackError;
            }
          }
        }
        throw new Error("Convene returned an invalid relay credential");
      } catch (error) {
        await closeOriginal();
        throw error;
      }
    },
  };
}
