import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import { afterEach, expect, it, vi } from "vite-plus/test";

import release from "./convene-version.json";
import appleAppSiteAssociation from "../web/public/.well-known/apple-app-site-association.json";
import assetLinks from "../web/public/.well-known/assetlinks.json";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({
    APP_VARIANT: process.env.APP_VARIANT,
    C3_MOBILE_INTERNAL: process.env.C3_MOBILE_INTERNAL,
    T3CODE_RELAY_URL: "https://relay.example.com",
    EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: "test-clerk-key",
    T3CODE_ANDROID_GOOGLE_SERVICES_FILE: "test-google-services.json",
    T3CODE_TIMPUSH_FCM_GOOGLE_SERVICES_FILE: process.env.T3CODE_TIMPUSH_FCM_GOOGLE_SERVICES_FILE,
    T3CODE_CONVENE_APPLE_TEAM_ID: "TESTTEAMID",
    T3CODE_CONVENE_APNS_SANDBOX: process.env.T3CODE_CONVENE_APNS_SANDBOX,
    T3CODE_TIMPUSH_CONFIG_FILE: process.env.T3CODE_TIMPUSH_CONFIG_FILE,
  }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod"])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, production, or convene.",
  );
});

it("exposes push testing only in explicitly internal C3 builds", async () => {
  vi.stubEnv("C3_MOBILE_INTERNAL", "1");
  expect((await loadConfig("convene")).extra?.conveneInternal).toBe(true);
  expect((await loadConfig("production")).extra?.conveneInternal).toBeUndefined();
  vi.stubEnv("C3_MOBILE_INTERNAL", "0");
  expect((await loadConfig("convene")).extra?.conveneInternal).toBe(false);
});

it("uses Convene's app identity and leaves the upstream cloud configuration out", async () => {
  vi.stubEnv("C3_MOBILE_INTERNAL", undefined);
  vi.stubEnv("T3CODE_CONVENE_APNS_SANDBOX", "1");
  vi.stubEnv("T3CODE_TIMPUSH_FCM_GOOGLE_SERVICES_FILE", undefined);
  const config = await loadConfig("convene");
  expect(config.name).toBe("C3 Code");
  expect(config.version).toBe(release.version);
  expect(config.android?.versionCode).toBe(release.build);
  expect(config.ios?.buildNumber).toBe(String(release.build));
  expect(config.extra?.upstreamVersion).toBe((await loadConfig("production")).version);
  expect(config.scheme).toBe("t3code-convene");
  expect(config.icon).toBe("../../assets/convene/app-icon-1024.png");
  expect(config.ios).toMatchObject({
    bundleIdentifier: "tech.ziqi.c3code.mobile",
    infoPlist: { CFBundleLocalizations: ["en", "zh-Hans"] },
    appleTeamId: "TESTTEAMID",
    entitlements: {
      "keychain-access-groups": ["$(AppIdentifierPrefix)tech.ziqi.c3code.mobile"],
    },
  });
  expect(config.ios?.associatedDomains).toBeUndefined();
  expect(config.ios?.icon).toBe(config.icon);
  expect(config.android).toMatchObject({
    package: "tech.ziqi.c3code.mobile",
    intentFilters: [],
    adaptiveIcon: {
      foregroundImage: "../../assets/convene/android-foreground.png",
      backgroundImage: "../../assets/convene/android-background.png",
      monochromeImage: "../../assets/convene/android-monochrome.png",
    },
  });
  expect(config.android?.googleServicesFile).toBeUndefined();
  expect(config.owner).toBeUndefined();
  expect(config.extra).toEqual({
    upstreamVersion: config.extra?.upstreamVersion,
    conveneInternal: false,
    appVariant: "convene",
    iosPersonalTeamBuild: false,
  });
  expect(config.plugins).toEqual(
    expect.arrayContaining([
      [
        "expo-notifications",
        expect.objectContaining({
          mode: "development",
          icon: "../../assets/convene/android-notification.png",
        }),
      ],
      "./plugins/withConveneTimPush.cjs",
    ]),
  );
});

it("uses the Convene Firebase project for the C3 Code Android build", async () => {
  vi.stubEnv("T3CODE_TIMPUSH_FCM_GOOGLE_SERVICES_FILE", "c3-google-services.json");
  expect((await loadConfig("convene")).android?.googleServicesFile).toBe("c3-google-services.json");
  expect((await loadConfig("production")).android?.googleServicesFile).toBe(
    "test-google-services.json",
  );
});

it.each([
  [undefined, "com.t3tools.t3code"],
  ["production", "com.t3tools.t3code"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  vi.stubEnv("T3CODE_TIMPUSH_CONFIG_FILE", "test-timpush-configs.json");
  const config = await loadConfig(value);
  expect(config.name).toBe("T3 Code");
  expect(config.ios?.icon).toBe("../../assets/prod/app-icon.icon");
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  // Copied thread links open this app only while app.t3.codes lists it.
  const host = new URL(DEFAULT_HOSTED_APP_URL).host;
  expect(config.ios?.associatedDomains).toContain(`applinks:${host}`);
  expect(appleAppSiteAssociation.applinks.details[0]?.appIDs).toContain(
    `${config.ios?.appleTeamId}.${identifier}`,
  );
  expect(config.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host, pathPrefix: "/threads/" },
  ]);
  expect(assetLinks.map((link) => link.target.package_name)).toContain(identifier);
  expect(config.plugins).not.toContain("./plugins/withConveneTimPush.cjs");
});
