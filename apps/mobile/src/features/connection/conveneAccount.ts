import {
  findAuthorization,
  permitTimer,
  permitRenewal,
  type PermitRenewal,
  type Authorization,
  grantRequest,
  updateDirectory,
  type Directory,
} from "@t3tools/client-runtime/convene-preauth";
import { revokeMobileAiSharing } from "@t3tools/client-runtime/mobile-ai-sharing";
import {
  connectionRouteId,
  connectionRoutes,
  strictTxyMode,
} from "@t3tools/client-runtime/connection";
import type { ConveneRunnerPreference } from "@t3tools/client-runtime/convene-computer-directory";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ConveneMobileInboxSummary } from "@t3tools/contracts/conveneMobile";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Base64Url from "effect/encoding/Base64Url";
import {
  createConveneAccess,
  connectionFailure,
  expiredConveneRoutes,
  nextConveneRelayExpiry,
  refreshRunnerConnections,
  unusableConveneRoutes,
  type PeerState,
  type RunnerConnectionIssue,
} from "./conveneAccess";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import Constants from "expo-constants";
import { requireOptionalNativeModule } from "expo";
import { openMobileRoute, type MobilePeer } from "./convenePeer";
import * as Crypto from "expo-crypto";
import * as Device from "expo-device";
import * as Network from "expo-network";
import * as SecureStore from "expo-secure-store";
import * as WebBrowser from "expo-web-browser";
import { useSyncExternalStore } from "react";
import { backgroundPush } from "./conveneBackgroundPushNative";
import { AppState, Linking, Platform } from "react-native";

import { environmentCatalog } from "../../connection/catalog";
import { closeConveneConnection, registerConveneConnection } from "../../connection/onboarding";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentSession } from "../../state/session";
import {
  CONVENE_CALLBACK,
  PUBLIC_CONVENE_URL,
  conveneApi,
  createConveneCloudSessionCheck,
  convenePlatformUrl,
  fetchConvene,
  parseConveneCallback,
  isConveneAuthCallback,
  type ConveneRunner,
} from "./conveneAccountApi";
import { createConveneInboxSummary } from "./conveneInboxSummary";
import {
  conveneCloudRelayRecovery,
  createConveneCloudObserver,
  createConveneRecovery,
  hasUsableConveneComputer,
  rememberObservedComputers,
  type ConveneCloudStatus,
} from "./conveneComputers";
import {
  CONVENE_ACCOUNT_STORAGE,
  CONVENE_AUTH_STORAGE,
  conveneInitialAuthPath,
  pendingConveneAuth,
  type ConveneContinuation,
  type PendingConveneAuth,
  conveneDeviceRoutePrefix,
  readConveneAccountStorage,
  platformAccountKey,
  type ConveneAccountStorage,
  type SavedConveneAccount,
} from "./conveneAccountStorage";

export const defaultConvenePlatform =
  convenePlatformUrl(Constants.expoConfig?.extra?.convenePlatformUrl, __DEV__) ??
  PUBLIC_CONVENE_URL;

type Relay = {
  environmentId: EnvironmentId;
  sessionId: string;
  connectionId: string | null;
  transport: "CLOUD" | "PLATFORM" | "P2P";
  closeSession?: () => Promise<void>;
  grantId?: string;
  renewal?: PermitRenewal;
  peerState?: () => PeerState;
  expiresAt: number;
  cloudStatus?: ConveneCloudStatus;
  sessionEnded?: boolean;
  platformFallback?: true;
};

type AccountView = {
  preferredBase: string | null;
  ready: boolean;
  account: SavedConveneAccount | null;
  runners: ReadonlyArray<ConveneRunner>;
  runnersLoaded: boolean;
  relays: ReadonlyMap<string, Relay>;
  unreachable: ReadonlyMap<string, RunnerConnectionIssue>;
  observedOnlineAt: ReadonlyMap<string, string>;
  refreshing: boolean;
  homeLanding: "pending" | "environments" | null;
  issue: "unavailable" | "network" | "revoked" | "logout-pending" | "authorization" | null;
};

let view: AccountView = {
  preferredBase: null,
  ready: false,
  account: null,
  runners: [],
  runnersLoaded: false,
  relays: new Map(),
  unreachable: new Map(),
  observedOnlineAt: new Map(),
  refreshing: false,
  homeLanding: null,
  issue: null,
};
let revokedEnvironments = new Set<EnvironmentId>();
let saved: ConveneAccountStorage = {};
let loading: Promise<void> | undefined;
let refreshInFlight: Promise<void> | undefined;
let operations = Promise.resolve();
let epoch = 0;
let authAttempt = 0;
let liveAuthState: string | null | undefined;
let authWrites = Promise.resolve();
let lastCallback: { url: string; result: Promise<boolean> } | undefined;

const routeSubscriptions = new Map<string, () => void>();
const cloudChecks = new Map<string, ReturnType<typeof createConveneCloudSessionCheck>>();
let manualRetryRunners = new Map<string, RunnerConnectionIssue>();
const opening = new Map<string, AbortController>();
const runnerRemovals = new Map<string, Promise<void>>();
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
const recovery = createConveneRecovery(requestAccountRefresh);
let online = true;
let active = false;
const renewals = permitTimer(requestAccountRefresh);
function scheduleRenewals() {
  if (active && online)
    renewals.arm(
      [...view.relays.values()].filter((r) => !r.sessionEnded),
      Date.now(),
    );
  else renewals.clear();
}
function deferRenewals() {
  for (const relay of view.relays.values()) relay.renewal?.defer(Date.now(), Math.random());
}
const failedRoutes = recovery.failed;
const retiredRoutes = new Set<string>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const snapshot = () => view;

const peer = Platform.OS === "android" ? requireOptionalNativeModule<MobilePeer>("C3Peer") : null;
const access = createConveneAccess(
  () => saved.account,
  () => epoch,
  peer !== null,
);
const { checkAccount } = access;
export const withConvenePlatformAccess = access.withConvenePlatformAccess;

const inboxSummary = createConveneInboxSummary((account) =>
  withConvenePlatformAccess(account, (base, token) =>
    fetchConvene<ConveneMobileInboxSummary>(base + "/api/v1/inbox/summary", undefined, token),
  ),
);

export function useConveneInboxSummary() {
  return useSyncExternalStore(inboxSummary.subscribe, inboxSummary.snapshot);
}

export function useConveneInboxBadge() {
  return useSyncExternalStore(inboxSummary.subscribe, inboxSummary.badge);
}

export const refreshConveneInboxSummary = inboxSummary.refresh;
export const readConveneMention = inboxSummary.readMention;

export function takeConveneHomeLanding() {
  if (view.homeLanding !== "environments") return false;
  publish({ homeLanding: null });
  return true;
}

export function useConveneAccount() {
  return useSyncExternalStore(subscribe, snapshot);
}

export function readConveneSharingIdentity(): string | null | undefined {
  if (!view.ready) return undefined;
  return view.account ? platformAccountKey(view.account) : null;
}

export function useRevokedConveneEnvironment(environmentId: EnvironmentId | null) {
  return useSyncExternalStore(
    subscribe,
    () => view.account === null && environmentId !== null && revokedEnvironments.has(environmentId),
  );
}

function publish(changes: Partial<AccountView>) {
  view = { ...view, ...changes };
  for (const listener of listeners) listener();
}

function serialize<T>(work: () => Promise<T>): Promise<T> {
  const result = operations.then(work);
  operations = result.then(
    () => {},
    () => {},
  );
  return result;
}

async function store(next: ConveneAccountStorage) {
  await SecureStore.setItemAsync(CONVENE_ACCOUNT_STORAGE, JSON.stringify(next));
  saved = next;
}

async function readyCatalog() {
  const atom = environmentCatalog.catalogValueAtom;
  const value = appAtomRegistry.get(atom);
  if (value.isReady) return value;
  return new Promise<typeof value>((resolve) => {
    const stop = appAtomRegistry.subscribe(atom, (catalog) => {
      if (!catalog.isReady) return;
      stop();
      resolve(catalog);
    });
  });
}

async function removeRoutes(matches: (routeId: string) => boolean, retiring = false) {
  const { entries } = await readyCatalog();
  let failure: unknown;
  for (const [environmentId, entry] of entries) {
    const routes = connectionRoutes(entry);
    for (const route of routes) {
      const routeId = connectionRouteId(route.target);
      if (!matches(routeId)) continue;
      // Revocation must not silently dial another saved address on the same computer.
      if (retiring && routes.length > 1 && entry.enabled) {
        const disabled = await runAtomCommand(
          appAtomRegistry,
          environmentCatalog.setEnabled,
          { environmentId, enabled: false },
          { reportFailure: false },
        );
        if (disabled._tag === "Failure") failure ??= Cause.squash(disabled.cause);
      }
      const result = await runAtomCommand(
        appAtomRegistry,
        strictTxyMode(route) ? closeConveneConnection : environmentCatalog.removeRoute,
        { environmentId, routeId },
        { reportFailure: false },
      );
      if (result._tag !== "Failure") continue;
      const error = Cause.squash(result.cause);
      if (
        typeof error === "object" &&
        error !== null &&
        "_tag" in error &&
        error._tag === "EnvironmentNotRegisteredError"
      )
        continue;
      failure ??= error;
    }
  }
  if (failure !== undefined) throw failure;
}

async function retryRetiredRoutes() {
  const results = await Promise.allSettled(
    [...retiredRoutes].map(async (prefix) => {
      await removeRoutes((routeId) => routeId.startsWith(prefix), true);
      retiredRoutes.delete(prefix);
    }),
  );
  const failure = results.find((result) => result.status === "rejected");
  if (failure?.status === "rejected") throw failure.reason;
}

function setAccount(
  account: SavedConveneAccount | null,
  issue: AccountView["issue"] = null,
  homeLanding: AccountView["homeLanding"] = null,
) {
  if (
    view.ready &&
    readConveneSharingIdentity() !== (account ? platformAccountKey(account) : null)
  ) {
    void revokeMobileAiSharing().catch(() => {});
  }
  if (issue !== "revoked") revokedEnvironments.clear();
  access.credential = null;
  inboxSummary.setAccount(account);
  renewals.clear();
  for (const relay of view.relays.values()) {
    relay.renewal?.stop();
    void relay.closeSession?.();
  }
  for (const stop of routeSubscriptions.values()) stop();
  routeSubscriptions.clear();
  cloudChecks.clear();
  manualRetryRunners = new Map();
  clearTimeout(expiryTimer);
  recovery.reset();
  if (saved.revoking?.length) recovery.schedule();
  publish({
    ready: true,
    account,
    runners: [],
    runnersLoaded: false,
    relays: new Map(),
    unreachable: new Map(),
    observedOnlineAt: new Map(),
    homeLanding,
    issue,
  });
}

function load() {
  return (loading ??= (async () => {
    try {
      saved = readConveneAccountStorage(await SecureStore.getItemAsync(CONVENE_ACCOUNT_STORAGE));
      publish({ preferredBase: convenePlatformUrl(saved.preferredBase, __DEV__) });
      setAccount(saved.account ?? null, saved.revoking?.length ? "logout-pending" : null);
    } catch {
      setAccount(null, "unavailable");
    }
  })());
}

async function flushRevocations() {
  const pending = saved.revoking ?? [];
  if (pending.length === 0) return;
  const results = await Promise.allSettled(
    pending.map(({ base, identity, refreshToken }) =>
      conveneApi(base).logout(identity.device_id, refreshToken),
    ),
  );
  const revoking = pending.filter((_, index) => results[index]?.status === "rejected");
  if (revoking.length !== pending.length) await store({ ...saved, revoking });
  if (!view.account && revoking.length === 0) publish({ issue: null });
}

async function retire(account: SavedConveneAccount, issue: AccountView["issue"], revoke: boolean) {
  await store({
    ...(saved.preferredBase === undefined ? {} : { preferredBase: saved.preferredBase }),
    revoking: revoke ? [...(saved.revoking ?? []), account] : (saved.revoking ?? []),
  });
  setAccount(null, issue);
  await backgroundPush?.stop();
  retiredRoutes.add(conveneDeviceRoutePrefix(account.identity.device_id));
}

export async function signOutConvene() {
  await load();
  authAttempt += 1;
  publish({ homeLanding: null });
  liveAuthState = null;
  lastCallback = undefined;
  epoch += 1;
  for (const attempt of opening.values()) attempt.abort();
  await withAuthStorage(() => SecureStore.deleteItemAsync(CONVENE_AUTH_STORAGE));
  await serialize(async () => {
    if (!saved.account) return;
    await retire(saved.account, "logout-pending", true);
    await Promise.all([retryRetiredRoutes(), flushRevocations()]);
  });
}

function withAuthStorage<T>(work: () => Promise<T>): Promise<T> {
  const result = authWrites.then(work);
  authWrites = result.then(
    () => {},
    () => {},
  );
  return result;
}

async function readPendingAuthorization() {
  const encoded = await SecureStore.getItemAsync(CONVENE_AUTH_STORAGE);
  const pending = pendingConveneAuth(encoded);
  if (encoded !== null && pending === null) await SecureStore.deleteItemAsync(CONVENE_AUTH_STORAGE);
  return pending;
}

export function consumeConveneAuthCallback(url: string): Promise<boolean> {
  if (!isConveneAuthCallback(url)) return Promise.resolve(false);
  if (lastCallback?.url === url) return lastCallback.result;
  const attempt = authAttempt;
  const result = (async () => {
    const exchange = await withAuthStorage(async () => {
      const pending = await readPendingAuthorization();
      if (
        !pending ||
        (liveAuthState !== undefined && liveAuthState !== pending.state) ||
        new URL(url).searchParams.get("state") !== pending.state
      )
        return null;
      liveAuthState = null;
      await SecureStore.deleteItemAsync(CONVENE_AUTH_STORAGE);
      const code = parseConveneCallback(url, pending.state);
      return code === null ? null : { pending, code };
    });
    if (!exchange || attempt !== authAttempt) return false;
    await load();
    const { base, verifier, upgradeDeviceId, platformData } = exchange.pending;
    const upgradingAccount = upgradeDeviceId ? saved.account : undefined;
    if (
      upgradeDeviceId &&
      (upgradingAccount?.base !== base || upgradingAccount.identity.device_id !== upgradeDeviceId)
    )
      return false;
    const api = conveneApi(base);
    const { refresh_token: refreshToken, ...authenticated } = await api.exchange(
      exchange.code,
      verifier,
      upgradingAccount
        ? {
            device_id: upgradingAccount.identity.device_id,
            refresh_token: upgradingAccount.refreshToken,
          }
        : undefined,
    );
    const { device_id, user_id, username, display_name } = authenticated;
    if (upgradingAccount) {
      return serialize(async () => {
        const current = saved.account;
        if (attempt !== authAttempt || current?.identity.device_id !== upgradeDeviceId)
          return false;
        if (
          !current ||
          device_id !== upgradeDeviceId ||
          user_id !== current.identity.user_id ||
          !authenticated.platform_data
        ) {
          throw new Error("Convene did not approve access to messages and issues");
        }
        const account = { ...current, platformData: authenticated.platform_data };
        await store({ ...saved, account });
        access.credential = authenticated;
        inboxSummary.setAccount(account);
        publish({ account, issue: null });
        void refreshConveneInboxSummary();
        return true;
      });
    }
    if (platformData && !authenticated.platform_data) {
      await api.logout(device_id, refreshToken);
      throw new Error("Convene did not approve access to messages and issues");
    }
    if (attempt === authAttempt) {
      epoch += 1;
      for (const pending of opening.values()) pending.abort();
    }
    const stored = await serialize(async () => {
      if (attempt !== authAttempt) return false;
      const prior = saved.account;
      const preferences =
        prior?.base === base && prior.identity.user_id === user_id ? prior.preferences : {};
      if (prior) {
        await retire(prior, "logout-pending", true);
        await retryRetiredRoutes();
      }
      const account = {
        base,
        refreshToken,
        preferences,
        platformData: authenticated.platform_data === true,
        identity: { device_id, user_id, username, display_name },
      };
      await store({ ...saved, account });
      setAccount(
        account,
        null,
        !exchange.pending.target && exchange.pending.returnToHome ? "pending" : null,
      );
      access.credential = authenticated;
      return true;
    });
    if (!stored) {
      await api.logout(device_id, refreshToken);
      return false;
    }
    requestAccountRefresh();
    void refreshConveneInboxSummary();
    return true;
  })();
  lastCallback = { url, result };
  return result;
}

export async function resumeConveneAuthLink(url: string) {
  if (!isConveneAuthCallback(url)) return null;
  const pending = await withAuthStorage(readPendingAuthorization);
  const path = conveneInitialAuthPath(url, pending);
  void consumeConveneAuthCallback(url).catch(() => publish({ issue: "authorization" }));
  return { path };
}

export async function signInConvene(
  rawBase: string,
  options?: {
    readonly target?: ConveneContinuation;
    readonly returnToHome?: boolean;
    readonly platformData?: boolean;
    readonly upgradeDeviceId?: string;
  },
) {
  const base = convenePlatformUrl(rawBase, __DEV__);
  if (!base) throw new Error("Invalid Convene platform address");
  await load();
  const attempt = ++authAttempt;
  publish({ homeLanding: null, issue: null });
  liveAuthState = null;
  lastCallback = undefined;
  await withAuthStorage(() => SecureStore.deleteItemAsync(CONVENE_AUTH_STORAGE));
  await serialize(async () => {
    if (attempt !== authAttempt) return;
    await store({ ...saved, preferredBase: base });
    publish({ preferredBase: base });
  });
  const verifier = Base64Url.encode(await Crypto.getRandomBytesAsync(32));
  const state = Base64Url.encode(await Crypto.getRandomBytesAsync(32));
  const digest = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier, {
    encoding: Crypto.CryptoEncoding.BASE64,
  });
  const pending: PendingConveneAuth = {
    base,
    verifier,
    state,
    expiresAt: Date.now() + 600_000,
    target: options?.target,
    returnToHome: options?.returnToHome,
    platformData: options?.platformData,
    upgradeDeviceId: options?.upgradeDeviceId,
  };
  const savedPending = await withAuthStorage(async () => {
    if (attempt !== authAttempt) return false;
    await SecureStore.setItemAsync(CONVENE_AUTH_STORAGE, JSON.stringify(pending));
    liveAuthState = state;
    return true;
  });
  if (!savedPending) return false;
  const authorization = new URL(base + "/mobile/authorize");
  const deviceName = Device.modelName || (Platform.OS === "ios" ? "iPhone" : "Android");
  authorization.search = new URLSearchParams({
    name: deviceName.slice(0, 120),
    platform: Platform.OS === "ios" ? "IOS" : "ANDROID",
    state,
    platform_data: "1",
    ...(options?.upgradeDeviceId ? { upgrade: "1" } : {}),
    code_challenge_method: "S256",
    code_challenge: digest.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
  }).toString();
  const discard = () =>
    withAuthStorage(async () => {
      if ((await readPendingAuthorization())?.state === state) {
        liveAuthState = null;
        await SecureStore.deleteItemAsync(CONVENE_AUTH_STORAGE);
      }
    });
  try {
    const result = await WebBrowser.openAuthSessionAsync(authorization.href, CONVENE_CALLBACK);
    if (result.type === "success") return await consumeConveneAuthCallback(result.url);
    // Android's custom tab can report foreground return before delivering the app link.
    if (Platform.OS !== "android" || result.type !== WebBrowser.WebBrowserResultType.DISMISS)
      await discard();
    return false;
  } catch (error) {
    await discard();
    throw error;
  }
}

function removeRunnerRelay(
  account: SavedConveneAccount,
  runnerId: string,
  token: string | null,
  revoked = false,
) {
  const routeId = conveneDeviceRoutePrefix(account.identity.device_id) + runnerId;
  const pending = runnerRemovals.get(routeId);
  if (pending) return pending;
  const relay = view.relays.get(runnerId);
  relay?.renewal?.stop();
  const work = removeRoutes((id) => id === routeId, revoked)
    .then(() => {
      if (!relay || view.relays.get(runnerId)?.sessionId !== relay.sessionId) return;
      const relays = new Map(view.relays);
      relays.delete(runnerId);
      routeSubscriptions.get(runnerId)?.();
      routeSubscriptions.delete(runnerId);
      failedRoutes.delete(runnerId);
      cloudChecks.delete(runnerId);
      publish({ relays });
      scheduleRelayExpiry();
      scheduleRenewals();
      if (relay.closeSession) void relay.closeSession();
      else if (token)
        void conveneApi(account.base)
          .close(relay.sessionId, token)
          .catch(() => {});
    })
    .finally(() => runnerRemovals.delete(routeId));
  runnerRemovals.set(routeId, work);
  return work;
}

function stopRelayProbe(runnerId: string) {
  cloudChecks.delete(runnerId);
  routeSubscriptions.get(runnerId)?.();
  routeSubscriptions.delete(runnerId);
}

function markExpiredCloudRelays(): boolean {
  const now = Date.now();
  const expired = expiredConveneRoutes(view.relays, now);
  if (expired.length === 0) return false;
  const relays = new Map(view.relays);
  let changed = false;
  for (const id of expired) {
    const relay = relays.get(id);
    if (!relay || relay.transport === "PLATFORM" || relay.expiresAt > now) continue;
    if (relay.renewal && view.account) {
      manualRetryRunners.set(id, 403);
      void removeRunnerRelay(view.account, id, null, true).catch(() => {});
      continue;
    }
    if (relay.sessionEnded !== true || relay.cloudStatus !== "reconnecting") {
      const next = conveneCloudRelayRecovery(relay, "ended");
      if (next.action !== "replace") continue;
      relays.set(id, next.relay);
      changed = true;
    }
    stopRelayProbe(id);
  }
  if (changed) {
    publish({ relays });
    scheduleRelayExpiry();
  }
  return true;
}

async function clearUnavailableRelays(
  account: SavedConveneAccount,
  token: string | null,
  knownRunners?: ReadonlySet<string>,
) {
  const retired = unusableConveneRoutes(view.relays, account.preferences, Date.now(), knownRunners);
  await Promise.all(retired.map((id) => removeRunnerRelay(account, id, token)));
}

function scheduleRelayExpiry() {
  clearTimeout(expiryTimer);
  expiryTimer = undefined;
  const deadline = nextConveneRelayExpiry(view.relays, Date.now());
  if (deadline === null) return;
  expiryTimer = setTimeout(
    () => {
      expiryTimer = undefined;
      if (!view.account) return;
      if (!markExpiredCloudRelays()) {
        scheduleRelayExpiry();
        return;
      }
      if (active && online) requestAccountRefresh();
    },
    Math.min(2_147_483_647, deadline - Date.now()),
  );
}

async function checkFailedCloudRelays(account: SavedConveneAccount, version: number) {
  await Promise.all(
    [...cloudChecks].map(async ([id, probe]) => {
      const relay = view.relays.get(id);
      if (relay?.transport !== "CLOUD" || relay.expiresAt <= Date.now()) return;
      const result = await probe.onRefresh();
      if (
        (result !== "ended" && result !== "revoked") ||
        version !== epoch ||
        view.relays.get(id)?.sessionId !== relay.sessionId
      )
        return;
      const next = conveneCloudRelayRecovery(relay, result);
      if (next.action === "remove") {
        manualRetryRunners.set(id, 401);
        publish({ unreachable: new Map(view.unreachable).set(id, 401) });
        await removeRunnerRelay(account, id, access.credential?.access_token ?? null);
        return;
      }
      if (next.action === "replace") {
        stopRelayProbe(id);
        publish({ relays: new Map(view.relays).set(id, next.relay) });
      }
    }),
  );
}

async function connectRunner(
  account: SavedConveneAccount,
  runner: ConveneRunner,
  token: string,
  version: number,
) {
  const routeId = conveneDeviceRoutePrefix(account.identity.device_id) + runner.runner_id;
  await runnerRemovals.get(routeId);
  if (version !== epoch) return;
  const prior = view.relays.get(runner.runner_id);
  const api = conveneApi(account.base);
  const expectedEnvironmentId =
    prior?.environmentId ?? account.preferences[runner.runner_id]?.environmentId;
  const auth = saved.directory
    ? runnerAuthorization(account, saved.directory, runner.runner_id, expectedEnvironmentId)
    : undefined;
  const target = auth ? EnvironmentId.make(auth.permit.environment_id) : expectedEnvironmentId;
  const attempt = new AbortController();
  opening.set(runner.runner_id, attempt);
  const route = await openMobileRoute({
    signal: attempt.signal,
    runner,
    environmentId: target,
    ...(auth ? { authorization: auth } : {}),
    api,
    token,
    peer,
    uuid: Crypto.randomUUID,
    current: () => version === epoch,
  }).finally(() => opening.delete(runner.runner_id));
  let installed = false;
  try {
    if (version !== epoch) return;
    const result = await runAtomCommand(
      appAtomRegistry,
      registerConveneConnection,
      {
        httpBaseUrl: route.http_base_url,
        accessToken: route.access_token,
        connectionId: routeId,
        label: runner.name,
        transport: route.transport,
        mobile: {
          ...(auth ? { preauthorized: true as const } : {}),
          base: auth?.permit.relay_url ?? account.base,
          runnerId: runner.runner_id,
          sessionId: route.session_id,
        },
        ...(target === undefined ? {} : { expectedEnvironmentId: target }),
      },
      { reportFailure: false },
    );
    if (result._tag === "Failure") throw Cause.squash(result.cause);
    if (!AsyncResult.isSuccess(result))
      throw new Error("Could not connect to the Convene computer");
    installed = true;
    if (version !== epoch) return;
    if (account.preferences[runner.runner_id]?.pinned) {
      await runAtomCommand(appAtomRegistry, environmentCatalog.setPinned, {
        environmentId: result.value,
        pinned: true,
      });
    }
    if (version !== epoch) return;

    publish({
      relays: new Map(view.relays).set(runner.runner_id, {
        environmentId: result.value,
        sessionId: route.session_id,
        connectionId: runner.connection_id,
        transport: route.transport,
        expiresAt: Date.parse(route.expires_at),
        ...(auth
          ? {
              grantId: auth.permit.grant_id,
              renewal: permitRenewal({
                permit: auth.permit,
                sessionId: route.session_id,
                transport: route.transport,
                expiresAt: Date.parse(route.expires_at),
                ...(route.transport === "CLOUD" ? { relayToken: route.access_token } : {}),
              }),
            }
          : {}),
        ...(route.transport === "P2P"
          ? { closeSession: route.closePeer, peerState: route.peerState }
          : route.close
            ? { closeSession: () => route.close!().catch(() => {}) }
            : {}),
        cloudStatus: "connecting",
      }),
    });
    failedRoutes.delete(runner.runner_id);
    const probe =
      route.transport === "P2P"
        ? undefined
        : createConveneCloudSessionCheck(route.http_base_url, route.access_token);
    if (probe) cloudChecks.set(runner.runner_id, probe);
    else cloudChecks.delete(runner.runner_id);
    scheduleRelayExpiry();
    routeSubscriptions.get(runner.runner_id)?.();
    const observe = recovery.observe(runner.runner_id);
    const observeCloud = createConveneCloudObserver(routeId);
    const status = environmentCatalog.stateAtom(result.value);
    const prepared = environmentSession.preparedConnectionValueAtom(result.value);
    const routeState = Atom.make((get) => ({
      state: get(status),
      active: Option.getOrUndefined(get(prepared)),
    }));
    routeSubscriptions.set(
      runner.runner_id,
      appAtomRegistry.subscribe(
        routeState,
        ({ state, active }) => {
          if (version !== epoch || !AsyncResult.isSuccess(state)) return;
          const current = view.relays.get(runner.runner_id);
          if (!current || current.sessionId !== route.session_id) return;
          if (
            current.transport === "P2P" &&
            (state.value.refusedRouteIds.includes(routeId) || state.value.phase === "blocked")
          ) {
            manualRetryRunners.set(
              runner.runner_id,
              state.value.lastFailure?.reason === "authentication" ? 401 : null,
            );
          }
          observe(state.value);
          const { status: cloudStatus, check } = observeCloud(
            state.value,
            active && connectionRouteId(active.target),
          );
          if (cloudStatus === "online") probe?.connected();
          if (check) {
            probe?.request();
            requestAccountRefresh();
          }
          if (current.cloudStatus !== cloudStatus)
            publish({
              relays: new Map(view.relays).set(runner.runner_id, { ...current, cloudStatus }),
            });
        },
        { immediate: true },
      ),
    );
  } finally {
    if (installed && prior) {
      prior.renewal?.stop();
      await (prior.closeSession?.() ?? api.close(prior.sessionId, token)).catch(() => {});
    }
    if (!installed || version !== epoch)
      await (
        route.transport === "P2P"
          ? route.closePeer()
          : route.close
            ? route.close()
            : api.close(route.session_id, token)
      ).catch(() => {});
  }
}

function requestAccountRefresh() {
  void refreshConvene().catch(() => publish({ issue: view.issue ?? "unavailable" }));
}

export function refreshConvene() {
  return refreshAccount();
}

function runnerAuthorization(
  account: SavedConveneAccount,
  directory: Directory,
  runnerId: string,
  environmentId?: string,
) {
  return findAuthorization(
    {
      base: account.base,
      deviceId: account.identity.device_id,
      userId: account.identity.user_id,
      access: "MOBILE",
    },
    directory,
    runnerId,
    Math.floor(Date.now() / 1000),
    environmentId,
  );
}

async function loadDirectory(
  account: SavedConveneAccount,
  version: number,
  retryRunnerId?: string,
) {
  const cached = saved.directory;
  if (
    cached &&
    retryRunnerId &&
    cached.runners.some((r) => r.runner_id === retryRunnerId && r.preauth)
  ) {
    const credential = access.credential;
    return {
      runners: cached.runners,
      token:
        credential && Date.parse(credential.expires_at) > Date.now() + 5000
          ? credential.access_token
          : "",
    };
  }
  let result;
  try {
    result = await access.listRunners(account, version);
  } catch (error) {
    deferRenewals();
    if (!cached || connectionFailure(error) !== "network") throw error;
    return { runners: cached.runners, token: "" };
  }
  checkAccount(account, version);
  const directory = updateDirectory(cached, result.runners, () =>
    Base64Url.encode(Crypto.getRandomBytes(32)),
  );
  if (!directory) return result;
  const allowed = new Map<string, Authorization>();
  const revoked: Promise<void>[] = [];
  for (const [id, relay] of view.relays) {
    try {
      const auth = runnerAuthorization(account, directory, id, relay.environmentId);
      if (auth.permit.grant_id === relay.grantId && relay.expiresAt > Date.now()) {
        allowed.set(id, auth);
        continue;
      }
    } catch {
      /* Missing, expired or changed grant. */
    }
    if (relay.renewal) manualRetryRunners.set(id, 403);
    revoked.push(removeRunnerRelay(account, id, result.token, true));
  }
  await Promise.all(revoked);
  checkAccount(account, version);
  await store({ ...saved, directory });
  if (online && active)
    await Promise.all(
      [...allowed].map(async ([id, auth]) => {
        const relay = view.relays.get(id);
        const renewal = relay?.renewal;
        if (!relay || !renewal || relay.sessionEnded) return;
        const current = () => version === epoch && view.relays.get(id)?.renewal === renewal;
        const valid = await renewal.check(
          auth,
          result.token,
          fetchConvene,
          current,
          (until) => relay.transport !== "P2P" || peer?.renew?.(relay.sessionId, until) === true,
          Date.now,
          Math.random,
        );
        if (!current()) return;
        if (!valid) {
          manualRetryRunners.set(id, 403);
          await removeRunnerRelay(account, id, result.token, true);
        } else if (renewal.expiresAt !== relay.expiresAt) {
          publish({
            relays: new Map(view.relays).set(id, {
              ...view.relays.get(id)!,
              expiresAt: renewal.expiresAt,
            }),
          });
          scheduleRelayExpiry();
        }
      }),
    );
  return { runners: directory.runners, token: result.token };
}

export async function setConveneRunnerGrant(runnerId: string, allow: boolean) {
  const version = epoch;
  if (!allow) {
    view.relays.get(runnerId)?.renewal?.stop();
    opening.get(runnerId)?.abort();
  }
  await serialize(async () => {
    const { account, directory } = saved;
    if (!account || !directory?.runners.some((r) => r.runner_id === runnerId))
      throw new Error("Unknown computer");
    checkAccount(account, version);
    if (!allow) {
      await removeRunnerRelay(account, runnerId, access.credential?.access_token ?? null, true);
      const runners = directory.runners.map((r) =>
        r.runner_id === runnerId ? { ...r, preauth: null } : r,
      );
      await store({ ...saved, directory: { ...directory, runners } });
      publish({ runners });
    }
    const token = await access.obtainAccess(account, version);
    await conveneApi(account.base).changeGrant(
      token.access_token,
      allow,
      allow
        ? grantRequest(
            directory,
            account.identity.device_id,
            runnerId,
            Math.floor(Date.now() / 1000),
          )
        : { runner_id: runnerId },
    );
    manualRetryRunners.delete(runnerId);
  });
  await refreshConvene();
}

function refreshAccount(retryRunnerId?: string): Promise<void> {
  if (refreshInFlight) {
    if (retryRunnerId === undefined) return refreshInFlight;
    const current = epoch;
    return refreshInFlight.then(() => {
      if (
        current === epoch &&
        (manualRetryRunners.has(retryRunnerId) ||
          view.relays.get(retryRunnerId)?.transport === "P2P")
      )
        return refreshAccount(retryRunnerId);
    });
  }
  const version = epoch;
  refreshInFlight = serialize(async () => {
    await load();
    if (version !== epoch) return;
    const account = saved.account;
    if (!account && !saved.revoking?.length && retiredRoutes.size === 0) return;
    // A parallel session check can remove the route before the account refresh reports revocation.
    const priorRelays = view.relays;
    publish({ refreshing: true });
    try {
      if (account) {
        markExpiredCloudRelays();
        await clearUnavailableRelays(account, access.credential?.access_token ?? null);
      }
      await Promise.all([retryRetiredRoutes(), flushRevocations()]);
      if (!account || version !== epoch) return;
      const checking = checkFailedCloudRelays(account, version).catch(() => {});
      const { runners, token } = await loadDirectory(account, version, retryRunnerId);
      if (version !== epoch) return;
      const known = new Set(runners.map((runner) => runner.runner_id));
      await clearUnavailableRelays(account, token, known);
      await checking;
      if (version !== epoch) return;
      for (const runner of runners) {
        if (!runner.online && view.relays.get(runner.runner_id)?.transport === "PLATFORM")
          failedRoutes.add(runner.runner_id);
      }
      const usable = runners.filter(
        (runner) =>
          (runner.preauth === undefined ? runner.online : !!runner.preauth) &&
          !account.preferences[runner.runner_id]?.disabled,
      );
      const observedOnlineAt = rememberObservedComputers(view.observedOnlineAt, runners);
      await refreshRunnerConnections(
        usable,
        view.relays,
        failedRoutes,
        (runner) => connectRunner(account, runner, token, version),
        (unreachable) => {
          if (version !== epoch) return;
          const failures = new Map(unreachable);
          if (retryRunnerId !== undefined) {
            for (const [id, issue] of view.unreachable)
              if (id !== retryRunnerId && !failures.has(id)) failures.set(id, issue);
          }
          publish({
            runners,
            runnersLoaded: true,
            observedOnlineAt,
            issue: null,
            unreachable: failures,
          });
        },
        manualRetryRunners,
        retryRunnerId,
      );
      if (version !== epoch) return;
      for (const [id, issue] of manualRetryRunners) {
        if (issue !== 401 && issue !== 403 && issue !== null) continue;
        if (view.relays.get(id)?.transport === "P2P") await removeRunnerRelay(account, id, token);
        if (version !== epoch) return;
      }
      const preferences = { ...account.preferences };
      let changed = false;
      for (const [runnerId, relay] of view.relays) {
        if (preferences[runnerId]?.environmentId === relay.environmentId) continue;
        preferences[runnerId] = { ...preferences[runnerId], environmentId: relay.environmentId };
        changed = true;
      }
      if (changed) {
        const updated = { ...account, preferences };
        await store({ ...saved, account: updated });
        if (version === epoch) publish({ account: updated });
      }
    } catch (error) {
      if (version !== epoch) return;
      deferRenewals();
      const issue = connectionFailure(error);
      if (account && issue === "revoked") {
        revokedEnvironments = new Set(
          Array.from(priorRelays.values(), (relay) => relay.environmentId),
        );
        await retire(account, "revoked", false);
        await retryRetiredRoutes();
      } else {
        publish({ issue });
      }
    } finally {
      let homeLanding = view.homeLanding;
      if (version === epoch && homeLanding === "pending") {
        const { entries } = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
        homeLanding = hasUsableConveneComputer(view, entries) ? null : "environments";
      }
      publish({ refreshing: false, homeLanding });
    }
  }).finally(() => {
    refreshInFlight = undefined;
    scheduleRenewals();
    if (version !== epoch) requestAccountRefresh();
    else recovery.schedule();
  });
  return refreshInFlight;
}

export async function currentConveneAccount() {
  await load();
  return view.account;
}

export function setConvenePushDisabled(account: SavedConveneAccount, pushDisabled: boolean) {
  const version = epoch;
  return serialize(async () => {
    checkAccount(account, version);
    const next = { ...saved.account!, pushDisabled };
    await store({ ...saved, account: next });
    publish({ account: next });
  });
}

export async function setConveneRunnerPreference(
  runnerId: string,
  change: ConveneRunnerPreference,
) {
  if (change.disabled) opening.get(runnerId)?.abort();
  await serialize(async () => {
    const account = saved.account;
    if (!account) return;
    if (change.disabled)
      await removeRunnerRelay(account, runnerId, access.credential?.access_token ?? null);
    const next = {
      ...account,
      preferences: {
        ...account.preferences,
        [runnerId]: { ...account.preferences[runnerId], ...change },
      },
    };
    await store({ ...saved, account: next });
    if (change.disabled === false && account.preferences[runnerId]?.disabled)
      manualRetryRunners.delete(runnerId);
    publish({ account: next });
    const environmentId =
      view.relays.get(runnerId)?.environmentId ?? account.preferences[runnerId]?.environmentId;
    if (
      change.pinned !== undefined &&
      environmentId &&
      appAtomRegistry.get(environmentCatalog.catalogValueAtom).entries.has(environmentId)
    ) {
      await runAtomCommand(appAtomRegistry, environmentCatalog.setPinned, {
        environmentId,
        pinned: change.pinned,
      });
    }
  });
  requestAccountRefresh();
}

export function retryConveneRunner(runnerId: string) {
  if (!view.account || view.account.preferences[runnerId]?.disabled) return;
  if (
    manualRetryRunners.has(runnerId) ||
    saved.directory?.runners.some((r) => r.runner_id === runnerId && r.preauth)
  )
    return refreshAccount(runnerId);
  const relay = view.relays.get(runnerId);
  if (relay?.transport === "CLOUD") {
    if (relay.sessionEnded === true) return refreshConvene();
    if (relay.cloudStatus === "reconnecting") cloudChecks.get(runnerId)?.request();
    return Promise.all([
      runAtomCommand(appAtomRegistry, environmentCatalog.retryNow, relay.environmentId, {
        reportFailure: false,
      }),
      refreshConvene(),
    ]).then(() => {});
  }
  if (relay?.transport === "P2P") return refreshAccount(runnerId);
  if (relay) failedRoutes.add(runnerId);
  return refreshConvene();
}

export function retryConveneComputer(environmentId: EnvironmentId) {
  for (const runner of view.runners) {
    const runnerId = runner.runner_id;
    if (
      (view.relays.get(runnerId)?.environmentId ??
        view.account?.preferences[runnerId]?.environmentId) === environmentId
    ) {
      return retryConveneRunner(runnerId);
    }
  }
}

export function startConveneAccount() {
  const refresh = () => {
    active = AppState.currentState === "active";
    markExpiredCloudRelays();
    scheduleRenewals();
    if (active && online) {
      void withAuthStorage(readPendingAuthorization).catch(() => {});
      recovery.start();
      void refreshConveneInboxSummary();
    } else recovery.stop();
  };
  let disposed = false;
  void load().then(() => {
    if (!disposed) refresh();
  });
  const app = AppState.addEventListener("change", refresh);
  const network = Network.addNetworkStateListener((state) => {
    online = state.isConnected !== false;
    refresh();
  });
  const authLinks = Linking.addEventListener("url", ({ url }) => {
    void consumeConveneAuthCallback(url).catch(() => publish({ issue: "authorization" }));
  });
  const timer = setInterval(() => {
    if (AppState.currentState === "active") void refreshConveneInboxSummary();
  }, 30_000);
  return () => {
    disposed = true;
    active = false;
    renewals.clear();
    recovery.stop();
    clearInterval(timer);
    app.remove();
    network.remove();
    authLinks.remove();
  };
}
