const { withAppBuildGradle } = require("expo/config-plugins");

// Filter packaged JNI libraries (including prebuilt third-party AARs) to match
// -PreactNativeArchitectures so single-ABI release builds omit unused ABIs while
// default builds still produce the universal APK.
const ABI_FILTERS_SNIPPET = [
  "        def requestedArchitectures = project.findProperty('reactNativeArchitectures')",
  "        if (requestedArchitectures) {",
  "            ndk {",
  "                abiFilters(*requestedArchitectures.toString().split(',').collect { it.trim() }.findAll { it })",
  "            }",
  "        }",
].join("\n");

module.exports = function withAndroidAbiFilters(config) {
  return withAppBuildGradle(config, (mod) => {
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
};
