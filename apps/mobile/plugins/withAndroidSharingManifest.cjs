const { isDeepStrictEqual } = require("node:util");
const { AndroidConfig, withAndroidManifest, withPlugins } = require("expo/config-plugins");

const marker = "expo-sharing-intent-filters";

module.exports = (config, options) => {
  // Manifest mods run last registered first. Deduplicate the filters emitted by Expo
  // after removing its marker, which is not an Android manifest attribute.
  const withoutSharingMarker = withAndroidManifest(config, (mod) => {
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(mod.modResults);
    const generated = [];
    const existing = [];
    for (const filter of activity["intent-filter"] ?? []) {
      if (filter.$?.[marker] === "true") {
        delete filter.$[marker];
        generated.push(filter);
      } else {
        existing.push(filter);
      }
    }
    activity["intent-filter"] = [
      ...existing.filter((filter) => !generated.some((share) => isDeepStrictEqual(share, filter))),
      ...generated,
    ];
    return mod;
  });
  return withPlugins(withoutSharingMarker, [["expo-sharing", options]]);
};
