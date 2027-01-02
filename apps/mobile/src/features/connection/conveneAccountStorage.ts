import type { Directory } from "@t3tools/client-runtime/convene-preauth";
import type { ConveneRunnerPreference } from "@t3tools/client-runtime/convene-computer-directory";

import type { ConveneIdentity } from "./conveneAccountApi";

export const CONVENE_ACCOUNT_STORAGE = "c3code.convene.account.v1";
export const CONVENE_AUTH_STORAGE = "c3code.convene.pending-auth.v1";

export type ConveneContinuation = {
  readonly runnerId: string;
  readonly threadId?: string | undefined;
};

export type PendingConveneAuth = {
  readonly base: string;
  readonly verifier: string;
  readonly state: string;
  readonly expiresAt: number;
  readonly target?: ConveneContinuation | undefined;
  readonly returnToHome?: boolean | undefined;
  readonly platformData?: boolean | undefined;
  readonly upgradeDeviceId?: string | undefined;
};

export function pendingConveneAuth(
  raw: string | null,
  now = Date.now(),
): PendingConveneAuth | null {
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as PendingConveneAuth;
    return parsed.expiresAt > now &&
      typeof parsed.state === "string" &&
      typeof parsed.verifier === "string" &&
      typeof parsed.base === "string"
      ? parsed
      : null;
  } catch {
    return null;
  }
}

export function conveneInitialAuthPath(url: string, pending: PendingConveneAuth | null) {
  if (!pending || new URL(url).searchParams.get("state") !== pending.state) return null;
  if (pending.platformData) return null;
  const target = pending.target;
  if (!target) return pending.returnToHome ? null : "t3code-convene://settings/convene";
  const params = new URLSearchParams({ platform: pending.base, runnerId: target.runnerId });
  if (target.threadId) params.set("threadId", target.threadId);
  return `t3code-convene://connections/convene?${params}`;
}

export type DeviceGrant = {
  readonly base: string;
  readonly identity: ConveneIdentity;
  readonly refreshToken: string;
};

export type SavedConveneAccount = DeviceGrant & {
  readonly pushDisabled?: boolean;
  readonly preferences: Readonly<Record<string, ConveneRunnerPreference>>;
  readonly platformData?: boolean;
};

export function platformAccountKey(account: SavedConveneAccount) {
  return JSON.stringify([account.base, account.identity.user_id, account.identity.device_id]);
}

export type ConveneAccountStorage = {
  readonly directory?: Directory;
  readonly preferredBase?: string;
  readonly account?: SavedConveneAccount;
  readonly revoking?: ReadonlyArray<DeviceGrant>;
};

export function readConveneAccountStorage(raw: string | null): ConveneAccountStorage {
  return raw === null ? {} : (JSON.parse(raw) as ConveneAccountStorage);
}

export function conveneDeviceRoutePrefix(deviceId: string) {
  return `convene-device:${deviceId}:`;
}
