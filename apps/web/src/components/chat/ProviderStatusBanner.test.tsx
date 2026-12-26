import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";
import { mSource } from "gt-react";

import { describe, expect, it } from "vite-plus/test";
import { createI18n } from "@t3tools/client-runtime/i18n";

import {
  getProviderStatusBannerKey,
  getProviderStatusMessage,
  shouldShowProviderStatusBanner,
} from "./ProviderStatusBanner";

function warningProvider(): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    displayName: "Codex",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "warning",
    auth: { status: "authenticated" },
    checkedAt: "2026-07-23T12:00:00.000Z",
    message: "Provider is temporarily degraded.",
    models: [],
    slashCommands: [],
    skills: [],
  };
}

describe("ProviderStatusBanner", () => {
  it("waits for an Antigravity auth result before showing a sign-in warning", () => {
    const status: ServerProvider = {
      ...warningProvider(),
      instanceId: ProviderInstanceId.make("google_work"),
      driver: ProviderDriverKind.make("antigravity"),
      auth: { status: "unknown" },
      message: "Antigravity is installed. Google account access is not checked yet.",
    };

    expect(shouldShowProviderStatusBanner(status, false)).toBe(false);
    expect(
      shouldShowProviderStatusBanner(
        {
          ...status,
          auth: { status: "unauthenticated" },
          message: "Sign in with Google to use Antigravity.",
        },
        false,
      ),
    ).toBe(true);
  });

  it("shows Antigravity installation and startup failures before auth is checked", () => {
    const status: ServerProvider = {
      ...warningProvider(),
      driver: ProviderDriverKind.make("antigravity"),
      auth: { status: "unknown" },
    };

    expect(shouldShowProviderStatusBanner({ ...status, installed: false }, false)).toBe(true);
    expect(shouldShowProviderStatusBanner({ ...status, status: "error" }, false)).toBe(true);
    expect(
      shouldShowProviderStatusBanner(
        { ...status, driver: ProviderDriverKind.make("codex") },
        false,
      ),
    ).toBe(true);
  });

  it("stays hidden after its current warning is dismissed", () => {
    const status = warningProvider();

    expect(shouldShowProviderStatusBanner(status, false)).toBe(true);
    expect(
      shouldShowProviderStatusBanner(status, getProviderStatusBannerKey(status) !== null),
    ).toBe(false);
  });
});

describe("getProviderStatusMessage", () => {
  it.each([
    [
      "claudeAgent",
      "Claude Code is not authenticated. Run `claude auth login` and try again.",
      "Claude Code 尚未登录。请运行 `claude auth login` 后重试。",
    ],
    [
      "antigravity",
      "Sign in with Google to use Antigravity.",
      "请使用 Google 账号登录，以使用 Antigravity。",
    ],
    ["codex", "Sign in with ChatGPT to use Codex.", "请使用 ChatGPT 账号登录，以使用 Codex。"],
    [
      "codex",
      "Signed in with ChatGPT, but token sharing is disabled. Sign in again and enable token sharing, or use another provider.",
      "已使用 ChatGPT 账号登录，但未启用令牌共享。请重新登录并启用令牌共享，或使用其他智能体提供方。",
    ],
  ])(
    "translates sign-in guidance while preserving dismissal identity: %s",
    (driver, message, chinese) => {
      const status = {
        ...warningProvider(),
        driver: ProviderDriverKind.make(driver),
        status: "error" as const,
        auth: { status: "unauthenticated" as const },
        message,
      };
      const key = getProviderStatusBannerKey(status);
      expect(getProviderStatusMessage(status, mSource, createI18n({ lng: "zh" }).t)).toBe(chinese);
      expect(getProviderStatusMessage(status, mSource, createI18n({ lng: "en" }).t)).toBe(message);
      expect(getProviderStatusBannerKey(status)).toBe(key);
      expect(shouldShowProviderStatusBanner(status, key !== null)).toBe(false);
      expect(status.message).toBe(message);
    },
  );

  it("translates the current Codex timeout without changing banner identity or provider data", () => {
    const status = {
      ...warningProvider(),
      status: "error" as const,
      message: "Timed out while checking Codex app-server provider status.",
    };
    const key = getProviderStatusBannerKey(status);
    expect(getProviderStatusMessage(status, mSource, createI18n({ lng: "zh" }).t)).toBe(
      "检查 Codex app-server 状态超时。",
    );
    expect(getProviderStatusMessage(status, mSource, createI18n({ lng: "en" }).t)).toBe(
      status.message,
    );
    expect(getProviderStatusBannerKey(status)).toBe(key);
    expect(shouldShowProviderStatusBanner(status, key !== null)).toBe(false);
    expect(status.message).toBe("Timed out while checking Codex app-server provider status.");
  });

  it("preserves the environment's authentication error", () => {
    const message = "SUBSCRIPTION_REQUIRED: This Google account cannot use Antigravity.";
    expect(
      getProviderStatusMessage({
        ...warningProvider(),
        driver: ProviderDriverKind.make("antigravity"),
        status: "error",
        auth: { status: "unauthenticated" },
        message,
      }),
    ).toBe(message);
  });

  it("points a signed-out Antigravity account to Google sign-in without a CLI command", () => {
    expect(
      getProviderStatusMessage({
        ...warningProvider(),
        driver: ProviderDriverKind.make("antigravity"),
        status: "error",
        auth: { status: "unauthenticated" },
        message: "",
      }),
    ).toBe("Open provider setup to sign in with Google.");
  });

  it("requires installation on the environment before sign-in", () => {
    expect(
      getProviderStatusMessage({
        ...warningProvider(),
        driver: ProviderDriverKind.make("antigravity"),
        displayName: "Google work account",
        installed: false,
        status: "error",
        auth: { status: "unauthenticated" },
        message: "",
      }),
    ).toBe("Open provider setup to install Antigravity on this environment.");
  });

  it("keeps CLI sign-in advice for a provider without integrated setup", () => {
    expect(
      getProviderStatusMessage({
        ...warningProvider(),
        status: "error",
        auth: { status: "unauthenticated" },
        message: "",
      }),
    ).toBe("Sign in via the CLI to authenticate again.");
  });
});
