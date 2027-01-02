const path = require("node:path");
const { XML, withFinalizedMod } = require("expo/config-plugins");

const splashTheme = "Theme.App.SplashScreen";
const splashBehavior = "android:windowSplashScreenBehavior";

async function qualifySplashTheme(resourcesDir) {
  const basePath = path.join(resourcesDir, "values", "styles.xml");
  const base = await XML.readXMLAsync({ path: basePath });
  const theme = base.resources.style?.find((style) => style.$.name === splashTheme);
  if (!theme?.item?.some((item) => item.$.name === splashBehavior)) return;

  // Android selects the complete style for the API qualifier, including the inherited theme.
  const api33Path = path.join(resourcesDir, "values-v33", "styles.xml");
  const api33 = await XML.readXMLAsync({ path: api33Path, fallback: "<resources/>" });
  api33.resources = api33.resources || {};
  api33.resources.style = [
    ...(api33.resources.style ?? []).filter((style) => style.$.name !== splashTheme),
    { ...theme },
  ];
  theme.item = theme.item.filter((item) => item.$.name !== splashBehavior);
  await XML.writeXMLAsync({ path: api33Path, xml: api33 });
  await XML.writeXMLAsync({ path: basePath, xml: base });
}

module.exports = (config) =>
  withFinalizedMod(config, [
    "android",
    async (mod) => {
      const resourcesDir = path.join(
        mod.modRequest.platformProjectRoot,
        "app",
        "src",
        "main",
        "res",
      );
      await qualifySplashTheme(resourcesDir);

      const stringsPath = path.join(resourcesDir, "values", "strings.xml");
      const strings = await XML.readXMLAsync({ path: stringsPath });
      const version = strings.resources.string?.find(
        (string) => string.$.name === "expo_runtime_version",
      );
      if (version && version.$.translatable !== "false") {
        version.$.translatable = "false";
        await XML.writeXMLAsync({ path: stringsPath, xml: strings });
      }
      return mod;
    },
  ]);
