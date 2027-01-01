const { withAppBuildGradle, withGradleProperties } = require("expo/config-plugins");

const CONVENE_ANDROID_RELEASE_ABI = "arm64-v8a";

// Filter packaged JNI libraries (including prebuilt third-party AARs) to match
// -PreactNativeArchitectures so single-ABI builds omit unused ABIs. For Convene
// builds, default gradle.properties to arm64-v8a only; debug/emulator callers can
// still override with -PreactNativeArchitectures=<abi>.
const ABI_FILTERS_SNIPPET = [
  "        def requestedArchitectures = project.findProperty('reactNativeArchitectures')",
  "        if (requestedArchitectures) {",
  "            ndk {",
  "                abiFilters(*requestedArchitectures.toString().split(',').collect { it.trim() }.findAll { it })",
  "            }",
  "        }",
].join("\n");

module.exports = function withAndroidAbiFilters(config) {
  config = withAppBuildGradle(config, (mod) => {
    const contents = mod.modResults.contents;
    if (
      contents.includes(
        "def requestedArchitectures = project.findProperty('reactNativeArchitectures')",
      )
    ) {
      return mod;
    }
    const anchor = "    defaultConfig {";
    if (!contents.includes(anchor)) {
      throw new Error(
        "withAndroidAbiFilters: could not find defaultConfig in android/app/build.gradle.",
      );
    }
    mod.modResults.contents = contents.replace(anchor, () => `${anchor}\n${ABI_FILTERS_SNIPPET}`);
    return mod;
  });

  if (config.extra?.appVariant === "convene") {
    config = withGradleProperties(config, (mod) => {
      const properties = mod.modResults.filter(
        (item) => !(item.type === "property" && item.key === "reactNativeArchitectures"),
      );
      properties.push({
        type: "property",
        key: "reactNativeArchitectures",
        value: CONVENE_ANDROID_RELEASE_ABI,
      });
      mod.modResults = properties;
      return mod;
    });
  }

  return config;
};
