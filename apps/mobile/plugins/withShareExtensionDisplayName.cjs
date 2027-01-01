"use strict";

// Expo replaces the empty signing team with appleTeamId. Reverse-ordered mods run after extension creation.

const fs = require("fs");
const path = require("path");
const { IOSConfig, withDangerousMod, withXcodeProject } = require("expo/config-plugins");

const TARGET_NAME = "expo-sharing-extension";

function stripComments(section) {
  return Object.fromEntries(
    Object.entries(section ?? {}).filter(([key]) => !key.endsWith("_comment")),
  );
}

function findByName(section, name) {
  return Object.entries(stripComments(section)).find(([, value]) => value?.name === name) ?? null;
}

function escapeXml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function withDisplayNamePlist(config, displayName) {
  return withDangerousMod(config, [
    "ios",
    (cfg) => {
      const plistPath = path.join(cfg.modRequest.platformProjectRoot, TARGET_NAME, "Info.plist");
      if (!fs.existsSync(plistPath)) {
        throw new Error(
          `${TARGET_NAME}/Info.plist was not generated. Register withShareExtensionDisplayName before expo-sharing.`,
        );
      }
      const source = fs.readFileSync(plistPath, "utf8");
      const displayNamePattern = /(<key>CFBundleDisplayName<\/key>\s*<string>)[^<]*(<\/string>)/;
      if (!displayNamePattern.test(source)) {
        throw new Error(`Could not update CFBundleDisplayName in ${plistPath}.`);
      }
      const next = source.replace(displayNamePattern, `$1${escapeXml(displayName)}$2`);
      if (next !== source) {
        fs.writeFileSync(plistPath, next);
      }
      return cfg;
    },
  ]);
}

function withExtensionDisplayNameBuildSetting(config, displayName) {
  return withXcodeProject(config, (cfg) => {
    const objects = cfg.modResults.hash.project.objects;
    const targetEntry = findByName(objects.PBXNativeTarget, TARGET_NAME);
    if (!targetEntry) {
      throw new Error(
        `${TARGET_NAME} Xcode target was not generated. Register withShareExtensionDisplayName before expo-sharing.`,
      );
    }
    if (cfg.extra?.appVariant === "convene") {
      // CocoaPods aggregates SDK reasons for the app only. The extension has its own resources.
      const filepath = "PrivacyInfo.xcprivacy";
      fs.copyFileSync(
        path.join(__dirname, "ShareExtension.xcprivacy"),
        path.join(cfg.modRequest.platformProjectRoot, TARGET_NAME, filepath),
      );
      // expo-sharing names this phase "Embed Foundation Extensions". xcode's
      // default "Resources" lookup would instead add both files to the main app.
      const resources = targetEntry[1].buildPhases
        .map(({ value }) => objects.PBXResourcesBuildPhase[value])
        .find(Boolean);
      if (!resources) throw new Error(`Missing resources phase for ${TARGET_NAME}.`);
      const localizedName = require("../locales/zh-Hans.json").ios.CFBundleDisplayName;
      const strings = "zh-Hans.lproj/InfoPlist.strings";
      const stringsPath = path.join(cfg.modRequest.platformProjectRoot, TARGET_NAME, strings);
      fs.mkdirSync(path.dirname(stringsPath), { recursive: true });
      fs.writeFileSync(stringsPath, `"CFBundleDisplayName" = "${localizedName}";\n`);
      for (const resource of [filepath, strings]) {
        IOSConfig.XcodeUtils.addFileToGroupAndLink({
          filepath: resource,
          groupName: TARGET_NAME,
          project: cfg.modResults,
          targetUuid: targetEntry[0],
          addFileToProject({ project, file }) {
            project.addToPbxFileReferenceSection(file);
            project.addToPbxBuildFileSection(file);
            resources.files.push({ value: file.uuid, comment: resource });
          },
        });
      }
    }
    const target = targetEntry[1];
    const configurationList = stripComments(objects.XCConfigurationList)[
      target.buildConfigurationList
    ];
    if (!configurationList) {
      throw new Error(`Could not find build configurations for ${TARGET_NAME}.`);
    }
    const buildConfigurations = stripComments(objects.XCBuildConfiguration);
    for (const reference of configurationList.buildConfigurations ?? []) {
      const buildConfiguration = buildConfigurations[reference.value];
      if (buildConfiguration?.buildSettings) {
        buildConfiguration.buildSettings.INFOPLIST_KEY_CFBundleDisplayName = `"${displayName}"`;
      }
    }
    return cfg;
  });
}

module.exports = function withShareExtensionDisplayName(config) {
  const displayName = config.name;
  return withExtensionDisplayNameBuildSetting(
    withDisplayNamePlist(config, displayName),
    displayName,
  );
};
