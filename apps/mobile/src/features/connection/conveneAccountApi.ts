import * as Schema from "effect/Schema";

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

export type ConveneRunner = {
  readonly runner_id: string;
  readonly name: string;
  readonly online: boolean;
  readonly connection_id: string | null;
  readonly client_version: string | null;
  readonly last_seen_at: string | null;
  readonly transport: "PLATFORM" | "CLOUD" | null;
};

type OpenRoute = {
  readonly runner_id: string;
  readonly session_id: string;
  readonly http_base_url: string;
  readonly expires_at: string;
  readonly transport: "PLATFORM" | "CLOUD";
  readonly access_token?: string;
  readonly activation_url?: string;
  readonly activation_token?: string;
};

export class ConveneHttpError extends Schema.TaggedError<ConveneHttpError>()("ConveneHttpError", {
  status: Schema.Number,
  code: Schema.optionalKey(Schema.String),
  message: Schema.String,
}) {}

function errorText(value: unknown) {
  return typeof value === "string" && value.trim() ? value : undefined;
}

export async function fetchConvene<T>(url: string, body?: object, token?: string): Promise<T> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), 12_000);
  try {
    const response = await fetch(url, {
      method: body ? "POST" : "GET",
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
    const json = await response.json().catch(() => null);
    if (!response.ok) {
      const code = errorText(json?.error?.code) ?? errorText(json?.code);
      const message = errorText(json?.error?.message) ?? errorText(json?.message);
      throw new ConveneHttpError({
        status: response.status,
        ...(code ? { code } : {}),
        message: message ?? `HTTP ${response.status}`,
      });
    }
    if (!json || typeof json !== "object" || (json.success !== true && !("access_token" in json))) {
      throw new Error("Invalid Convene response");
    }
    return json.success === true ? json.data : json;
  } finally {
    clearTimeout(timer);
  }
}

const LockScreenDetail = Schema.Literals(["hidden", "title", "title_and_project"]);
export type LockScreenDetail = typeof LockScreenDetail.Type;
const PushPreferences = Schema.Struct({
  disabled_kinds: Schema.Array(Schema.String),
  lock_screen_detail: Schema.optionalKey(LockScreenDetail),
});
export type ConvenePushPreferences = typeof PushPreferences.Type;
const decodePreferences = Schema.decodeUnknownSync(PushPreferences);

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
    list: (token: string) => fetchConvene<ConveneRunner[]>(root + "/runners", undefined, token),
    close: (session_id: string, token: string) =>
      fetchConvene(root + "/runners/close", { session_id }, token),
    logout: (device_id: string, refresh_token: string) =>
      fetchConvene(root + "/logout", { device_id, refresh_token }),
    open: async (runnerId: string, token: string) => {
      const route = await fetchConvene<OpenRoute>(
        root + "/runners/open",
        { runner_id: runnerId },
        token,
      );
      const expected = `${base}/clients/${runnerId}/_sessions/${route.session_id}/`;
      if (
        route.runner_id !== runnerId ||
        !/^[0-9a-f-]{36}$/.test(route.session_id) ||
        route.http_base_url !== expected ||
        !Number.isFinite(Date.parse(route.expires_at))
      )
        throw new Error("Convene returned a different computer or session address");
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
          const grant = await fetchConvene<{ access_token: string }>(route.activation_url, {
            handoff: route.activation_token,
          });
          if (grant.access_token?.startsWith("convene-mobile-")) {
            return { ...route, access_token: grant.access_token };
          }
        }
        throw new Error("Convene returned an invalid relay credential");
      } catch (error) {
        await fetchConvene(root + "/runners/close", { session_id: route.session_id }, token).catch(
          () => {},
        );
        throw error;
      }
    },
  };
}
