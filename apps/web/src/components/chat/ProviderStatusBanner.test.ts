import { createI18n } from "@t3tools/client-runtime/i18n";
import { mSource } from "gt-react";
import { getProviderStatusMessage } from "./ProviderStatusBanner";
import { describe, expect, it } from "vite-plus/test";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  dismissProviderStatusBannerForSession,
  getProviderStatusBannerKey,
  getProviderStatusDismissalKey,
  isProviderStatusBannerDismissedForSession,
  shouldShowProviderStatusBanner,
  welcomeSetupFor,
} from "./ProviderStatusBanner";

const provider: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex-work"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-09-22T00:00:00Z",
  models: [],
  skills: [],
  slashCommands: [],
  compatibilityAdvisory: {
    status: "unsupported",
    message: "Unsupported version. Use 2.0.0.",
    recommendedVersion: "2.0.0",
    recommendedRange: null,
  },
};

function shownAfterDismissing(dismissed: ServerProvider, shown: ServerProvider): boolean {
  return shouldShowProviderStatusBanner(
    shown,
    getProviderStatusBannerKey(shown) === getProviderStatusBannerKey(dismissed),
  );
}

describe("compatibility banners", () => {
  it.each([
    [
      "opencode",
      "Couldn't reach the configured OpenCode server at http://127.0.0.1:4096/原文. Check that the server is running and the URL is correct.",
      "无法连接已配置的 OpenCode 服务端 http://127.0.0.1:4096/原文。请检查服务端是否正在运行，以及 URL 是否正确。",
    ],
    [
      "pi",
      "Pi launch argument '--mode' is controlled by T3 Code and cannot be overridden.",
      "Pi 启动参数 '--mode' 由 C3 Code 管理，不能覆盖。",
    ],
    [
      "cursor",
      "Cursor SDK catalog request timed out after 15000ms.",
      "Cursor SDK 模型目录请求在 15000 毫秒后超时。",
    ],
  ])("retranslates %s guidance without changing dismissal identity", (driver, message, chinese) => {
    const status: ServerProvider = {
      ...provider,
      driver: ProviderDriverKind.make(driver),
      status: "error",
      auth: { status: "unknown" },
      compatibilityAdvisory: {
        status: "supported",
        message: null,
        recommendedVersion: null,
        recommendedRange: null,
      },
      message,
    };
    const key = getProviderStatusBannerKey(status);
    expect(shouldShowProviderStatusBanner(status, false)).toBe(true);
    expect(getProviderStatusMessage(status, mSource, createI18n({ lng: "zh" }).t)).toBe(chinese);
    expect(getProviderStatusMessage(status, mSource, createI18n({ lng: "en" }).t)).toBe(
      message.replaceAll("T3 Code", "C3 Code"),
    );
    expect(getProviderStatusBannerKey(status)).toBe(key);
    expect(shouldShowProviderStatusBanner(status, key !== null)).toBe(false);
    expect(status.message).toBe(message);
  });

  it("shows and dismisses a warning on a healthy provider, then clears it after policy relaxation", () => {
    expect(shouldShowProviderStatusBanner(provider, false)).toBe(true);
    expect(shownAfterDismissing(provider, provider)).toBe(false);
    expect(shownAfterDismissing(provider, { ...provider, version: "1.0.1" })).toBe(true);
    const relaxed: ServerProvider = {
      ...provider,
      compatibilityAdvisory: {
        ...provider.compatibilityAdvisory!,
        status: "supported",
        message: null,
      },
    };
    expect(getProviderStatusBannerKey(relaxed)).toBeNull();
    expect(getProviderStatusBannerKey({ ...provider, status: "disabled" })).toBeNull();
    expect(
      getProviderStatusBannerKey({
        ...provider,
        compatibilityAdvisory: { ...provider.compatibilityAdvisory!, status: "graceful" },
      }),
    ).toBeNull();
  });
});

describe("banner dismissal", () => {
  const { compatibilityAdvisory: _advisory, ...healthy } = provider;
  const failing: ServerProvider = {
    ...healthy,
    instanceId: ProviderInstanceId.make("codex-dismissal"),
    status: "error",
    message: "Could not start Codex CLI.",
  };

  it("keeps a dismissed status hidden in other views until the status changes", () => {
    const key = getProviderStatusDismissalKey("environment-a", failing);
    expect(isProviderStatusBannerDismissedForSession(key)).toBe(false);

    dismissProviderStatusBannerForSession(key);

    expect(
      isProviderStatusBannerDismissedForSession(
        getProviderStatusDismissalKey("environment-a", failing),
      ),
    ).toBe(true);
    expect(
      isProviderStatusBannerDismissedForSession(
        getProviderStatusDismissalKey("environment-a", { ...failing, message: "Codex exited." }),
      ),
    ).toBe(false);
  });
});

describe("welcomeSetupFor", () => {
  it("sends a CLI that was never installed, or a signed-out one, to Welcome when the server can set it up", () => {
    const canSetUp = { canInstall: true, canAuthenticate: true };
    const missing = { installed: false, status: "error", auth: { status: "unknown" } } as const;
    const signedOut = { status: "error", auth: { status: "unauthenticated" } } as const;
    expect(welcomeSetupFor({ ...provider, ...missing, setup: canSetUp })).toBe("install");
    expect(welcomeSetupFor({ ...provider, ...signedOut, setup: canSetUp })).toBe("signIn");
    // An older server keeps the usual banner with its PATH advice.
    expect(welcomeSetupFor({ ...provider, ...missing })).toBe(null);
    expect(welcomeSetupFor({ ...provider, ...signedOut })).toBe(null);
    expect(welcomeSetupFor({ ...provider, setup: canSetUp })).toBe(null);
  });

  it("does not offer setup before the provider's first check has finished", () => {
    const notCheckedYet = {
      installed: false,
      version: null,
      status: "warning",
      auth: { status: "unknown" },
      message: "Claude provider status has not been checked in this session yet.",
      setup: { canInstall: true, canAuthenticate: true },
    } as const;
    expect(welcomeSetupFor({ ...provider, ...notCheckedYet })).toBe(null);
  });
});
