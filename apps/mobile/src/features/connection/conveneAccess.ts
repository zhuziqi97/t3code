import * as Schema from "effect/Schema";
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

export function connectionFailure(error: unknown) {
  if (isAuthorizationEnded(error)) return "revoked";
  if (
    (error instanceof TypeError &&
      ["Network request failed", "Failed to fetch"].includes(error.message)) ||
    (error instanceof Error && error.name === "AbortError")
  )
    return "network";
  return "unavailable";
}

export type RunnerFailure = number | "network" | null;

export function unreachableRunners(
  usable: readonly ConveneRunner[],
  attempts: readonly PromiseSettledResult<unknown>[],
) {
  const unreachable = new Map<string, RunnerFailure>();
  for (const [index, attempt] of attempts.entries()) {
    if (attempt.status === "rejected") {
      const status = isConveneHttpError(attempt.reason)
        ? attempt.reason.status
        : connectionFailure(attempt.reason) === "network"
          ? "network"
          : null;
      unreachable.set(usable[index]!.runner_id, status);
    }
  }
  return unreachable;
}

// Computer discovery and platform reads share a refresh only within the same phone grant.
export function createConveneAccess(
  active: () => SavedConveneAccount | undefined,
  generation: () => number,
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
      return api.list(credential.access_token);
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
    listRunners,
    withConvenePlatformAccess,
  };
}
