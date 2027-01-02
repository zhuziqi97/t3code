// oxlint-disable effecttsgo/global-fetch, effecttsgo/global-date -- Native HTTPS uses the desktop process trust store and the platform lease deadline.
import {
  Directory,
  grantRequest,
  openAuthorizedCloud,
  type Authorization,
} from "@t3tools/client-runtime/convene-preauth";
import * as Schema from "effect/Schema";
import {
  CloudOpenRetrySeconds,
  cloudOpenRetry,
  decodeConveneRunners,
  openConveneCloud,
} from "@t3tools/client-runtime/convene-computer-directory";

export const DEFAULT_CONVENE_PLATFORM = "https://frps.ziqi.ac.cn:11001";

export function normalizeConvenePlatform(value: string): string {
  const base = new URL(value.trim());
  if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash) {
    throw new Error("Enter an HTTPS Convene platform address.");
  }
  return base.href.replace(/\/+$/, "");
}

const Uuid = Schema.String.check(Schema.isUUID());
const Access = Schema.Struct({
  device_id: Uuid,
  user_id: Schema.optionalKey(Uuid),
  username: Schema.String,
  display_name: Schema.NullOr(Schema.String),
  access_token: Schema.String,
  expires_at: Schema.String,
});
const Exchange = Schema.Struct({ ...Access.fields, refresh_token: Schema.String });
const Open = Schema.Struct({
  runner_id: Uuid,
  session_id: Uuid,
  transport: Schema.Literal("CLOUD"),
  http_base_url: Schema.String,
  expires_at: Schema.String,
  activation_url: Schema.String,
  activation_token: Schema.String,
});
const Activation = Schema.Struct({ access_token: Schema.String });
export const StoredConveneAccount = Schema.Struct({
  base: Schema.String,
  deviceId: Uuid,
  userId: Schema.optionalKey(Uuid),
  username: Schema.String,
  displayName: Schema.NullOr(Schema.String),
  refreshToken: Schema.String,
  directory: Schema.optionalKey(Directory),
});
export type StoredConveneAccount = typeof StoredConveneAccount.Type;
export type AccountAccess = typeof Access.Type;

const isInvalidCredentials = Schema.is(
  Schema.Struct({
    success: Schema.Literal(false),
    error: Schema.Struct({ code: Schema.Literal("AUTH_INVALID_CREDENTIALS") }),
  }),
);
const decodeExchange = Schema.decodeUnknownSync(Exchange);
const decodeAccess = Schema.decodeUnknownSync(Access);
const decodeOpen = Schema.decodeUnknownSync(Open);
const decodeActivation = Schema.decodeUnknownSync(Activation);
const decodeSessionId = Schema.decodeUnknownOption(Schema.Struct({ session_id: Uuid }));

const RequestStage = Schema.Literals(["refresh", "list", "close", "open", "activation"]);

export class ConveneDesktopHttpError extends Schema.TaggedError<ConveneDesktopHttpError>()(
  "ConveneDesktopHttpError",
  {
    status: Schema.Number,
    cloudOpenRetrySeconds: Schema.optionalKey(CloudOpenRetrySeconds),
    invalidCredentials: Schema.optionalKey(Schema.Boolean),
    stage: Schema.optionalKey(RequestStage),
  },
) {
  get unavailableAt() {
    if (this.status < 500 || this.stage === "refresh") return undefined;
    if (this.stage === "open" && this.cloudOpenRetrySeconds) return "relay" as const;
    return this.stage;
  }

  override get message() {
    if (this.stage) return `Convene ${this.stage} failed (HTTP ${this.status}).`;
    return `Convene request failed (HTTP ${this.status}).`;
  }
}

async function request(
  url: string,
  input: {
    readonly body?: object;
    readonly token?: string;
    readonly stage?: typeof RequestStage.Type;
  },
) {
  const response = await fetch(url, {
    method: input.body ? "POST" : "GET",
    redirect: "error",
    credentials: "omit",
    headers: {
      Accept: "application/json",
      ...(input.body ? { "Content-Type": "application/json" } : {}),
      ...(input.token ? { Authorization: `Bearer ${input.token}` } : {}),
    },
    ...(input.body ? { body: JSON.stringify(input.body) } : {}),
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) {
    const failure =
      response.status === 401 || (input.stage === "open" && response.status === 503)
        ? await response.json().catch(() => null)
        : null;
    throw new ConveneDesktopHttpError({
      status: response.status,
      ...(input.stage ? { stage: input.stage } : {}),
      ...cloudOpenRetry(response.status, failure),
      invalidCredentials: isInvalidCredentials(failure),
    });
  }
  const payload: unknown = await response.json();
  if (input.stage === "activation") return payload;
  if (
    !payload ||
    typeof payload !== "object" ||
    !("success" in payload) ||
    payload.success !== true ||
    !("data" in payload)
  ) {
    throw new Error("Convene returned an invalid response.");
  }
  return payload.data;
}

function verifyAccess<A extends AccountAccess>(
  access: A,
  deviceId = access.device_id,
  userId?: string,
): A {
  if (
    access.device_id !== deviceId ||
    (userId !== undefined && access.user_id !== userId) ||
    !access.access_token.startsWith("convene-desktop-") ||
    access.access_token.startsWith("convene-desktop-session-") ||
    !Number.isFinite(Date.parse(access.expires_at))
  ) {
    throw new Error("Convene returned an invalid desktop authorization.");
  }
  return access;
}

export function conveneDesktopApi(base: string) {
  const root = `${base}/api/v1/desktop`;
  const close = (session_id: string, token: string) =>
    request(`${root}/runners/close`, { body: { session_id }, token, stage: "close" });

  return {
    exchange: async (body: { readonly code: string; readonly code_verifier: string }) =>
      verifyAccess(decodeExchange(await request(`${root}/exchange`, { body }))),
    refresh: async (account: StoredConveneAccount) =>
      verifyAccess(
        decodeAccess(
          await request(`${root}/refresh`, {
            stage: "refresh",
            body: { device_id: account.deviceId, refresh_token: account.refreshToken },
          }),
        ),
        account.deviceId,
        account.userId,
      ),
    logout: (account: StoredConveneAccount) =>
      request(`${root}/logout`, {
        body: { device_id: account.deviceId, refresh_token: account.refreshToken },
      }),
    changeGrant: (
      account: StoredConveneAccount,
      token: string,
      runner_id: string,
      allow: boolean,
    ) => {
      if (!account.directory?.runners.some((r) => r.runner_id === runner_id))
        throw new Error("Unknown computer.");
      return request(root + "/runners/preauth/" + (allow ? "grant" : "revoke"), {
        token,
        body: allow
          ? grantRequest(
              account.directory,
              account.deviceId,
              runner_id,
              Math.floor(Date.now() / 1000),
            )
          : { runner_id },
      });
    },
    renew: (url: string, body: object, token: string) => request(url, { body, token }),
    authorized: async (auth: Authorization, signal: AbortSignal) => {
      const session = await openAuthorizedCloud(
        auth,
        (url, body, token) =>
          request(url, {
            body,
            ...(token ? { token } : {}),
            stage: url.endsWith("/_session/desktop") ? "activation" : token ? "close" : "open",
          }),
        () => !signal.aborted,
        () => Math.floor(Date.now() / 1000),
      );
      return {
        sessionId: session.session_id,
        httpBaseUrl: session.http_base_url,
        expiresAt: Date.parse(session.expires_at),
        accessToken: session.access_token,
        close: session.close,
      };
    },
    list: async (token: string) =>
      decodeConveneRunners(await request(`${root}/runners?preauth=1`, { token, stage: "list" })),
    close,
    open: async (runnerId: string, token: string, signal?: AbortSignal) => {
      const payload = await openConveneCloud(
        () =>
          request(`${root}/runners/open`, {
            stage: "open",
            body: { runner_id: runnerId, transport: "CLOUD" },
            token,
          }),
        () => !signal?.aborted,
        signal,
      );
      const sessionId = decodeSessionId(payload);
      try {
        signal?.throwIfAborted();
        const route = decodeOpen(payload);
        const httpBaseUrl = `${base}/clients/${runnerId}/_sessions/${route.session_id}/`;
        const activationUrl = httpBaseUrl + "_session/desktop";
        const expiresAt = Date.parse(route.expires_at);
        if (
          route.runner_id !== runnerId ||
          route.http_base_url !== httpBaseUrl ||
          route.activation_url !== activationUrl ||
          !Number.isFinite(expiresAt) ||
          expiresAt <= Date.now()
        ) {
          throw new Error("Convene returned an invalid desktop session.");
        }
        const grant = decodeActivation(
          await request(activationUrl, {
            body: { handoff: route.activation_token },
            stage: "activation",
          }),
        );
        if (!grant.access_token.startsWith("convene-desktop-session-")) {
          throw new Error("Convene returned an invalid desktop session credential.");
        }
        return {
          sessionId: route.session_id,
          httpBaseUrl,
          expiresAt,
          accessToken: grant.access_token,
        };
      } catch (error) {
        if (sessionId._tag === "Some")
          await close(sessionId.value.session_id, token).catch(() => {});
        throw error;
      }
    },
  };
}
