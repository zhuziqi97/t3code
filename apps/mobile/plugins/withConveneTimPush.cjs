const fs = require("node:fs/promises");
const path = require("node:path");
const {
  AndroidConfig,
  withAppBuildGradle,
  withAndroidManifest,
  withDangerousMod,
  withMainApplication,
  withProjectBuildGradle,
  withSettingsGradle,
} = require("expo/config-plugins");

const TIM_PUSH_VERSION = "9.1.7824";
const HUAWEI_MAVEN = [
  "    maven {",
  "      url 'https://developer.huawei.com/repo/'",
  "      content { includeGroupByRegex 'com[.]huawei[.].*' }",
  "    }",
].join("\n");

function insertAfter(contents, anchor, lines) {
  const replacement = `${anchor}\n${lines}`;
  if (contents.includes(replacement)) return contents;
  if (!contents.includes(anchor)) {
    throw new Error(`Convene TIMPush: could not find ${anchor} in the Expo Android template.`);
  }
  return contents.replace(anchor, () => replacement);
}

async function readSettings(projectRoot, file, name) {
  const text = await fs.readFile(path.resolve(projectRoot, file), "utf8");
  try {
    const value = JSON.parse(text);
    if (!value || Array.isArray(value) || typeof value !== "object" || !Object.keys(value).length) {
      throw new Error("Empty configuration");
    }
    return { text, value };
  } catch {
    throw new Error(`Convene TIMPush requires the JSON downloaded as ${name}.`);
  }
}

module.exports = function withConveneTimPush(config) {
  const hasFcm = Boolean(config.android?.googleServicesFile);

  config = withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults;
    AndroidConfig.Permissions.addPermission(manifest, "android.permission.FOREGROUND_SERVICE");
    AndroidConfig.Permissions.addPermission(
      manifest,
      "android.permission.FOREGROUND_SERVICE_SPECIAL_USE",
    );
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
    const name = "tech.ziqi.convenepush.ConvenePushService";
    app.service = [
      ...(app.service ?? []).filter((service) => service.$["android:name"] !== name),
      {
        $: {
          "android:name": name,
          "android:exported": "false",
          "android:foregroundServiceType": "specialUse",
        },
        property: [
          {
            $: {
              "android:name": "android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE",
              "android:value": "User-enabled delivery of Convene work notifications",
            },
          },
        ],
      },
    ];
    return mod;
  });

  if (hasFcm) {
    config = withAndroidManifest(config, (mod) => {
      const manifest = mod.modResults;
      manifest.manifest.$["xmlns:tools"] ??= "http://schemas.android.com/tools";
      const app = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
      const relayService = "expo.modules.t3agentnotifications.AgentMessagingService";
      // Android dispatches MESSAGING_EVENT to one service. TIMPush owns FCM in this build.
      app.service = [
        ...(app.service ?? []).filter((service) => service.$["android:name"] !== relayService),
        { $: { "android:name": relayService, "tools:node": "remove" } },
      ];
      return mod;
    });
  }

  config = withSettingsGradle(config, (mod) => {
    // AGConnect checks libs.plugins.android.application when Expo leaves the AGP classpath unversioned.
    mod.modResults.contents = insertAfter(
      mod.modResults.contents,
      "expoAutolinking.useExpoVersionCatalog()",
      `
dependencyResolutionManagement {
  versionCatalogs {
    create('libs') {
      from(files(new File(expoAutolinking.reactNativeGradlePlugin, 'gradle/libs.versions.toml')))
      plugin('android-application', 'com.android.application').versionRef('agp')
    }
  }
}`,
    );
    return mod;
  });

  config = withProjectBuildGradle(config, (mod) => {
    let contents = mod.modResults.contents;
    contents = insertAfter(contents, "buildscript {\n  repositories {", HUAWEI_MAVEN);
    contents = insertAfter(contents, "allprojects {\n  repositories {", HUAWEI_MAVEN);
    contents = insertAfter(
      contents,
      "  dependencies {",
      "    classpath('com.huawei.agconnect:agcp:1.9.6.300')",
    );
    mod.modResults.contents = contents;
    return mod;
  });

  config = withAppBuildGradle(config, (mod) => {
    let contents = mod.modResults.contents;
    contents = insertAfter(
      contents,
      'apply plugin: "com.android.application"',
      "apply plugin: 'com.huawei.agconnect'",
    );
    contents = insertAfter(
      contents,
      "dependencies {",
      [
        "    implementation 'io.github.centrifugal:centrifuge-java:0.8.0'",
        `    implementation 'com.tencent.timpush:timpush:${TIM_PUSH_VERSION}'`,
        `    implementation 'com.tencent.timpush:huawei:${TIM_PUSH_VERSION}'`,
        ...(hasFcm ? [`    implementation 'com.tencent.timpush:fcm:${TIM_PUSH_VERSION}'`] : []),
      ].join("\n"),
    );
    mod.modResults.contents = contents;
    return mod;
  });

  config = withMainApplication(config, (mod) => {
    let contents = mod.modResults.contents;
    contents = insertAfter(
      contents,
      "PackageList(this).packages.apply {",
      "          add(tech.ziqi.convenepush.ConveneTimPushPackage())",
    );
    contents = insertAfter(
      contents,
      "    super.onCreate()",
      "    tech.ziqi.convenepush.ConveneTimPushPackage.installClickListener(this)",
    );
    mod.modResults.contents = contents;
    return mod;
  });

  return withDangerousMod(config, [
    "android",
    async (mod) => {
      const configFile = process.env.T3CODE_TIMPUSH_CONFIG_FILE;
      const huaweiServicesFile = process.env.T3CODE_TIMPUSH_HUAWEI_SERVICES_FILE;
      const appKey = process.env.T3CODE_TIMPUSH_APP_KEY;
      const sdkAppId = Number(process.env.T3CODE_TIMPUSH_SDK_APP_ID);
      if (
        !configFile ||
        !huaweiServicesFile ||
        !appKey?.trim() ||
        !Number.isInteger(sdkAppId) ||
        sdkAppId <= 0 ||
        sdkAppId > 2147483647
      ) {
        throw new Error(
          "Convene TIMPush requires T3CODE_TIMPUSH_CONFIG_FILE, T3CODE_TIMPUSH_HUAWEI_SERVICES_FILE, T3CODE_TIMPUSH_SDK_APP_ID and T3CODE_TIMPUSH_APP_KEY.",
        );
      }
      const projectRoot = mod.modRequest.projectRoot;
      const timPush = await readSettings(projectRoot, configFile, "timpush-configs.json");
      const huawei = await readSettings(projectRoot, huaweiServicesFile, "agconnect-services.json");
      const packageName = mod.android?.package;
      const appPackages = [
        huawei.value.client?.package_name,
        huawei.value.app_info?.package_name,
        ...(Array.isArray(huawei.value.appInfos)
          ? huawei.value.appInfos.map((app) => app.package_name)
          : []),
      ];
      if (!packageName || !appPackages.includes(packageName)) {
        throw new Error(`Convene TIMPush requires agconnect-services.json for ${packageName}.`);
      }
      const appDir = path.join(mod.modRequest.platformProjectRoot, "app");
      const sourceDir = path.join(appDir, "src/main/java/tech/ziqi/convenepush");
      const assetsDir = path.join(appDir, "src/main/assets");
      await fs.mkdir(sourceDir, { recursive: true });
      await fs.mkdir(assetsDir, { recursive: true });
      await fs.writeFile(path.join(assetsDir, "timpush-configs.json"), timPush.text);
      await fs.writeFile(path.join(appDir, "agconnect-services.json"), huawei.text);
      const sources = path.join(__dirname, "convene-push/tech/ziqi/convenepush");
      for (const file of await fs.readdir(sources)) {
        await fs.copyFile(path.join(sources, file), path.join(sourceDir, file));
      }
      const key = JSON.stringify(appKey).replaceAll("$", "\\$");
      await fs.writeFile(
        path.join(sourceDir, "ConveneTimPushConfig.kt"),
        [
          "package tech.ziqi.convenepush",
          "",
          `internal const val SDK_APP_ID = ${sdkAppId}`,
          `internal const val APP_KEY = ${key}`,
          "",
        ].join("\n"),
      );
      return mod;
    },
  ]);
};
