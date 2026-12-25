import type {
  DesktopConveneAccount as Account,
  DesktopConveneComputer,
  DesktopConveneConnection,
} from "@t3tools/contracts";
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
  { detail: Schema.String },
) {
  override get message() {
    return this.detail;
  }
}

export class DesktopConveneAccount extends Context.Service<
  DesktopConveneAccount,
  {
    readonly liveConnections: Effect.Effect<ReadonlyMap<string, string>>;
    readonly get: Effect.Effect<Account | null, DesktopConveneAccountError>;
    readonly signIn: (base: string) => Effect.Effect<Account | null, DesktopConveneAccountError>;
    readonly signOut: Effect.Effect<void, DesktopConveneAccountError>;
    readonly list: Effect.Effect<ReadonlyArray<DesktopConveneComputer>, DesktopConveneAccountError>;
    readonly open: (
      runnerId: string,
    ) => Effect.Effect<DesktopConveneConnection, DesktopConveneAccountError>;
    readonly close: (runnerId: string) => Effect.Effect<void, DesktopConveneAccountError>;
  }
>()("@t3tools/desktop/app/DesktopConveneAccount") {}

function publicAccount(account: StoredConveneAccount | null): Account | null {
  if (account === null) return null;
  const { base, deviceId, username, displayName } = account;
  return { base, deviceId, username, displayName };
}

const isHttpError = Schema.is(ConveneDesktopHttpError);
const isUnauthorized = (cause: unknown) =>
  isHttpError(cause) && (cause.status === 401 || cause.status === 403);

const StoredAccountJson = Schema.fromJsonString(StoredConveneAccount);
const decodeAccount = Schema.decodeUnknownEffect(StoredAccountJson);
const encodeAccount = Schema.encodeEffect(StoredAccountJson);

const make = Effect.gen(function* () {
  const runPromise = Effect.runPromiseWith(yield* Effect.context());
  const env = yield* DesktopEnvironment.DesktopEnvironment;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const storage = yield* ElectronSafeStorage.ElectronSafeStorage;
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
      readonly sessionId: string;
      readonly connectionId: string;
      readonly expiresAt: number;
      readonly local: Awaited<ReturnType<typeof openConveneDesktopSession>>;
    }
  >();
  let access: AccountAccess | null = null;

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
    for (const session of sessions.values()) session.local.close();
    sessions.clear();
    access = null;
  };

  yield* Effect.addFinalizer(() => Effect.sync(clearLocalSessions));

  const run = <A>(action: (signal: AbortSignal) => Promise<A>) =>
    Effect.tryPromise({
      try: action,
      catch: (cause) =>
        new DesktopConveneAccountError({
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

  async function withAccount<A>(
    action: (account: StoredConveneAccount, token: string) => Promise<A>,
  ) {
    const account = await requireAccount();
    if (
      !access ||
      Date.parse(access.expires_at) <= (await runPromise(Clock.currentTimeMillis)) + 5_000
    ) {
      try {
        access = await conveneDesktopApi(account.base).refresh(account);
      } catch (error) {
        if (isUnauthorized(error)) clearLocalSessions();
        throw error;
      }
    }
    return await action(account, access.access_token);
  }

  return DesktopConveneAccount.of({
    liveConnections: Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      return new Map(
        [...sessions.values()].flatMap(({ connectionId, expiresAt, local }) =>
          expiresAt > now && local.isOpen() ? [[connectionId, local.httpBaseUrl]] : [],
        ),
      );
    }),
    get: run(async () => publicAccount(await runPromise(readAccount))),
    signIn: Effect.fn("DesktopConveneAccount.signIn")((baseValue: string) =>
      run(async (signal) => {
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
          AbortSignal.any([signal, AbortSignal.timeout(180_000)]),
        );
        if (!consent) return null;
        const api = conveneDesktopApi(base);
        const grant = await api.exchange(consent);
        const account = {
          base,
          deviceId: grant.device_id,
          username: grant.username,
          displayName: grant.display_name,
          refreshToken: grant.refresh_token,
        };
        try {
          await runPromise(saveAccount(account));
        } catch (error) {
          await api.logout(account).catch(() => {});
          throw error;
        }
        access = grant;
        return publicAccount(account);
      }),
    ),
    signOut: run(async () => {
      const account = await requireAccount();
      await Promise.all([...sessions.values()].map(({ local }) => local.drain()));
      clearLocalSessions();
      try {
        await conveneDesktopApi(account.base).logout(account);
      } catch (error) {
        if (!isUnauthorized(error)) throw error;
      }
      await runPromise(fs.remove(accountPath, { force: true }));
    }),
    list: run(() =>
      withAccount(async (account, token) => {
        const runners = await conveneDesktopApi(account.base).list(token);
        const now = await runPromise(Clock.currentTimeMillis);
        return runners.map((runner) => {
          const session = sessions.get(runner.runner_id);
          return {
            ...runner,
            transport: runner.transport === "CLOUD" ? "CLOUD" : null,
            sessionOpen: !!session && session.expiresAt > now && session.local.isOpen(),
          };
        });
      }),
    ),
    open: Effect.fn("DesktopConveneAccount.open")((runnerId: string) =>
      run(() =>
        withAccount(async (account, token) => {
          const api = conveneDesktopApi(account.base);
          const prior = sessions.get(runnerId);
          if (prior) {
            prior.local.close();
            await api.close(prior.sessionId, token);
            sessions.delete(runnerId);
          }
          const route = await api.open(runnerId, token);
          try {
            const local = await openConveneDesktopSession({ ...route, allowedOrigins });
            const connectionId = `convene-desktop:${account.deviceId}:${runnerId}`;
            sessions.set(runnerId, {
              sessionId: route.sessionId,
              connectionId,
              expiresAt: route.expiresAt,
              local,
            });
            return {
              connectionId,
              httpBaseUrl: local.httpBaseUrl,
              accessToken: local.accessToken,
              transport: "CLOUD",
            };
          } catch (error) {
            await api.close(route.sessionId, token).catch(() => {});
            throw error;
          }
        }),
      ),
    ),
    close: Effect.fn("DesktopConveneAccount.close")((runnerId: string) =>
      run(async () => {
        const existing = sessions.get(runnerId);
        if (!existing) return;
        await existing.local.drain();
        await withAccount(async (account, token) => {
          await conveneDesktopApi(account.base).close(existing.sessionId, token);
        });
        sessions.delete(runnerId);
      }),
    ),
  });
});

export const layer = Layer.effect(DesktopConveneAccount, make);
