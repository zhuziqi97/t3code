import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  conveneAndroidApkFilename,
  conveneAndroidVersionKey,
  inspectApkAbis,
  verifyAndroidApkPair,
} from "./convene-android-apks.mjs";

/** Create a minimal valid ZIP archive with stored entries in pure Node. */
function makeStoredZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const dataBuf = Buffer.from(content);
    const local = Buffer.alloc(30 + nameBuf.length + dataBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    dataBuf.copy(local, 30 + nameBuf.length);
    locals.push(local);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centrals.push(central);

    offset += local.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

NodeTest.test("derives canonical universal and split APK names and version keys", () => {
  NodeAssert.equal(conveneAndroidApkFilename("1.0.3", 20), "C3-Code-Android-1.0.3-20.apk");
  NodeAssert.equal(
    conveneAndroidApkFilename("1.0.3", 20, "arm64-v8a"),
    "C3-Code-Android-1.0.3-20-arm64-v8a.apk",
  );
  NodeAssert.equal(
    conveneAndroidVersionKey("1.0.3", 20, "arm64-v8a"),
    "android/official/versions/1.0.3/20/C3-Code-Android-1.0.3-20-arm64-v8a.apk",
  );
});

NodeTest.test(
  "verifies universal + arm64-v8a APK pair, ABIs, and matching signer/identity",
  async (t) => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "c3-android-apks-"));
    t.after(() => NodeFSP.rm(dir, { recursive: true, force: true }));

    const universal = NodePath.join(dir, "C3-Code-Android-1.0.3-20.apk");
    const arm64 = NodePath.join(dir, "C3-Code-Android-1.0.3-20-arm64-v8a.apk");
    await NodeFSP.writeFile(
      universal,
      makeStoredZip([
        ["AndroidManifest.xml", "manifest"],
        ["lib/arm64-v8a/libapp.so", "a".repeat(256)],
        ["lib/armeabi-v7a/libapp.so", "b".repeat(256)],
        ["lib/x86_64/libapp.so", "c".repeat(256)],
      ]),
    );
    await NodeFSP.writeFile(
      arm64,
      makeStoredZip([
        ["AndroidManifest.xml", "manifest"],
        ["lib/arm64-v8a/libapp.so", "a".repeat(256)],
      ]),
    );

    NodeAssert.deepEqual(await inspectApkAbis(universal), ["arm64-v8a", "armeabi-v7a", "x86_64"]);
    NodeAssert.deepEqual(await inspectApkAbis(arm64), ["arm64-v8a"]);

    const fakeSigner = NodePath.join(dir, "apksigner");
    await NodeFSP.writeFile(
      fakeSigner,
      `#!/usr/bin/env bash
if [[ "$3" == *mismatch* ]]; then
  echo "Signer #1 certificate SHA-256 digest: ${"f".repeat(64)}"
else
  echo "Signer #1 certificate SHA-256 digest: ${"1".repeat(64)}"
fi
`,
    );
    await NodeFSP.chmod(fakeSigner, 0o755);

    const manifest = await verifyAndroidApkPair({
      universalApk: universal,
      splitApks: { "arm64-v8a": arm64 },
      version: "1.0.3",
      build: 20,
      apksignerPath: fakeSigner,
    });
    NodeAssert.equal(
      manifest.version_key,
      "android/official/versions/1.0.3/20/C3-Code-Android-1.0.3-20.apk",
    );
    NodeAssert.equal(
      manifest.abis["arm64-v8a"].version_key,
      "android/official/versions/1.0.3/20/C3-Code-Android-1.0.3-20-arm64-v8a.apk",
    );
    NodeAssert.ok(manifest.abis["arm64-v8a"].size < manifest.size);

    // Rejects a split APK signed with a different key.
    const mismatchedSignerApk = NodePath.join(dir, "mismatch-arm64.apk");
    await NodeFSP.copyFile(arm64, mismatchedSignerApk);
    await NodeAssert.rejects(
      verifyAndroidApkPair({
        universalApk: universal,
        splitApks: { "arm64-v8a": mismatchedSignerApk },
        version: "1.0.3",
        build: 20,
        apksignerPath: fakeSigner,
      }),
      /signing certificate does not match/,
    );

    // Rejects a split APK that accidentally leaked another ABI.
    const leakySplit = NodePath.join(dir, "leaky-arm64.apk");
    await NodeFSP.writeFile(
      leakySplit,
      makeStoredZip([
        ["lib/arm64-v8a/libapp.so", "a".repeat(64)],
        ["lib/armeabi-v7a/libapp.so", "b".repeat(64)],
      ]),
    );
    await NodeAssert.rejects(
      verifyAndroidApkPair({
        universalApk: universal,
        splitApks: { "arm64-v8a": leakySplit },
        version: "1.0.3",
        build: 20,
      }),
      /must package only arm64-v8a/,
    );

    // Smoke-check CLI verify mode.
    const out = NodeChildProcess.execFileSync(
      process.execPath,
      [
        NodePath.resolve(
          NodePath.dirname(new URL(import.meta.url).pathname),
          "convene-android-apks.mjs",
        ),
        "verify",
        "--universal",
        universal,
        "--split",
        `arm64-v8a=${arm64}`,
        "--version",
        "1.0.3",
        "--build",
        "20",
        "--apksigner",
        fakeSigner,
      ],
      { encoding: "utf8" },
    );
    NodeAssert.equal(JSON.parse(out).abis["arm64-v8a"].size, manifest.abis["arm64-v8a"].size);
  },
);
