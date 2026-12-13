import * as NodeFS from "node:fs";

const path = new URL("../convene-version.json", import.meta.url);
const release = JSON.parse(NodeFS.readFileSync(path, "utf8"));
if (
  !/^\d+\.\d+\.\d+$/.test(release.version) ||
  !Number.isSafeInteger(release.build) ||
  release.build < 1
) {
  throw new Error("Invalid C3 mobile version or build number");
}
release.build += 1;
NodeFS.writeFileSync(path, JSON.stringify(release, null, 2) + "\n");
console.log(`C3-Code-Android-${release.version}-${release.build}.apk`);
