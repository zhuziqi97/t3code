import * as Schema from "effect/Schema";
import { ConnectionBlockedError } from "@t3tools/client-runtime/connection";
import {
  conveneApi,
  ConveneHttpError,
  type ConveneAccess,
  type ConveneRunner,
} from "./conveneAccountApi";
import type { SavedConveneAccount } from "./conveneAccountStorage";

class AuthorizationEnded extends Schema.TaggedError<AuthorizationEnded>()(
  "AuthorizationEnded",
  {},
) {}
export const isAuthorizationEnded = Schema.is(AuthorizationEnded);
export const isConveneHttpError = Schema.is(ConveneHttpError);
const isConnectionBlocked = Schema.is(ConnectionBlockedError);

export function connectionFailure(error: unknown) {
  if (isAuthorizationEnded(error)) return "revoked";
  // HTTP messages come from the server. Only match Expo's native fetch wrapper on transport errors.
  if (isConveneHttpError(error)) return "unavailable";
  if (
    (error instanceof TypeError &&
      ["Network request failed", "Failed to fetch"].includes(error.message)) ||
    (error instanceof Error &&
      (error.name === "AbortError" || error.message.startsWith("fetch failed: ")))
  )
    return "network";
  return "unavailable";
}

export type PeerState = "active" | "closed" | "cancelled" | "expired" | "ice-failed";
export type RunnerConnectionIssue = number | "network" | "connecting" | null;

export function expiredConveneRoutes(
  relays: ReadonlyMap<string, { expiresAt: number; transport: "CLOUD" | "PLATFORM" | "P2P" }>,
  now: number,
) {
  return [...relays].flatMap(([id, relay]) =>
    relay.transport !== "PLATFORM" && relay.expiresAt <= now ? [id] : [],
  );
}

export function nextConveneRelayExpiry(
  relays: ReadonlyMap<string, { expiresAt: number; transport: "CLOUD" | "PLATFORM" | "P2P" }>,
  now: number,
) {
  const deadline = Math.min(
    ...[...relays.values()]
      .filter((relay) => relay.transport !== "PLATFORM" && relay.expiresAt > now)
      .map((relay) => relay.expiresAt),
  );
  return Number.isFinite(deadline) ? deadline : null;
}

export function unusableConveneRoutes(
  relays: ReadonlyMap<string, { expiresAt: number; transport: "CLOUD" | "PLATFORM" | "P2P" }>,
  preferences: SavedConveneAccount["preferences"],
  now: number,
  knownRunners?: ReadonlySet<string>,
) {
  return [...relays].flatMap(([id]) =>
    preferences[id]?.disabled || (knownRunners && !knownRunners.has(id)) ? [id] : [],
  );
}

// Publish the fresh list and its pending routes together. Old relay handles stay
// available for cleanup, but cannot satisfy a handoff until registration succeeds.
export async function refreshRunnerConnections(
  usable: readonly ConveneRunner[],
  relays: ReadonlyMap<
    string,
    {
      expiresAt: number;
      transport: ConveneRunner["transport"] | "P2P";
      connectionId: string | null;
      readonly peerState?: () => PeerState;
      readonly sessionEnded?: boolean;
      readonly platformFallback?: boolean;
    }
  >,
  failedRoutes: ReadonlySet<string>,
  connect: (runner: ConveneRunner) => Promise<unknown>,
  update: (unreachable: ReadonlyMap<string, RunnerConnectionIssue>) => void,
  manualRetry = new Map<string, RunnerConnectionIssue>(),
  retryRunnerId?: string,
) {
  const pending = usable.filter((runner) => {
    if (retryRunnerId !== undefined) return runner.runner_id === retryRunnerId;
    if (manualRetry.has(runner.runner_id)) return false;
    const prior = relays.get(runner.runner_id);
    if (prior?.transport === "P2P") {
      const state = prior.peerState?.();
      if (state === "ice-failed" || state === "expired") return true;
      // A closed session alone cannot distinguish revocation from a Runner restart.
      if (state === "closed")
        return (
          prior.connectionId !== null &&
          runner.connection_id !== null &&
          prior.connectionId !== runner.connection_id
        );
      return state === "active" && prior.expiresAt <= Date.now();
    }
    if (prior?.transport === "CLOUD")
      return prior.expiresAt <= Date.now() || prior.sessionEnded === true;
    const sameConnection = prior?.connectionId === runner.connection_id;
    if (
      runner.transport === "CLOUD" &&
      prior?.transport === "PLATFORM" &&
      prior.platformFallback === true &&
      sameConnection &&
      prior.expiresAt > Date.now() + 60_000 &&
      !failedRoutes.has(runner.runner_id)
    )
      return false;
    return (
      !prior ||
      prior.expiresAt <= Date.now() + 60_000 ||
      prior.transport !== runner.transport ||
      !sameConnection ||
      failedRoutes.has(runner.runner_id)
    );
  });
  const unreachable = new Map<string, RunnerConnectionIssue>(manualRetry);
  for (const runner of pending) unreachable.set(runner.runner_id, "connecting");
  update(new Map(unreachable));
  await Promise.all(
    pending.map(async (runner) => {
      try {
        await connect(runner);
        manualRetry.delete(runner.runner_id);
        unreachable.delete(runner.runner_id);
      } catch (error) {
        const issue = isConveneHttpError(error)
          ? error.status
          : isConnectionBlocked(error) && error.reason === "authentication"
            ? 401
            : connectionFailure(error) === "network"
              ? "network"
              : null;
        // A directory refresh must not start a second grant after an ambiguous handoff.
        manualRetry.set(
          runner.runner_id,
          isConveneHttpError(error) && error.code === "P2P_REJECT" && issue !== 401 && issue !== 403
            ? null
            : issue,
        );
        unreachable.set(runner.runner_id, issue);
      }
      update(new Map(unreachable));
    }),
  );
  return unreachable;
}

// Computer discovery and platform reads share a refresh only within the same phone grant.
export function createConveneAccess(
  active: () => SavedConveneAccount | undefined,
  generation: () => number,
  capabilities = false,
) {
  let access: ConveneAccess | null = null;
  let accessRefresh: { version: number; result: Promise<ConveneAccess> } | undefined;
  function checkAccount(account: SavedConveneAccount, version: number) {
    const current = active();
    if (
      version !== generation() ||
      !current ||
      current.base !== account.base ||
      current.identity.user_id !== account.identity.user_id ||
      current.identity.device_id !== account.identity.device_id ||
      current.refreshToken !== account.refreshToken
    ) {
      throw new AuthorizationEnded();
    }
  }

  async function obtainAccess(
    account: SavedConveneAccount,
    version: number,
    rejected?: ConveneAccess,
  ) {
    checkAccount(account, version);
    if (accessRefresh?.version === version) return accessRefresh.result;
    if (access && access !== rejected && Date.parse(access.expires_at) > Date.now() + 60_000) {
      return access;
    }
    const result = conveneApi(account.base)
      .refresh(account.identity.device_id, account.refreshToken)
      .then(
        (credential) => {
          checkAccount(account, version);
          if (
            credential.device_id !== account.identity.device_id ||
            credential.user_id !== account.identity.user_id
          ) {
            throw new AuthorizationEnded();
          }
          access = credential;
          return credential;
        },
        (error: unknown) => {
          if (isConveneHttpError(error) && error.status === 401) throw new AuthorizationEnded();
          throw error;
        },
      )
      .finally(() => {
        if (accessRefresh?.result === result) accessRefresh = undefined;
      });
    accessRefresh = { version, result };
    return result;
  }

  async function withConvenePlatformAccess<T>(
    account: SavedConveneAccount,
    request: (base: string, token: string) => Promise<T>,
  ): Promise<T> {
    const version = generation();
    const read = (credential: ConveneAccess) => {
      checkAccount(account, version);
      return request(account.base, credential.access_token);
    };
    try {
      const credential = await obtainAccess(account, version);
      const result = await read(credential).catch(async (error) => {
        if (!isConveneHttpError(error) || error.status !== 401) throw error;
        return read(await obtainAccess(account, version, credential));
      });
      checkAccount(account, version);
      return result;
    } catch (error) {
      if (isAuthorizationEnded(error)) {
        throw new ConveneHttpError({ status: 401, message: "" });
      }
      throw error;
    }
  }

  async function listRunners(account: SavedConveneAccount, version: number) {
    const api = conveneApi(account.base);
    let credential = await obtainAccess(account, version);
    const list = () => {
      checkAccount(account, version);
      return api.list(credential.access_token, capabilities);
    };
    const runners = await list().catch(async (error) => {
      if (!isConveneHttpError(error) || error.status !== 401) throw error;
      credential = await obtainAccess(account, version, credential);
      return list();
    });
    const token = credential.access_token;
    return { runners, token };
  }
  return {
    get credential() {
      return access;
    },
    set credential(value: ConveneAccess | null) {
      access = value;
    },
    checkAccount,
    obtainAccess,
    listRunners,
    withConvenePlatformAccess,
  };
}
