import { createI18n } from "../i18n/index.ts";
import { EnvironmentAuthInvalidError } from "@t3tools/contracts/environmentHttp";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { RelayEnvironmentLinkLimitExceededError } from "@t3tools/contracts/relay";
import { describe, expect, it } from "@effect/vitest";
import * as Option from "effect/Option";

import {
  BearerConnectionProfile,
  type ConnectionCatalogEntry,
  type ConnectionRoute,
} from "./catalog.ts";
import {
  BearerConnectionTarget,
  ConnectionTransientError,
  RelayConnectionTarget,
  type SupervisorConnectionState,
} from "./model.ts";
import {
  environmentMcpUrl,
  connectionStatusText,
  connectionStatusTitle,
  formatConnectionErrorMessage,
  isEnvironmentConnectionAttempting,
  presentConnectionState,
} from "./presentation.ts";
import {
  RemoteEnvironmentAuthFetchError,
  RemoteEnvironmentAuthTimeoutError,
  RemoteEnvironmentAuthUndeclaredStatusError,
} from "../rpc/http.ts";
import {
  mapManagedRelayError,
  mapRemoteDpopEnvironmentError,
  mapRemoteEnvironmentError,
} from "./errors.ts";
import {
  ManagedRelayRequestFailedError,
  ManagedRelayRequestTimeoutError,
} from "../relay/managedRelay.ts";
import { relayRequestFailureDetail } from "../relay/errorPresentation.ts";
import { NETWORK_BLOCKING_HINT } from "../errors/network.ts";

const TARGET = new BearerConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Remote environment",
  connectionId: "connection-1",
});

const ENTRY: ConnectionCatalogEntry = {
  target: TARGET,
  profile: Option.some(
    new BearerConnectionProfile({
      connectionId: TARGET.connectionId,
      environmentId: TARGET.environmentId,
      label: TARGET.label,
      httpBaseUrl: "https://environment.example.test",
      wsBaseUrl: "wss://environment.example.test",
    }),
  ),
  enabled: true,
};

function supervisorState(overrides: Partial<SupervisorConnectionState>): SupervisorConnectionState {
  return {
    desired: true,
    network: "online",
    phase: "connecting",
    stage: "preparing",
    attempt: 1,
    generation: 0,
    lastFailure: null,
    retryAt: null,
    refusedRouteIds: [],
    ...overrides,
  };
}

describe("connection presentation", () => {
  it("copies the T3 Connect MCP address first, then the route this device is connected over", () => {
    const route = (connectionId: string, httpBaseUrl: string): ConnectionRoute => {
      const target = new BearerConnectionTarget({ ...TARGET, connectionId });
      return {
        target,
        profile: Option.some(
          new BearerConnectionProfile({
            connectionId,
            environmentId: TARGET.environmentId,
            label: TARGET.label,
            httpBaseUrl,
            wsBaseUrl: httpBaseUrl.replace(/^http/, "ws"),
          }),
        ),
      };
    };
    const lan = route("lan", "http://192.168.4.53:3773/");
    const tailnet = route("tailnet", "http://100.115.1.44:3773/");
    const serve = route("serve", "https://machine.tailnet.ts.net/");
    const entry: ConnectionCatalogEntry = {
      ...ENTRY,
      target: lan.target,
      profile: lan.profile,
      alternateRoutes: [tailnet, serve],
    };

    expect(environmentMcpUrl({ entry, connectedTarget: tailnet.target })).toBe(
      "http://100.115.1.44:3773/mcp",
    );
    expect(environmentMcpUrl({ entry })).toBe("http://192.168.4.53:3773/mcp");
    expect(
      environmentMcpUrl({
        entry,
        connectedTarget: lan.target,
        relayHttpBaseUrl: "https://tunnel.example.test",
      }),
    ).toBe("https://tunnel.example.test/mcp");
  });

  it("keeps a mounted environment's request prefix in its MCP address", () => {
    const profile = new BearerConnectionProfile({
      connectionId: TARGET.connectionId,
      environmentId: TARGET.environmentId,
      label: TARGET.label,
      httpBaseUrl: "http://frps.ziqi.ac.cn:11004/clients/runner/_session/current/",
      wsBaseUrl: "ws://frps.ziqi.ac.cn:11004/clients/runner/_session/current/ws",
    });
    expect(
      environmentMcpUrl({
        entry: { ...ENTRY, profile: Option.some(profile) },
        connectedTarget: TARGET,
      }),
    ).toBe("http://frps.ziqi.ac.cn:11004/clients/runner/_session/current/mcp");
  });

  // regression: #16909 Copy MCP URL falls back to an alternate route when the relay route has no address
  it("passes over routes without an address of their own", () => {
    const relay = new RelayConnectionTarget({
      environmentId: TARGET.environmentId,
      label: TARGET.label,
    });
    const entry: ConnectionCatalogEntry = {
      ...ENTRY,
      target: relay,
      profile: Option.none(),
      alternateRoutes: [{ target: ENTRY.target, profile: ENTRY.profile }],
    };

    expect(environmentMcpUrl({ entry, connectedTarget: relay })).toBe(
      "https://environment.example.test/mcp",
    );
    expect(
      environmentMcpUrl({
        entry,
        connectedTarget: relay,
        relayHttpBaseUrl: "https://tunnel.example.test",
      }),
    ).toBe("https://tunnel.example.test/mcp");
  });

  it("distinguishes initial connection, active reconnect attempt, automatic backoff wait, and retry errors", () => {
    const initial = presentConnectionState(supervisorState({ phase: "connecting", attempt: 1 }));
    expect(initial).toEqual({
      phase: "connecting",
      attempting: true,
      error: null,
      traceId: null,
    });
    expect(isEnvironmentConnectionAttempting(initial)).toBe(true);

    const activeReconnect = presentConnectionState(
      supervisorState({
        phase: "connecting",
        attempt: 2,
        lastFailure: new ConnectionTransientError({
          reason: "transport",
          detail: "Socket closed.",
          traceId: "trace-previous",
        }),
      }),
    );
    expect(activeReconnect).toEqual({
      phase: "reconnecting",
      attempting: true,
      error: "Socket closed.",
      traceId: "trace-previous",
    });
    expect(isEnvironmentConnectionAttempting(activeReconnect)).toBe(true);

    const waitingBackoff = presentConnectionState(
      supervisorState({
        phase: "backoff",
        attempt: 2,
        retryAt: 1,
        lastFailure: new ConnectionTransientError({
          reason: "transport",
          detail: "Disconnected.",
          traceId: "trace-1",
        }),
      }),
    );
    expect(waitingBackoff).toEqual({
      phase: "reconnecting",
      error: "Disconnected.",
      traceId: "trace-1",
    });
    expect(isEnvironmentConnectionAttempting(waitingBackoff)).toBe(false);

    const awaitingApproval = presentConnectionState(
      supervisorState({
        phase: "backoff",
        attempt: 1,
        retryAt: 1,
        lastFailure: new ConnectionTransientError({
          reason: "approval-pending",
          detail: "Approve this device on Mac mini. It shows code K7QM-2XFD.",
          traceId: "trace-2",
        }),
      }),
    );
    expect(awaitingApproval).toEqual({
      phase: "reconnecting",
      error: "Approve this device on Mac mini. It shows code K7QM-2XFD.",
      traceId: "trace-2",
      awaitingApproval: true,
    });
    expect(isEnvironmentConnectionAttempting(awaitingApproval)).toBe(false);
    expect(
      presentConnectionState(
        supervisorState({
          phase: "connecting",
          attempt: 2,
          lastFailure: new ConnectionTransientError({
            reason: "approval-pending",
            detail: "Approve this device on Mac mini. It shows code K7QM-2XFD.",
            traceId: "trace-2",
          }),
        }),
      ),
    ).toEqual({
      phase: "reconnecting",
      attempting: true,
      error: "Approve this device on Mac mini. It shows code K7QM-2XFD.",
      traceId: "trace-2",
      awaitingApproval: true,
    });
    expect(connectionStatusText(awaitingApproval)).toBe(
      "Approve this device on Mac mini. It shows code K7QM-2XFD.",
    );
    expect(connectionStatusTitle(awaitingApproval)).toBe("Waiting for approval");
  });
});

it("translates connection status while keeping the original error reason and source-language default", () => {
  const t = createI18n({ lng: "zh" }).t;
  const connection = {
    phase: "reconnecting" as const,
    error: "ECONNREFUSED host.example:3773",
    traceId: "trace-1",
  };
  expect(connectionStatusText(connection, undefined, t)).toBe(
    "连接失败，正在重新连接…原因：ECONNREFUSED host.example:3773",
  );
  expect(connectionStatusTitle(connection, undefined, t)).toBe("连接失败，正在重新连接…");
  expect(connectionStatusText(connection)).toBe(
    "Failed to connect. Reconnecting... Reason: ECONNREFUSED host.example:3773",
  );
  expect(connection).toEqual({
    phase: "reconnecting",
    error: "ECONNREFUSED host.example:3773",
    traceId: "trace-1",
  });
});

it("translates HTTP connection failures at presentation time while preserving their source diagnostics", () => {
  const i18n = createI18n({ lng: "zh" });
  const url = "http://127.0.0.1:16171/.well-known/t3/environment?raw=A%26B";
  const diagnostic = `HttpClientError: Transport error (GET ${url})\n原文 & <keep>`;
  const failures = [
    new RemoteEnvironmentAuthFetchError({
      message: `Failed to fetch remote environment endpoint ${url} (${diagnostic}).`,
      cause: new Error(diagnostic),
    }),
    new RemoteEnvironmentAuthTimeoutError({ requestUrl: url, timeoutMs: 10000 }),
    new RemoteEnvironmentAuthUndeclaredStatusError({ requestUrl: url, status: 503 }),
  ];
  const translated = failures.map((failure) =>
    formatConnectionErrorMessage(mapRemoteEnvironmentError(failure).message, i18n.t),
  );
  expect(translated).toEqual([
    `无法获取远程执行环境端点 ${url}（${diagnostic}）。`,
    `远程执行环境端点 ${url} 在 10000 毫秒后超时。`,
    `远程执行环境端点 ${url} 返回了未声明的状态码 503。`,
  ]);
  for (const failure of failures) {
    expect(formatConnectionErrorMessage(failure.message)).toBe(failure.message);
    expect(formatConnectionErrorMessage(failure.message, createI18n({ lng: "en" }).t)).toBe(
      failure.message,
    );
  }
});

it("translates known authentication failures and machine mismatch labels, leaving unknown errors alone", () => {
  const t = createI18n({ lng: "zh" }).t;
  expect(
    connectionStatusText(
      { phase: "error", error: "The environment credential is invalid.", traceId: "trace-raw" },
      undefined,
      t,
    ),
  ).toBe("连接失败。原因：执行环境凭据无效。");
  const label = "QA (原文), host & <keep>";
  expect(
    formatConnectionErrorMessage(
      `That address reaches ${label}, a different machine. Add it as its own environment instead.`,
      t,
    ),
  ).toBe(`该地址指向另一台机器 ${label}。请将其添加为单独的执行环境。`);
  const unknown = "Unknown network diagnostic 原文 & <keep>";
  expect(formatConnectionErrorMessage(unknown, t)).toBe(unknown);
});

it("localizes real relay failures and their network hints without changing the failure or trace", () => {
  const failed = new ManagedRelayRequestFailedError({
    action: "list relay-managed environments",
    transportFailed: true,
    cause: new TypeError("Network 原文 /tmp/404"),
    traceId: "trace-raw",
  });
  const timeout = new ManagedRelayRequestTimeoutError({
    activity: "Relay environment listing",
    timeoutMs: 10000,
    traceId: null,
  });
  const t = createI18n({ lng: "zh" }).t;
  const hint = "DNS 或防火墙可能阻止了 T3 Connect。请尝试其他网络，例如手机热点。";
  expect(formatConnectionErrorMessage(mapManagedRelayError(failed).message, t)).toBe(
    `无法获取中继托管的执行环境列表。 ${hint}`,
  );
  expect(formatConnectionErrorMessage(mapManagedRelayError(timeout).message, t)).toBe(
    `获取中继托管的执行环境列表时超时。 ${hint}`,
  );
  expect(mapManagedRelayError(failed).traceId).toBe("trace-raw");
  expect(failed.message).toBe(
    `Could not list relay-managed environments. ${NETWORK_BLOCKING_HINT}`,
  );
  expect(formatConnectionErrorMessage(failed.message)).toBe(failed.message);
  expect(formatConnectionErrorMessage(failed.message, createI18n({ lng: "en" }).t)).toBe(
    failed.message,
  );
});

it("translates relay HTTP guidance and keeps the endpoint and multiline diagnostic verbatim", () => {
  const url = "https://relay.example.test/.well-known/t3/environment?raw=A%26B";
  const diagnostic = "GET failed\nNetwork /tmp/原文 <keep>";
  const failure = mapRemoteEnvironmentError(
    new RemoteEnvironmentAuthFetchError({
      message: `Failed to fetch remote environment endpoint ${url} (${diagnostic}).`,
      cause: new Error(diagnostic),
    }),
    "relay",
  );
  expect(formatConnectionErrorMessage(failure.message, createI18n({ lng: "zh" }).t)).toBe(
    `无法获取远程执行环境端点 ${url}（${diagnostic}）。 DNS 或防火墙可能阻止了 T3 Connect。请尝试其他网络，例如手机热点。`,
  );
  expect(formatConnectionErrorMessage(failure.message, createI18n({ lng: "en" }).t)).toBe(
    failure.message,
  );
});

it.each([
  ["time_window", "提示：请确认两台设备都已启用自动设置日期和时间，然后重试。"],
  ["key_mismatch", "提示：请重试。如果问题持续存在，请复制追踪 ID。"],
  [
    undefined,
    "提示：请重试。如果仍然失败，可能是设备时间不一致；请确认两台设备都已启用自动设置日期和时间。",
  ],
] as const)("keeps the DPoP category and current guidance for %s", (reason, hint) => {
  const error = new EnvironmentAuthInvalidError({
    code: "auth_invalid",
    reason: "invalid_credential",
    ...(reason === undefined ? {} : { dpopFailureReason: reason }),
    traceId: "trace-clock-raw",
  });
  const failure = mapRemoteDpopEnvironmentError(error);
  expect(formatConnectionErrorMessage(failure.message, createI18n({ lng: "zh" }).t)).toBe(
    `执行环境凭据无效。 ${hint}`,
  );
  expect(failure.reason).toBe("authentication");
  expect(failure.traceId).toBe("trace-clock-raw");
  expect(formatConnectionErrorMessage(failure.message, createI18n({ lng: "en" }).t)).toBe(
    failure.message,
  );
});

it("keeps tunnel counts and gives a singular English limit without changing relay messages", () => {
  const error = new RelayEnvironmentLinkLimitExceededError({
    code: "environment_link_limit_exceeded",
    maxTunnels: 1,
    traceId: "trace-limit-raw",
  });
  const message = relayRequestFailureDetail({ relayError: error })!;
  expect(message).toBe(
    "Relay refused the link: this account already has its maximum of 1 managed tunnels. Unlink an environment, or link a paid T3 Chat account in your T3 Connect account settings on web or desktop. Pro raises the default limit to 10 and Premier to 100.",
  );
  expect(formatConnectionErrorMessage(message, createI18n({ lng: "en" }).t)).toBe(
    "Relay refused the link: this account already has its maximum of 1 managed tunnel. Unlink an environment, or link a paid T3 Chat account in your T3 Connect account settings on web or desktop. Pro raises the default limit to 10 and Premier to 100.",
  );
  expect(formatConnectionErrorMessage(message, createI18n({ lng: "zh" }).t)).toBe(
    "中继拒绝了关联：此账号已达到 1 条托管隧道的上限。请解除一个执行环境的关联，或在网页端或桌面端的 T3 Connect 账户设置中关联付费 T3 Chat 账户。Pro 将默认上限提高至 10 条，Premier 提高至 100 条。",
  );
  const legacy =
    "Relay refused the link: this account already has its maximum of 1 managed tunnels. Unlink an environment to free one up.";
  expect(formatConnectionErrorMessage(legacy, createI18n({ lng: "en" }).t)).toBe(
    "Relay refused the link: this account already has its maximum of 1 managed tunnel. Unlink an environment to free one up.",
  );
  expect(formatConnectionErrorMessage(legacy, createI18n({ lng: "zh" }).t)).toBe(
    "中继拒绝了关联：此账号已达到 1 条托管隧道的上限。请解除一个执行环境的关联，以释放名额。",
  );
  expect(formatConnectionErrorMessage(message)).toBe(message);
});

it("keeps SSH diagnostics, environment labels and unknown failures intact", () => {
  const t = createI18n({ lng: "zh" }).t;
  const label = "工作电脑 / Raw host";
  const diagnostic = "Error: ssh /tmp/原文\nPermission denied (publickey)";
  expect(
    formatConnectionErrorMessage(`Could not prepare the SSH environment: ${diagnostic}`, t),
  ).toBe(`无法准备 SSH 执行环境：${diagnostic}`);
  expect(
    formatConnectionErrorMessage(
      `This client requires a newer server. Update T3 Code on ${label} to connect.`,
      t,
    ),
  ).toBe(`当前客户端需要更新版本的服务端。请更新 ${label} 上的 C3 Code，再连接。`);
  expect(formatConnectionErrorMessage(diagnostic, t)).toBe(diagnostic);
});
