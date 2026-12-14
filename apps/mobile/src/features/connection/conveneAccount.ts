import { connectionRouteId, connectionRoutes } from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ConveneMobileInboxSummary, EnvironmentId } from "@t3tools/contracts";
import * as Base64Url from "effect/encoding/Base64Url";
import {
  createConveneAccess,
  connectionFailure,
  unreachableRunners,
  type RunnerFailure,
} from "./conveneAccess";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import Constants from "expo-constants";
import * as Crypto from "expo-crypto";
import * as Device from "expo-device";
import * as Network from "expo-network";
import * as SecureStore from "expo-secure-store";
import * as WebBrowser from "expo-web-browser";
import { useSyncExternalStore } from "react";
import { AppState, Linking, Platform } from "react-native";

import { environmentCatalog } from "../../connection/catalog";
import { registerConveneConnection } from "../../connection/onboarding";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  CONVENE_CALLBACK,
  PUBLIC_CONVENE_URL,
  conveneApi,
  convenePlatformUrl,
  fetchConvene,
  parseConveneCallback,
  isConveneAuthCallback,
  type ConveneRunner,
} from "./conveneAccountApi";
import { createConveneInboxSummary } from "./conveneInboxSummary";
import {
  createConveneRecovery,
  hasUsableConveneComputer,
  rememberObservedComputers,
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
  type ConveneAccountStorage,
  type RunnerPreference,
  type SavedConveneAccount,
} from "./conveneAccountStorage";

export const defaultConvenePlatform =
  convenePlatformUrl(Constants.expoConfig?.extra?.convenePlatformUrl, __DEV__) ??
  PUBLIC_CONVENE_URL;

type Relay = {
  environmentId: EnvironmentId;
  sessionId: string;
  connectionId: string | null;
  transport: "CLOUD" | "PLATFORM";
  expiresAt: number;
};

type AccountView = {
  preferredBase: string | null;
  ready: boolean;
  account: SavedConveneAccount | null;
  runners: ReadonlyArray<ConveneRunner>;
  runnersLoaded: boolean;
  relays: ReadonlyMap<string, Relay>;
  unreachable: ReadonlyMap<string, RunnerFailure>;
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
const recovery = createConveneRecovery(requestAccountRefresh);
const failedRoutes = recovery.failed;
const retiredRoutes = new Set<string>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const snapshot = () => view;

const access = createConveneAccess(
  () => saved.account,
  () => epoch,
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

async function removeRoutes(prefix: string) {
  const { entries } = await readyCatalog();
  let failure: unknown;
  for (const [environmentId, entry] of entries) {
    for (const route of connectionRoutes(entry)) {
      const routeId = connectionRouteId(route.target);
      if (!routeId.startsWith(prefix)) continue;
      const result = await runAtomCommand(
        appAtomRegistry,
        environmentCatalog.removeRoute,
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
      await removeRoutes(prefix);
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
  access.credential = null;
  inboxSummary.setAccount(account);
  for (const stop of routeSubscriptions.values()) stop();
  routeSubscriptions.clear();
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
  retiredRoutes.add(conveneDeviceRoutePrefix(account.identity.device_id));
}

export async function signOutConvene() {
  await load();
  authAttempt += 1;
  publish({ homeLanding: null });
  liveAuthState = null;
  lastCallback = undefined;
  epoch += 1;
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
    if (attempt === authAttempt) epoch += 1;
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

async function removeRunnerRelay(
  account: SavedConveneAccount,
  runnerId: string,
  token: string | null,
) {
  const relay = view.relays.get(runnerId);
  await removeRoutes(conveneDeviceRoutePrefix(account.identity.device_id) + runnerId);
  if (!relay) return;
  const relays = new Map(view.relays);
  relays.delete(runnerId);
  routeSubscriptions.get(runnerId)?.();
  routeSubscriptions.delete(runnerId);
  failedRoutes.delete(runnerId);
  publish({ relays });
  if (token) {
    await conveneApi(account.base)
      .close(relay.sessionId, token)
      .catch(() => {
        // The server expires abandoned sessions. The local connection is already closed.
      });
  }
}

async function connectRunner(
  account: SavedConveneAccount,
  runner: ConveneRunner,
  token: string,
  version: number,
) {
  const prior = view.relays.get(runner.runner_id);
  if (
    prior &&
    prior.expiresAt > Date.now() + 60_000 &&
    prior.transport === runner.transport &&
    prior.connectionId === runner.connection_id &&
    !failedRoutes.has(runner.runner_id)
  )
    return;
  const api = conveneApi(account.base);
  const route = await api.open(runner.runner_id, token);
  let installed = false;
  try {
    if (version !== epoch) return;
    const result = await runAtomCommand(
      appAtomRegistry,
      registerConveneConnection,
      {
        httpBaseUrl: route.http_base_url,
        accessToken: route.access_token,
        connectionId: conveneDeviceRoutePrefix(account.identity.device_id) + runner.runner_id,
        label: runner.name,
      },
      { reportFailure: false },
    );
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
    publish({
      relays: new Map(view.relays).set(runner.runner_id, {
        environmentId: result.value,
        sessionId: route.session_id,
        connectionId: runner.connection_id,
        transport: route.transport,
        expiresAt: Date.parse(route.expires_at),
      }),
    });
    failedRoutes.delete(runner.runner_id);
    routeSubscriptions.get(runner.runner_id)?.();
    const observe = recovery.observe(runner.runner_id);
    const status = environmentCatalog.stateAtom(result.value);
    routeSubscriptions.set(
      runner.runner_id,
      appAtomRegistry.subscribe(
        status,
        (value) => {
          if (version === epoch && AsyncResult.isSuccess(value)) observe(value.value);
        },
        { immediate: true },
      ),
    );
  } finally {
    if (installed && prior) await api.close(prior.sessionId, token).catch(() => {});
    if (!installed || version !== epoch) await api.close(route.session_id, token).catch(() => {});
  }
}

function requestAccountRefresh() {
  void refreshConvene().catch(() => publish({ issue: view.issue ?? "unavailable" }));
}

export function refreshConvene() {
  if (refreshInFlight) return refreshInFlight;
  const version = epoch;
  refreshInFlight = serialize(async () => {
    await load();
    if (version !== epoch) return;
    const account = saved.account;
    if (!account && !saved.revoking?.length && retiredRoutes.size === 0) return;
    publish({ refreshing: true });
    try {
      await Promise.all([retryRetiredRoutes(), flushRevocations()]);
      if (!account) return;
      const { runners, token } = await access.listRunners(account, version);
      if (version !== epoch) return;
      const known = new Set(runners.map((runner) => runner.runner_id));
      for (const runnerId of view.relays.keys()) {
        if (!known.has(runnerId)) await removeRunnerRelay(account, runnerId, token);
      }
      for (const runner of runners) {
        if (!runner.online && view.relays.has(runner.runner_id)) failedRoutes.add(runner.runner_id);
      }
      publish({
        runners,
        runnersLoaded: true,
        observedOnlineAt: rememberObservedComputers(view.observedOnlineAt, runners),
        issue: null,
      });
      const usable = runners.filter(
        (runner) => runner.online && !account.preferences[runner.runner_id]?.disabled,
      );
      const attempts = await Promise.allSettled(
        usable.map((runner) => connectRunner(account, runner, token, version)),
      );
      if (version !== epoch) return;
      publish({ unreachable: unreachableRunners(usable, attempts) });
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
      const issue = connectionFailure(error);
      if (account && issue === "revoked") {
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

export async function setConveneRunnerPreference(runnerId: string, change: RunnerPreference) {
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

export function retryConveneComputer(environmentId: EnvironmentId) {
  for (const [runnerId, relay] of view.relays) {
    if (
      relay.environmentId === environmentId &&
      view.account &&
      !view.account.preferences[runnerId]?.disabled
    ) {
      failedRoutes.add(runnerId);
      return refreshConvene();
    }
  }
  return undefined;
}

export function startConveneAccount() {
  const refresh = () => {
    if (AppState.currentState === "active") {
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
  const network = Network.addNetworkStateListener(refresh);
  const authLinks = Linking.addEventListener("url", ({ url }) => {
    void consumeConveneAuthCallback(url).catch(() => publish({ issue: "authorization" }));
  });
  const timer = setInterval(() => {
    if (AppState.currentState === "active") void refreshConveneInboxSummary();
  }, 30_000);
  return () => {
    disposed = true;
    recovery.stop();
    clearInterval(timer);
    app.remove();
    network.remove();
    authLinks.remove();
  };
}
