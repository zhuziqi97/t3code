import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Base64Url from "effect/encoding/Base64Url";
import {
  findAuthorization,
  permitTimer,
  permitRenewal,
  type PermitRenewal,
  updateDirectory,
  type Authorization,
} from "@t3tools/client-runtime/convene-preauth";
import type { ConveneRunner } from "@t3tools/client-runtime/convene-computer-directory";
import { CONVENE_P2P_CAPABILITY, CONVENE_TRICKLE_CAPABILITY } from "@t3tools/contracts/convene";
import {
  type DesktopConveneAccount as Account,
  type DesktopConveneComputer,
  type DesktopConveneConnection,
  DesktopConveneFailureStage,
  type DesktopConveneOpenComputer,
} from "@t3tools/contracts/ipc";
import { ConvenePeerUnavailable, openConvenePeer } from "@t3tools/shared/convenePeer";
import * as Random from "effect/Random";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import { ElectronWindow } from "../electron/ElectronWindow.ts";
import { CONVENE_REVOKED_CHANNEL } from "../ipc/channels.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import { getDesktopOrigin } from "../electron/ElectronProtocol.ts";
import { requestConveneConsent } from "./ConveneBrowserConsent.ts";
import {
  conveneDesktopApi,
  DEFAULT_CONVENE_PLATFORM,
  ConveneDesktopHttpError,
  normalizeConvenePlatform,
  StoredConveneAccount,
  type AccountAccess,
} from "./ConveneDesktopApi.ts";
import { openConveneDesktopSession } from "./ConveneDesktopSession.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";

export class DesktopConveneAccountError extends Schema.TaggedError<DesktopConveneAccountError>()(
  "DesktopConveneAccountError",
  {
    detail: Schema.String,
    denied: Schema.optionalKey(Schema.Boolean),
    unavailableAt: Schema.optionalKey(DesktopConveneFailureStage),
  },
) {
  override get message() {
    return this.detail;
  }
}

export class DesktopConveneAccount extends Context.Service<
  DesktopConveneAccount,
  {
    readonly network: (online: boolean) => Effect.Effect<void>;
    readonly liveConnections: Effect.Effect<ReadonlyMap<string, string>>;
    readonly get: Effect.Effect<Account | null, DesktopConveneAccountError>;
    readonly cancelSignIn: Effect.Effect<void>;
    readonly signIn: (base: string) => Effect.Effect<Account | null, DesktopConveneAccountError>;
    readonly signOut: Effect.Effect<void, DesktopConveneAccountError>;
    readonly list: Effect.Effect<ReadonlyArray<DesktopConveneComputer>, DesktopConveneAccountError>;
    readonly setGrant: (input: {
      runnerId: string;
      expectedDeviceId: string;
      allow: boolean;
    }) => Effect.Effect<void, DesktopConveneAccountError>;
    readonly open: (
      input: DesktopConveneOpenComputer,
    ) => Effect.Effect<DesktopConveneConnection, DesktopConveneAccountError>;
    readonly close: (
      runnerId: string,
      expectedHttpBaseUrl?: string,
    ) => Effect.Effect<void, DesktopConveneAccountError>;
  }
>()("@t3tools/desktop/app/DesktopConveneAccount") {}

function publicAccount(account: StoredConveneAccount | null): Account | null {
  if (account === null) return null;
  const { base, deviceId, username, displayName } = account;
  return { base, deviceId, username, displayName };
}

const isHttpError = Schema.is(ConveneDesktopHttpError);
const isPeerUnavailable = Schema.is(ConvenePeerUnavailable);
const isUnauthorized = (cause: unknown): cause is ConveneDesktopHttpError =>
  isHttpError(cause) && (cause.status === 401 || cause.status === 403);

const temporaryStatuses = new Set([408, 429, 500, 502, 503, 504]);
function isPeerDenial(error: unknown) {
  return (
    error instanceof Error &&
    "httpStatus" in error &&
    (error.httpStatus === 401 || error.httpStatus === 403)
  );
}

function isDenial(error: unknown) {
  return (
    isUnauthorized(error) ||
    isPeerDenial(error) ||
    (error instanceof Error && isPeerDenial(error.cause))
  );
}

const networkErrors = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EPIPE",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EAI_AGAIN",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);

// Fetch also throws TypeError for invalid requests and TLS failures. Only retry known transport failures.
function retryRecovery(cause: unknown): undefined {
  if (cause instanceof DOMException && cause.name === "TimeoutError") return undefined;
  if (isHttpError(cause) && temporaryStatuses.has(cause.status)) return undefined;
  if (
    cause instanceof Error &&
    "httpStatus" in cause &&
    typeof cause.httpStatus === "number" &&
    temporaryStatuses.has(cause.httpStatus)
  )
    return undefined;
  if (
    cause instanceof TypeError &&
    cause.cause instanceof Error &&
    "code" in cause.cause &&
    typeof cause.cause.code === "string" &&
    networkErrors.has(cause.cause.code)
  )
    return undefined;
  throw cause;
}

const StoredAccountJson = Schema.fromJsonString(StoredConveneAccount);
const decodeAccount = Schema.decodeUnknownEffect(StoredAccountJson);
const encodeAccount = Schema.encodeEffect(StoredAccountJson);
type Lease = {
  readonly sessionId: string;
  readonly accessToken: string;
  readonly expiresAt: number;
  readonly close?: () => Promise<void>;
};
type LocalSession = Awaited<ReturnType<typeof openConveneDesktopSession>>;

const make = Effect.gen(function* () {
  const runPromise = Effect.runPromiseWith(yield* Effect.context());
  const env = yield* DesktopEnvironment.DesktopEnvironment;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const storage = yield* ElectronSafeStorage.ElectronSafeStorage;
  const windows = yield* ElectronWindow;
  const shell = yield* ElectronShell.ElectronShell;
  const lock = yield* Semaphore.make(1);
  const accountPath = path.join(env.stateDir, "convene-desktop-account");
  const allowedOrigins = [
    getDesktopOrigin(env.isDevelopment),
    ...Option.toArray(Option.map(env.devServerUrl, (url) => url.origin)),
  ];
  const sessions = new Map<
    string,
    {
      readonly grantId?: string;
      readonly renewal?: PermitRenewal;
      readonly lease: Lease | undefined;
      readonly connectionId: string;
      readonly local: LocalSession;
    }
  >();
  let access: AccountAccess | null = null;
  const clock = yield* Clock.Clock;
  const random = yield* Random.Random;
  const nowMs = () => clock.currentTimeMillisUnsafe();
  const jitter = () => random.nextDoubleUnsafe();
  let online = true;
  const timer = permitTimer(() => {
    void runPromise(recheck()).catch(() => {});
  });
  function schedule() {
    if (!online) return timer.clear();
    timer.arm(
      [...sessions.values()].filter((s) => s.local.isOpen()),
      nowMs(),
    );
  }
  function recheck(restored = false) {
    return run(async () => {
      if (!online) return;
      if (
        [...sessions.values()].some(
          (s) => s.local.isOpen() && s.renewal && (restored || s.renewal.due(nowMs())),
        )
      )
        await listComputers();
      else schedule();
    }).pipe(Effect.ignore);
  }

  const readAccount = fs.readFile(accountPath).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeed(null),
    ),
    Effect.flatMap((encrypted) =>
      encrypted === null
        ? Effect.succeed(null)
        : storage.decryptString(encrypted).pipe(Effect.flatMap(decodeAccount)),
    ),
  );

  const saveAccount = Effect.fn("DesktopConveneAccount.save")(function* (
    account: StoredConveneAccount,
  ) {
    const encoded = yield* encodeAccount(account);
    const encrypted = yield* storage.encryptString(encoded);
    yield* fs.makeDirectory(env.stateDir, { recursive: true });
    const temporaryPath = accountPath + ".tmp";
    yield* fs
      .writeFile(temporaryPath, encrypted, { mode: 0o600 })
      .pipe(
        Effect.andThen(fs.rename(temporaryPath, accountPath)),
        Effect.ensuring(fs.remove(temporaryPath, { force: true }).pipe(Effect.ignore)),
      );
  });

  const clearLocalSessions = () => {
    timer.clear();
    for (const session of sessions.values()) {
      session.renewal?.stop();
      session.local.close();
    }
    sessions.clear();
    access = null;
  };

  yield* Effect.addFinalizer(() => Effect.sync(clearLocalSessions));

  const run = <A>(action: (signal: AbortSignal) => Promise<A>) =>
    Effect.tryPromise({
      try: action,
      catch: (cause) =>
        new DesktopConveneAccountError({
          denied: isDenial(cause),
          ...(isHttpError(cause) && cause.unavailableAt
            ? { unavailableAt: cause.unavailableAt }
            : {}),
          detail: isHttpError(cause)
            ? cause.message
            : "Could not complete the Convene account request.",
        }),
    }).pipe(lock.withPermits(1));

  async function requireAccount() {
    const account = await runPromise(readAccount);
    if (account === null) throw new ConveneDesktopHttpError({ status: 401 });
    return account;
  }

  async function refreshAccount(account: StoredConveneAccount) {
    try {
      access = await conveneDesktopApi(account.base).refresh(account);
      return access;
    } catch (error) {
      if (!isUnauthorized(error)) throw error;
      if (error.invalidCredentials) {
        clearLocalSessions();
        await runPromise(fs.remove(accountPath, { force: true }));
        await runPromise(windows.sendAll(CONVENE_REVOKED_CHANNEL, account.deviceId));
      }
      throw new Error("Could not verify desktop authorization.", { cause: error });
    }
  }

  async function withAccount<A>(
    action: (account: StoredConveneAccount, token: string) => Promise<A>,
  ) {
    const account = await requireAccount();
    const token =
      access && Date.parse(access.expires_at) > (await runPromise(Clock.currentTimeMillis)) + 5_000
        ? access
        : await refreshAccount(account);
    try {
      return await action(account, token.access_token);
    } catch (error) {
      // A denied Runner does not imply the desktop device was revoked. Never replay the action.
      if (isDenial(error)) await refreshAccount(account);
      throw error;
    }
  }

  const seconds = async () => Math.floor((await runPromise(Clock.currentTimeMillis)) / 1000);
  const source = (account: StoredConveneAccount) => ({
    base: account.base,
    deviceId: account.deviceId,
    userId: account.userId,
    access: "DESKTOP" as const,
  });
  function retire(runnerId: string) {
    const session = sessions.get(runnerId);
    sessions.delete(runnerId);
    session?.renewal?.stop();
    session?.local.close();
    schedule();
    void session?.lease?.close?.().catch(() => {});
  }
  async function directory(account: StoredConveneAccount, token: string) {
    const runners = await conveneDesktopApi(account.base).list(token);
    const next = updateDirectory(account.directory, runners, () =>
      Base64Url.encode(crypto.getRandomValues(new Uint8Array(32))),
    );
    if (!next) return runners;
    const owner = account.userId ?? access?.user_id;
    if (!owner) throw new Error("Convene device owner missing.");
    const bound = { ...account, userId: owner };
    const now = await seconds();
    const allowed = new Map<string, Authorization>();
    for (const [id, session] of sessions) {
      try {
        const auth = findAuthorization(source(bound), next, id, now);
        if (session.local.isOpen() && auth.permit.grant_id === session.grantId) {
          allowed.set(id, auth);
          continue;
        }
      } catch {
        /* A missing or expired grant also retires the old session. */
      }
      retire(id);
    }
    await runPromise(saveAccount({ ...bound, directory: next }));
    if (online)
      await Promise.all(
        [...allowed].map(async ([id, auth]) => {
          const session = sessions.get(id);
          if (!session?.renewal) return;
          const valid = await session.renewal.check(
            auth,
            token,
            conveneDesktopApi(account.base).renew,
            () => sessions.get(id) === session && session.local.isOpen(),
            session.local.extend,
            nowMs,
            jitter,
          );
          if (!valid && sessions.get(id) === session) retire(id);
        }),
      );
    return next.runners;
  }
  let offline = false;
  async function listComputers() {
    try {
      const runners = await withAccount(directory);
      offline = false;
      return runners;
    } catch (error) {
      for (const session of sessions.values()) session.renewal?.defer(nowMs(), jitter());
      const cached = (await requireAccount()).directory;
      if (!cached || isHttpError(error)) throw error;
      retryRecovery(error);
      offline = true;
      return cached.runners;
    } finally {
      schedule();
    }
  }
  async function withComputer<A>(
    runnerId: string,
    expected: string | undefined,
    action: (account: StoredConveneAccount, token: string, auth?: Authorization) => Promise<A>,
  ) {
    let account = await requireAccount();
    if (!account.directory) {
      await listComputers();
      account = await requireAccount();
      if (!account.directory) return withAccount(action);
    }
    const now = await seconds();
    const auth = findAuthorization(source(account), account.directory, runnerId, now, expected);
    const token =
      !offline && access && Date.parse(access.expires_at) > (now + 5) * 1000
        ? access.access_token
        : "";
    return action(account, token, auth);
  }
  // Serialize credential refresh with sign-out, without holding the account lock during ICE.
  const recoveryToken = (account: StoredConveneAccount, signal: AbortSignal) =>
    runPromise(
      run(async () => {
        signal.throwIfAborted();
        return withAccount(async (current, token) => {
          if (current.deviceId !== account.deviceId || current.base !== account.base)
            throw new Error("Desktop binding changed.");
          return token;
        }).catch(retryRecovery);
      }),
    );

  let pendingConsent: AbortController | undefined;
  return DesktopConveneAccount.of({
    network: Effect.fn("DesktopConveneAccount.network")((connected: boolean) =>
      Effect.suspend(() => {
        const restored = !online && connected;
        online = connected;
        // Host suspension may pause a relative timer past the signed wall-clock deadline.
        for (const [id, session] of sessions)
          if (session.renewal && session.renewal.expiresAt <= nowMs()) retire(id);
        if (connected) return recheck(restored);
        timer.clear();
        return Effect.void;
      }),
    ),
    liveConnections: Effect.sync(
      () =>
        new Map(
          [...sessions.values()].flatMap(({ connectionId, local }) =>
            local.isOpen() ? [[connectionId, local.httpBaseUrl] as const] : [],
          ),
        ),
    ),
    get: run(async () => publicAccount(await runPromise(readAccount))),
    // The pending sign-in holds the account lock until the browser returns.
    cancelSignIn: Effect.sync(() => pendingConsent?.abort()),
    signIn: Effect.fn("DesktopConveneAccount.signIn")((baseValue: string) =>
      run(async (signal) => {
        const controller = new AbortController();
        pendingConsent = controller;
        try {
          const existing = await runPromise(readAccount);
          if (existing) return publicAccount(existing);
          const base = normalizeConvenePlatform(baseValue.trim() || DEFAULT_CONVENE_PLATFORM);
          const available = await runPromise(storage.isEncryptionAvailable);
          const backend = await runPromise(storage.selectedStorageBackend);
          if (!available || Option.getOrNull(backend) === "basic_text") {
            throw new Error("Desktop account storage requires an operating system keyring.");
          }
          const consent = await requestConveneConsent(
            base,
            "C3 Code Desktop",
            async (url) => {
              if (!(await runPromise(shell.openExternal(url)))) {
                throw new Error("Could not open the system browser.");
              }
            },
            AbortSignal.any([signal, controller.signal, AbortSignal.timeout(180_000)]),
          );
          if (!consent || controller.signal.aborted) return null;
          const api = conveneDesktopApi(base);
          const grant = await api.exchange(consent);
          const account = {
            base,
            deviceId: grant.device_id,
            ...(grant.user_id ? { userId: grant.user_id } : {}),
            username: grant.username,
            displayName: grant.display_name,
            refreshToken: grant.refresh_token,
          };
          if (controller.signal.aborted) {
            await api.logout(account);
            return null;
          }
          try {
            await runPromise(saveAccount(account));
          } catch (error) {
            await api.logout(account).catch(() => {});
            throw error;
          }
          access = grant;
          return publicAccount(account);
        } finally {
          pendingConsent = undefined;
        }
      }),
    ),
    signOut: Effect.sync(() => {
      for (const session of sessions.values()) session.renewal?.stop();
      timer.clear();
    }).pipe(
      Effect.andThen(
        run(async () => {
          const account = await requireAccount();
          await Promise.all(
            [...sessions.values()].map(async ({ local, lease }) => {
              await local.drain();
              await lease?.close?.().catch(() => {});
            }),
          );
          clearLocalSessions();
          try {
            await conveneDesktopApi(account.base).logout(account);
          } catch (error) {
            if (!isUnauthorized(error)) throw error;
          }
          await runPromise(fs.remove(accountPath, { force: true }));
        }),
      ),
    ),
    setGrant: Effect.fn("DesktopConveneAccount.setGrant")(
      ({
        runnerId,
        expectedDeviceId,
        allow,
      }: {
        runnerId: string;
        expectedDeviceId: string;
        allow: boolean;
      }) =>
        Effect.sync(() => {
          const session = sessions.get(runnerId);
          if (
            !allow &&
            session?.connectionId === "convene-desktop:" + expectedDeviceId + ":" + runnerId
          )
            retire(runnerId);
        }).pipe(
          Effect.andThen(
            run(() =>
              withAccount(async (account, token) => {
                if (account.deviceId !== expectedDeviceId || !account.directory)
                  throw new Error("Account changed.");
                if (!allow) {
                  retire(runnerId);
                  await runPromise(
                    saveAccount({
                      ...account,
                      directory: {
                        ...account.directory,
                        runners: account.directory.runners.map((r) =>
                          r.runner_id === runnerId ? { ...r, preauth: null } : r,
                        ),
                      },
                    }),
                  );
                }
                await conveneDesktopApi(account.base).changeGrant(account, token, runnerId, allow);
              }),
            ),
          ),
        ),
    ),
    list: run(async () => {
      const runners = await listComputers();
      return runners.map(({ ice_servers: _iceServers, preauth, ...runner }) => {
        const session = sessions.get(runner.runner_id);
        return {
          ...runner,
          ...(preauth !== undefined ? { authorized: !!preauth } : {}),
          transport: runner.transport === "CLOUD" ? "CLOUD" : null,
          sessionOpen: !!session && session.local.isOpen(),
        };
      });
    }),
    open: Effect.fn("DesktopConveneAccount.open")(
      ({ runnerId, expectedEnvironmentId, expectedDeviceId }: DesktopConveneOpenComputer) =>
        run((signal) =>
          withComputer(runnerId, expectedEnvironmentId, async (account, token, auth) => {
            const api = conveneDesktopApi(account.base);
            if (account.deviceId !== expectedDeviceId) throw new Error("Desktop account changed.");
            const prior = sessions.get(runnerId);
            if (prior) {
              prior.renewal?.stop();
              prior.local.close();
              sessions.delete(runnerId);
              if (prior.lease?.close) await prior.lease.close();
              else if (prior.lease) await api.close(prior.lease.sessionId, token);
            }
            const connectionId = `convene-desktop:${account.deviceId}:${runnerId}`;
            const register = (
              local: LocalSession,
              transport: DesktopConveneConnection["transport"],
              lease?: Lease,
            ) => {
              sessions.set(runnerId, {
                lease,
                connectionId,
                local,
                ...(auth
                  ? {
                      grantId: auth.permit.grant_id,
                      renewal: permitRenewal({
                        permit: auth.permit,
                        sessionId: lease?.sessionId ?? local.sessionId!,
                        transport,
                        expiresAt: local.expiresAt,
                        ...(lease ? { relayToken: lease.accessToken } : {}),
                      }),
                    }
                  : {}),
              });
              schedule();
              return {
                connectionId,
                ...(auth
                  ? { expectedEnvironmentId: EnvironmentId.make(auth.permit.environment_id) }
                  : {}),
                httpBaseUrl: local.httpBaseUrl,
                accessToken: local.accessToken,
                transport,
              };
            };

            const environmentId = auth?.permit.environment_id ?? expectedEnvironmentId;
            if (environmentId && token && (!auth || auth.permit.routes.includes("P2P"))) {
              const runners = account.directory?.runners ?? (await api.list(token));
              const capable = runners.find(
                (runner) =>
                  runner.runner_id === runnerId &&
                  runner.online &&
                  runner.capabilities?.includes(CONVENE_P2P_CAPABILITY),
              );
              if (capable) {
                const connect = (accessToken: string, target: ConveneRunner, signal: AbortSignal) =>
                  openConvenePeer({
                    runnerId,
                    environmentId,
                    ...(auth ? { authorization: auth } : {}),
                    iceServers: target.ice_servers ?? [],
                    ...(target.connection_id &&
                    target.capabilities?.includes(CONVENE_TRICKLE_CAPABILITY)
                      ? { trickleConnectionId: target.connection_id }
                      : {}),
                    baseUrl: account.base,
                    accessToken,
                    signal,
                  }).catch((cause: unknown) => {
                    if (isPeerUnavailable(cause)) return undefined;
                    throw cause;
                  });
                const peer = await connect(token, capable, signal);
                if (peer) {
                  try {
                    let generation = capable.connection_id;
                    const recover = async (abort: AbortSignal) => {
                      if (auth) throw new Error("Reopen the authorized connection.");
                      const accessToken = await recoveryToken(account, abort);
                      abort.throwIfAborted();
                      if (accessToken === undefined) return undefined;
                      const runner = (await api.list(accessToken)).find(
                        (entry) => entry.runner_id === runnerId,
                      );
                      if (
                        runner &&
                        (!runner.online || (generation && runner.connection_id === generation))
                      )
                        return undefined;
                      // A closed channel alone cannot distinguish revocation from a restart.
                      if (
                        !generation ||
                        !runner?.connection_id ||
                        !runner.capabilities?.includes(CONVENE_P2P_CAPABILITY)
                      )
                        throw new Error("No replacement Runner connection.");
                      const next = await connect(accessToken, runner, abort);
                      if (next) generation = runner.connection_id;
                      return next;
                    };
                    const local = await openConveneDesktopSession({
                      peer,
                      allowedOrigins,
                      recover: (abort) =>
                        recover(abort).catch(async (error: unknown) => {
                          if (!abort.aborted && isDenial(error)) {
                            await runPromise(
                              run(async () => {
                                if (abort.aborted) throw error;
                                const current = await requireAccount();
                                if (
                                  current.deviceId === account.deviceId &&
                                  current.base === account.base
                                )
                                  await refreshAccount(current);
                              }),
                            );
                          }
                          return retryRecovery(error);
                        }),
                    });
                    return register(local, "P2P");
                  } catch (cause) {
                    peer.close();
                    throw cause;
                  }
                }
              }
            }
            signal.throwIfAborted();
            const route = auth
              ? await api.authorized(auth, signal)
              : await api.open(runnerId, token, signal);
            const lease: Lease = route;
            try {
              signal.throwIfAborted();
              const local = await openConveneDesktopSession({
                ...route,
                allowedOrigins,
                onDescriptorDenied: () =>
                  auth
                    ? Promise.resolve()
                    : runPromise(
                        run(async () => {
                          const session = sessions.get(runnerId);
                          if (session?.lease !== route || !session.local.isOpen()) return;
                          const current = await requireAccount();
                          if (
                            current.deviceId === account.deviceId &&
                            current.base === account.base &&
                            route.expiresAt > (await runPromise(Clock.currentTimeMillis))
                          )
                            await refreshAccount(current);
                        }),
                      ),
              });
              return register(local, "CLOUD", route);
            } catch (error) {
              await (lease.close?.() ?? api.close(route.sessionId, token)).catch(() => {});
              throw error;
            }
          }),
        ),
    ),
    close: Effect.fn("DesktopConveneAccount.close")(
      (runnerId: string, expectedHttpBaseUrl?: string) =>
        run(async () => {
          const existing = sessions.get(runnerId);
          if (
            !existing ||
            (expectedHttpBaseUrl !== undefined &&
              existing.local.httpBaseUrl !== expectedHttpBaseUrl)
          )
            return;
          existing.renewal?.stop();
          await existing.local.drain();
          sessions.delete(runnerId);
          schedule();
          const lease = existing.lease;
          if (lease?.close) await lease.close();
          else if (lease) {
            await withAccount(async (account, token) => {
              await conveneDesktopApi(account.base).close(lease.sessionId, token);
            });
          }
        }),
    ),
  });
});

export const layer = Layer.effect(DesktopConveneAccount, make);
