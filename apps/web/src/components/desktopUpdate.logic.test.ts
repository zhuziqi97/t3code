import { i18n } from "../i18n";
import {
  getArm64IntelBuildWarningDescription,
  getDesktopUpdateInstallConfirmationMessage,
  shouldShowArm64IntelBuildWarning,
  shouldToastDesktopUpdateActionResult,
} from "./desktopUpdate.logic";
import { formatDesktopUpdateMessage } from "@t3tools/client-runtime/i18n";
import { describe, expect, it } from "vite-plus/test";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";

import {
  canCheckForUpdate,
  getDesktopUpdateReleaseHistoryUrl,
  getDesktopUpdateReleaseUrl,
  getDesktopUpdateButtonTooltip,
  getDesktopUpdateActionError,
  installDesktopUpdate,
  resolveDesktopUpdateButtonAction,
  getDesktopUpdateNoticeIdentity,
  getDesktopUpdateIdleTooltip,
  claimDesktopUpdateNotice,
} from "./desktopUpdate.logic";

const baseState: DesktopUpdateState = {
  enabled: true,
  status: "idle",
  channel: "latest",
  currentVersion: "1.0.0",
  hostArch: "x64",
  appArch: "x64",
  runningUnderArm64Translation: false,
  availableVersion: null,
  downloadedVersion: null,
  releaseNotes: [],
  omittedReleaseCount: 0,
  downloadPercent: null,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: false,
};

describe("Convene client update notices", () => {
  const available: DesktopUpdateState = {
    ...baseState,
    status: "available",
    availableVersion: "1.1.0",
    convene: {
      baseUrl: "https://platform.example/prefix",
      currentBuildId: "installed",
      releaseVersion: "1.1.0",
      releaseBuildId: "build-a",
      relation: "newer",
      downloadUrl: "https://platform.example/prefix/downloads/file/versions/build-a/client.deb",
      downloadsUrl: "https://platform.example/prefix/downloads/latest",
      helpUrl: "https://platform.example/prefix/help/t3code",
    },
  };

  it("does not notify again when the same discovered release is rechecked", () => {
    const notified = new Set<string>();
    expect(claimDesktopUpdateNotice(available, notified)).toBe(true);
    expect(claimDesktopUpdateNotice(available, notified)).toBe(false);
    const checking = { ...available, status: "checking" as const };
    expect(getDesktopUpdateNoticeIdentity(checking)).toBe(
      getDesktopUpdateNoticeIdentity(available),
    );
    expect(claimDesktopUpdateNotice(checking, notified)).toBe(false);
    expect(
      claimDesktopUpdateNotice({ ...available, checkedAt: "2026-10-26T04:00:00Z" }, notified),
    ).toBe(false);
  });

  it("gives the same version on another platform its own notice, without renotifying on return", () => {
    const notified = new Set<string>();
    expect(claimDesktopUpdateNotice(available, notified)).toBe(true);
    const other = {
      ...available,
      convene: { ...available.convene!, baseUrl: "https://other.example/prefix" },
    };
    expect(claimDesktopUpdateNotice(other, notified)).toBe(true);
    expect(claimDesktopUpdateNotice(available, notified)).toBe(false);
  });

  it("notifies for a new build of the same version and keeps the downloads fallback", () => {
    const notified = new Set<string>();
    claimDesktopUpdateNotice(available, notified);
    const revision = {
      ...available,
      convene: {
        ...available.convene!,
        releaseBuildId: "build-b",
        relation: "different-build" as const,
        downloadUrl: null,
      },
    };
    expect(claimDesktopUpdateNotice(revision, notified)).toBe(true);
    expect(resolveDesktopUpdateButtonAction(revision)).toBe("open-download");
    expect(claimDesktopUpdateNotice(revision, notified)).toBe(false);
  });

  it("clears the notice identity after unpairing or a failed check without claiming current", () => {
    expect(getDesktopUpdateNoticeIdentity(null)).toBeNull();
    expect(
      getDesktopUpdateNoticeIdentity({
        ...available,
        availableVersion: null,
        status: "error",
        errorContext: "check",
      }),
    ).toBeNull();
    expect(
      getDesktopUpdateNoticeIdentity({
        ...available,
        convene: { ...available.convene!, baseUrl: null },
      }),
    ).toBeNull();
    expect(claimDesktopUpdateNotice({ ...available, status: "checking" }, new Set())).toBe(false);
    expect(claimDesktopUpdateNotice(baseState, new Set())).toBe(false);
  });
});

describe("desktop update button state", () => {
  it("opens only the paired platform download and never offers install for Convene", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      status: "available",
      availableVersion: "1.1.0",
      downloadedVersion: "1.0.1",
      convene: {
        baseUrl: "https://platform.example/prefix",
        currentBuildId: "local",
        releaseVersion: "1.1.0",
        releaseBuildId: "release",
        relation: "newer",
        downloadUrl: "https://platform.example/prefix/downloads/file/versions/build/client.deb",
        downloadsUrl: "https://platform.example/prefix/downloads/latest",
        helpUrl: "https://platform.example/prefix/help/t3code",
      },
    };
    expect(
      getDesktopUpdateButtonTooltip(state, i18n.getFixedT("en"), "Org /raw/update policy"),
    ).toBe("Org /raw/update policy");
    expect(resolveDesktopUpdateButtonAction(state)).toBe("open-download");
    expect(resolveDesktopUpdateButtonAction({ ...state, status: "downloaded" })).toBe("none");
    expect(
      resolveDesktopUpdateButtonAction({
        ...state,
        convene: { ...state.convene!, downloadUrl: null },
      }),
    ).toBe("open-download");
    expect(getDesktopUpdateReleaseUrl("1.1.0", state)).toBe(state.convene?.helpUrl);
    expect(getDesktopUpdateReleaseHistoryUrl(state)).toBe(
      "https://platform.example/prefix/downloads/versions",
    );
    expect(
      getDesktopUpdateReleaseHistoryUrl({
        ...state,
        convene: { ...state.convene!, baseUrl: null },
      }),
    ).toBeNull();
  });

  it("allows install action for Convene only when the local AppImage static-delta pilot is downloaded", () => {
    const pilotAvailable: DesktopUpdateState = {
      ...baseState,
      status: "available",
      availableVersion: "0.1.18-3",
      downloadedVersion: null,
      convene: {
        baseUrl: "https://platform.example/prefix",
        currentBuildId: "local",
        releaseVersion: "0.1.18-3",
        releaseBuildId: "release",
        relation: "newer",
        downloadUrl: "https://platform.example/prefix/downloads/file/versions/build/C3.AppImage",
        downloadsUrl: "https://platform.example/prefix/help/t3code",
        helpUrl: "https://platform.example/prefix/help/t3code",
        appImageDeltaPilot: true,
      },
    };
    expect(resolveDesktopUpdateButtonAction(pilotAvailable)).toBe("open-download");
    expect(resolveDesktopUpdateButtonAction({ ...pilotAvailable, status: "downloading" })).toBe(
      "none",
    );
    expect(
      resolveDesktopUpdateButtonAction({
        ...pilotAvailable,
        status: "downloaded",
        downloadedVersion: null,
      }),
    ).toBe("none");
    const pilotDownloaded: DesktopUpdateState = {
      ...pilotAvailable,
      status: "downloaded",
      downloadedVersion: "0.1.18-3",
    };
    expect(resolveDesktopUpdateButtonAction(pilotDownloaded)).toBe("install");
    expect(getDesktopUpdateButtonTooltip(pilotDownloaded)).toBe(
      "Update 0.1.18-3 downloaded. Click to replace the AppImage.",
    );
    expect(getDesktopUpdateInstallConfirmationMessage(pilotDownloaded)).toBe(
      "Replace the AppImage with update 0.1.18-3 now?\n\nC3 Code will not restart automatically. Quit and reopen C3 Code when you're ready to use the new version.",
    );
    const pilotApplied: DesktopUpdateState = {
      ...pilotAvailable,
      status: "up-to-date",
      availableVersion: null,
      downloadedVersion: null,
      message:
        "Update 0.1.18-3 has been applied to the AppImage. Quit and reopen C3 Code to finish updating.",
    };
    expect(resolveDesktopUpdateButtonAction(pilotApplied)).toBe("none");
    expect(getDesktopUpdateButtonTooltip(pilotApplied)).toContain("Quit and reopen C3 Code");
    expect(
      resolveDesktopUpdateButtonAction({
        ...pilotAvailable,
        status: "error",
        errorContext: "install",
        downloadedVersion: "0.1.18-3",
      }),
    ).toBe("install");
  });

  it("shows a download action when an update is available", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      status: "available",
      availableVersion: "1.1.0",
    };
    expect(resolveDesktopUpdateButtonAction(state)).toBe("download");
  });

  it("keeps retry action available after a download error", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      status: "error",
      availableVersion: "1.1.0",
      message: "network timeout",
      errorContext: "download",
      canRetry: true,
    };
    expect(resolveDesktopUpdateButtonAction(state)).toBe("download");
    expect(getDesktopUpdateButtonTooltip(state)).toContain("Click to retry");
  });

  it("reports an install the desktop refuses after accepting it", async () => {
    const downloaded: DesktopUpdateState = {
      ...baseState,
      status: "downloaded",
      availableVersion: "1.1.0",
      downloadedVersion: "1.1.0",
    };
    const failed: DesktopUpdateState = {
      ...downloaded,
      message: "OSStatus error -60006.",
      errorContext: "install",
      canRetry: true,
    };
    const listeners = new Set<(state: DesktopUpdateState) => void>();
    const emit = (state: DesktopUpdateState) => listeners.forEach((listener) => listener(state));
    const install = installDesktopUpdate({
      onUpdateState: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      installUpdate: async () => {
        // A retry's pre-install check can restore the previous failure before the restart starts.
        emit(failed);
        return { accepted: true, completed: false, state: downloaded };
      },
    });
    let settled = false;
    void install.then(() => {
      settled = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    emit(failed);
    const result = await install;
    expect(getDesktopUpdateActionError(result)).toBe("OSStatus error -60006.");
    expect(listeners.size).toBe(0);
  });

  it("prefers a newly available release over a stale downloaded version", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      status: "available",
      availableVersion: "1.2.0",
      downloadedVersion: "1.1.0",
    };
    expect(resolveDesktopUpdateButtonAction(state)).toBe("download");
  });

  it("hides the install action while checking for a newer release", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      status: "checking",
      availableVersion: "1.1.0",
      downloadedVersion: "1.1.0",
      downloadPercent: 100,
    };
    expect(resolveDesktopUpdateButtonAction(state)).toBe("none");
  });
});

describe("desktop update UI helpers", () => {
  it("builds the stable release URL for a downloaded version", () => {
    expect(getDesktopUpdateReleaseUrl("0.0.30", undefined, "pingdotgg/t3code")).toBe(
      "https://github.com/pingdotgg/t3code/releases/tag/v0.0.30",
    );
  });

  it("uses the configured desktop update repository for release URLs", () => {
    expect(getDesktopUpdateReleaseUrl("1.2.3", undefined, "JustYannicc/t3code")).toBe(
      "https://github.com/JustYannicc/t3code/releases/tag/v1.2.3",
    );
    expect(getDesktopUpdateReleaseHistoryUrl(undefined, "JustYannicc/t3code")).toBe(
      "https://github.com/JustYannicc/t3code/releases",
    );
  });

  it.each(["owner/repo/extra", "owner#notes/repo", "owner/repo?tab=notes"])(
    "omits release links for an invalid configured repository: %s",
    (repository) => {
      expect(getDesktopUpdateReleaseHistoryUrl(undefined, repository)).toBeNull();
      expect(getDesktopUpdateReleaseUrl("1.2.3", undefined, repository)).toBeNull();
    },
  );

  it("builds the nightly release URL without dropping its version suffix", () => {
    expect(
      getDesktopUpdateReleaseUrl("0.0.30-nightly.20260728.931", undefined, "pingdotgg/t3code"),
    ).toBe("https://github.com/pingdotgg/t3code/releases/tag/v0.0.30-nightly.20260728.931");
  });

  it("omits the release URL when the updater does not report a version", () => {
    expect(getDesktopUpdateReleaseUrl(null)).toBeNull();
    expect(getDesktopUpdateReleaseUrl("  ")).toBeNull();
    expect(getDesktopUpdateReleaseUrl("1.2.3", undefined, "")).toBeNull();
    expect(getDesktopUpdateReleaseHistoryUrl(undefined, "")).toBeNull();
  });

  it("builds the release history URL", () => {
    expect(getDesktopUpdateReleaseHistoryUrl(undefined, "pingdotgg/t3code")).toBe(
      "https://github.com/pingdotgg/t3code/releases",
    );
  });

  it("toasts only for actionable updater errors", () => {
    expect(
      shouldToastDesktopUpdateActionResult({
        accepted: true,
        completed: false,
        state: { ...baseState, message: "checksum mismatch" },
      }),
    ).toBe(true);
    expect(
      shouldToastDesktopUpdateActionResult({
        accepted: true,
        completed: false,
        state: { ...baseState, message: null },
      }),
    ).toBe(false);
    expect(
      shouldToastDesktopUpdateActionResult({
        accepted: true,
        completed: true,
        state: { ...baseState, message: "checksum mismatch" },
      }),
    ).toBe(false);
  });

  it("shows an Apple Silicon warning for Intel builds under Rosetta", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      hostArch: "arm64",
      appArch: "x64",
      runningUnderArm64Translation: true,
    };

    expect(shouldShowArm64IntelBuildWarning(state)).toBe(true);
    expect(getArm64IntelBuildWarningDescription(state)).toContain("Apple Silicon");
    expect(getArm64IntelBuildWarningDescription(state)).toContain("Intel build");
  });

  it("changes the warning copy when a native build update is ready to download", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      hostArch: "arm64",
      appArch: "x64",
      runningUnderArm64Translation: true,
      status: "available",
      availableVersion: "1.1.0",
    };

    expect(getArm64IntelBuildWarningDescription(state)).toContain("Download the available update");
  });

  it("includes the downloaded version in the install confirmation copy", () => {
    expect(
      getDesktopUpdateInstallConfirmationMessage({
        availableVersion: "1.1.0",
        downloadedVersion: "1.1.1",
      }),
    ).toContain("Install update 1.1.1 and restart C3 Code?");
  });

  it("falls back to generic install confirmation copy when no version is available", () => {
    expect(
      getDesktopUpdateInstallConfirmationMessage({
        availableVersion: null,
        downloadedVersion: null,
      }),
    ).toContain("Install update and restart C3 Code?");
  });

  it("keeps the same install confirmation copy across desktop platforms", () => {
    expect(
      getDesktopUpdateInstallConfirmationMessage({
        availableVersion: "1.1.0",
        downloadedVersion: "1.1.0",
      }),
    ).toBe(
      "Install update 1.1.0 and restart C3 Code?\n\nAny running tasks will be interrupted. Make sure you're ready before continuing.",
    );
  });
});

describe("canCheckForUpdate", () => {
  it("returns true once an update has been downloaded so newer releases can be found", () => {
    expect(
      canCheckForUpdate({
        ...baseState,
        status: "downloaded",
        availableVersion: "1.1.0",
        downloadedVersion: "1.1.0",
      }),
    ).toBe(true);
  });
});

it("formats native T3 disabled reasons and preserves arbitrary updater diagnostics", () => {
  const t = i18n.getFixedT("zh");
  expect(
    getDesktopUpdateIdleTooltip(
      {
        ...baseState,
        enabled: false,
        status: "disabled",
        message: "Automatic updates are not available because no update feed is configured.",
      },
      t,
    ),
  ).toEqual({
    title: "更新不可用",
    detail: "未配置更新源，无法自动更新。",
  });
  expect(
    getDesktopUpdateIdleTooltip(
      {
        ...baseState,
        enabled: false,
        status: "disabled",
        message: "Network download error /tmp/原文 404",
      },
      t,
    ),
  ).toEqual({
    title: "更新不可用",
    detail: "Network download error /tmp/原文 404",
  });
  expect(getDesktopUpdateIdleTooltip(baseState, t)).toEqual({ title: "检查更新", detail: null });
  expect(
    getDesktopUpdateButtonTooltip(
      { ...baseState, status: "available", availableVersion: "1.1.0", notAppliedVersion: "1.1.0" },
      t,
    ),
  ).toBe("更新 1.1.0 未生效。点击重试。");
  expect(
    formatDesktopUpdateMessage(
      "Automatic updates are not available because no update feed is configured.",
      t,
    ),
  ).toBe("未配置更新源，无法自动更新。");
  expect(
    formatDesktopUpdateMessage(
      "Automatic updates are only available in packaged production builds.",
      t,
    ),
  ).toBe("仅打包后的正式构建支持自动更新。");
  expect(
    formatDesktopUpdateMessage(
      "Automatic updates are disabled by the T3CODE_DISABLE_AUTO_UPDATE setting.",
      t,
    ),
  ).toBe("T3CODE_DISABLE_AUTO_UPDATE 设置已禁用自动更新。");
  expect(
    formatDesktopUpdateMessage(
      "Automatic updates on Linux require the AppImage or the .deb package.",
      t,
    ),
  ).toBe("Linux 自动更新需要使用 AppImage 或 .deb 软件包。");
  expect(formatDesktopUpdateMessage("Network download error /tmp/原文 404", t)).toBe(
    "Network download error /tmp/原文 404",
  );
  expect(formatDesktopUpdateMessage("", t)).toBe("");
});

it("formats the exact channel and action templates emitted by the desktop updater", () => {
  const t = i18n.getFixedT("zh");
  expect(
    formatDesktopUpdateMessage(
      "Cannot change the desktop update channel to nightly while an update download action is in progress.",
      t,
    ),
  ).toBe("正在执行更新下载操作，无法将桌面更新通道切换为 nightly。");
  expect(
    formatDesktopUpdateMessage("Failed to persist the latest desktop update channel.", t),
  ).toBe("无法保存桌面更新通道 latest。");
  expect(
    formatDesktopUpdateMessage("Desktop updater background operation reported an error.", t),
  ).toBe("桌面更新程序的后台操作报告了错误。");
  expect(formatDesktopUpdateMessage("Desktop update install action failed unexpectedly.", t)).toBe(
    "桌面更新的安装操作意外失败。",
  );
  expect(
    formatDesktopUpdateMessage(
      "Update 0.1.18-3 has been applied to the AppImage. Quit and reopen C3 Code to finish updating.",
      t,
    ),
  ).toBe("AppImage 已更新至 0.1.18-3。退出并重新打开 C3 Code 后即可使用新版。");
});
