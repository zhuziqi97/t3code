import { afterEach, expect, it, vi } from "vite-plus/test";
vi.mock("~/env", () => ({ isElectron: true, isSecretsFeatureEnabled: false }));
import { changeLanguage } from "../../i18n";
import {
  filterAvailableSettingsSearchItems,
  getSettingsSearchTargetScope,
  searchableSetting,
  searchSettings,
} from "./settingsSearch";

afterEach(async () => {
  await changeLanguage("en");
});

it("only offers the desktop join-request setting when T3 Connect is configured", async () => {
  for (const language of ["zh", "en"] as const) {
    await changeLanguage(language);
    for (const hasCloudPublicConfig of [false, true]) {
      const items = filterAvailableSettingsSearchItems({
        hasCloudPublicConfig,
        hasEnvironment: true,
        hasProviderSettingsEnvironment: false,
        canManageLocalBackend: false,
        isWslSettingsRowVisible: false,
        hasThreadAutoSettlement: false,
      });
      expect(items.some((item) => item.id === "host-request-notifications")).toBe(
        hasCloudPublicConfig,
      );
      expect(items.some((item) => item.id === "thread-notifications")).toBe(true);
    }
  }
});
it("finds desktop update controls from bilingual queries and keeps the device-local destination", async () => {
  for (const language of ["zh", "en"] as const) {
    await changeLanguage(language);
    for (const query of [
      "桌面更新",
      "检查更新",
      "更新渠道",
      "Desktop updates",
      "check for updates",
    ]) {
      expect(searchSettings(query)).toContainEqual(
        expect.objectContaining({
          id: "desktop-updates",
          title: language === "zh" ? "桌面更新" : "Desktop updates",
          to: "/settings/about",
          desktopOnly: true,
        }),
      );
    }
    expect(searchableSetting("desktop-updates").id).toBe("desktop-updates");
    expect(getSettingsSearchTargetScope("desktop-updates")?.scope).toBeNull();
  }
});

it("finds the desktop relay installation through its original Chinese query", async () => {
  await changeLanguage("zh");
  expect(searchSettings("安装中继")).toContainEqual(
    expect.objectContaining({
      id: "t3-connect",
      to: "/settings/access",
      targetId: "access-settings",
    }),
  );
});

it("names the installed C3 CLI and still finds its settings under the old command", async () => {
  for (const [language, title] of [
    ["en", "c3-code command"],
    ["zh", "c3-code 命令"],
  ] as const) {
    await changeLanguage(language);
    for (const query of ["c3-code", "t3code-convene"]) {
      expect(searchSettings(query)).toContainEqual(
        expect.objectContaining({ id: "cli-command", title, to: "/settings/about" }),
      );
    }
  }
});
