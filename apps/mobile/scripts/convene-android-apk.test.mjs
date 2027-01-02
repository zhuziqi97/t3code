import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Vitest from "vite-plus/test";

import {
  conveneAndroidApkFilename,
  conveneAndroidVersionKey,
  inspectApkAbis,
  verifyConveneAndroidApk,
} from "./convene-android-apk.mjs";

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

Vitest.test("derives the single standard APK filename and top-level version key", () => {
  NodeAssert.equal(conveneAndroidApkFilename("1.0.4", 21), "C3-Code-Android-1.0.4-21.apk");
  NodeAssert.equal(
    conveneAndroidVersionKey("1.0.4", 21),
    "android/official/versions/1.0.4/21/C3-Code-Android-1.0.4-21.apk",
  );
});

Vitest.test(
  "accepts an arm64-v8a-only APK and rejects universal, non-arm64, or mismatched-signer APKs",
  async (t) => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "c3-android-arm64-"));
    t.onTestFinished(() => NodeFSP.rm(dir, { recursive: true, force: true }));

    const arm64Apk = NodePath.join(dir, "C3-Code-Android-1.0.4-21.apk");
    const previousUniversalApk = NodePath.join(dir, "C3-Code-Android-1.0.3-20.apk");
    const x86Apk = NodePath.join(dir, "x86-only.apk");

    await NodeFSP.writeFile(
      arm64Apk,
      makeStoredZip([
        ["AndroidManifest.xml", "manifest"],
        ["lib/arm64-v8a/libapp.so", "a".repeat(256)],
      ]),
    );
    await NodeFSP.writeFile(
      previousUniversalApk,
      makeStoredZip([
        ["AndroidManifest.xml", "manifest"],
        ["lib/arm64-v8a/libapp.so", "a".repeat(256)],
        ["lib/armeabi-v7a/libapp.so", "b".repeat(256)],
        ["lib/x86_64/libapp.so", "c".repeat(256)],
      ]),
    );
    await NodeFSP.writeFile(
      x86Apk,
      makeStoredZip([
        ["AndroidManifest.xml", "manifest"],
        ["lib/x86_64/libapp.so", "c".repeat(256)],
      ]),
    );

    NodeAssert.deepEqual(await inspectApkAbis(arm64Apk), ["arm64-v8a"]);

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

    // Accepts arm64-v8a-only release APK and verifies same signing key against previous universal release.
    const manifest = await verifyConveneAndroidApk({
      apkPath: arm64Apk,
      previousApk: previousUniversalApk,
      version: "1.0.4",
      build: 21,
      apksignerPath: fakeSigner,
    });
    NodeAssert.deepEqual(Object.keys(manifest).sort(), [
      "application_id",
      "build_number",
      "channel",
      "sha256",
      "size",
      "version_key",
      "version_name",
    ]);
    NodeAssert.equal(
      manifest.version_key,
      "android/official/versions/1.0.4/21/C3-Code-Android-1.0.4-21.apk",
    );

    // Rejects accidental universal APK so it can never be published by mistake.
    await NodeAssert.rejects(
      verifyConveneAndroidApk({
        apkPath: previousUniversalApk,
        version: "1.0.4",
        build: 21,
      }),
      /must package only arm64-v8a/,
    );

    // Rejects non-arm64 APK.
    await NodeAssert.rejects(
      verifyConveneAndroidApk({
        apkPath: x86Apk,
        version: "1.0.4",
        build: 21,
      }),
      /must package only arm64-v8a/,
    );

    // Rejects arm64-v8a APK signed with a different certificate.
    const mismatchedSignerApk = NodePath.join(dir, "mismatch-arm64.apk");
    await NodeFSP.copyFile(arm64Apk, mismatchedSignerApk);
    await NodeAssert.rejects(
      verifyConveneAndroidApk({
        apkPath: mismatchedSignerApk,
        previousApk: previousUniversalApk,
        version: "1.0.4",
        build: 21,
        apksignerPath: fakeSigner,
      }),
      /signing certificate does not match/,
    );

    // Smoke-check CLI verify mode.
    const out = NodeChildProcess.execFileSync(
      process.execPath,
      [
        NodePath.resolve(
          NodePath.dirname(new URL(import.meta.url).pathname),
          "convene-android-apk.mjs",
        ),
        "verify",
        "--apk",
        arm64Apk,
        "--previous-apk",
        previousUniversalApk,
        "--version",
        "1.0.4",
        "--build",
        "21",
        "--apksigner",
        fakeSigner,
      ],
      { encoding: "utf8" },
    );
    NodeAssert.equal(JSON.parse(out).version_key, manifest.version_key);
  },
);
