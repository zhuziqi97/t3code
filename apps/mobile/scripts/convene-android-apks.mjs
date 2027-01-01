/** Build and verify Convene Android universal + ABI-split release APKs. */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

export const CONVENE_ANDROID_APPLICATION_ID = "tech.ziqi.c3code.mobile";
export const CONVENE_ANDROID_OFFICIAL_DIR = "android/official";
export const CONVENE_ANDROID_DEFAULT_SPLIT_ABIS = ["arm64-v8a"];

const EOCD_SIGNATURE = 0x06054b50;
const CEN_SIGNATURE = 0x02014b50;
const ABI_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]*$/u;

export function conveneAndroidApkFilename(version, build, abi = null) {
  if (!abi || abi === "universal") {
    return `C3-Code-Android-${version}-${build}.apk`;
  }
  if (!ABI_NAME_PATTERN.test(abi)) {
    throw new Error(`Invalid Android ABI: ${abi}`);
  }
  return `C3-Code-Android-${version}-${build}-${abi}.apk`;
}

export function conveneAndroidVersionKey(version, build, abi = null) {
  return `${CONVENE_ANDROID_OFFICIAL_DIR}/versions/${version}/${build}/${conveneAndroidApkFilename(version, build, abi)}`;
}

export async function sha256File(filePath) {
  const hash = NodeCrypto.createHash("sha256");
  for await (const chunk of NodeFS.createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

/**
 * Inspect ZIP central directory entries in pure Node to extract all native ABI
 * folders (`lib/<abi>/<file>`) packaged inside an APK.
 */
export async function inspectApkAbis(apkPath) {
  const handle = await NodeFSP.open(apkPath, "r");
  try {
    const { size } = await handle.stat();
    if (size < 22) throw new Error(`Not a valid APK/ZIP archive: ${apkPath}`);
    const tailLength = Math.min(size, 65557);
    const tail = Buffer.alloc(tailLength);
    await handle.read(tail, 0, tailLength, size - tailLength);
    let eocdOffset = -1;
    for (let index = tailLength - 22; index >= 0; index -= 1) {
      if (tail.readUInt32LE(index) === EOCD_SIGNATURE) {
        const commentLength = tail.readUInt16LE(index + 20);
        if (index + 22 + commentLength === tailLength) {
          eocdOffset = index;
          break;
        }
      }
    }
    if (eocdOffset === -1) throw new Error(`ZIP end-of-central-directory not found: ${apkPath}`);
    const cdSize = tail.readUInt32LE(eocdOffset + 12);
    const cdOffset = tail.readUInt32LE(eocdOffset + 16);
    if (cdOffset + cdSize > size) {
      throw new Error(`Corrupt ZIP central directory bounds: ${apkPath}`);
    }
    const cd = Buffer.alloc(cdSize);
    await handle.read(cd, 0, cdSize, cdOffset);
    const abis = new Set();
    let cursor = 0;
    while (cursor + 46 <= cd.length) {
      if (cd.readUInt32LE(cursor) !== CEN_SIGNATURE) {
        throw new Error(`Invalid ZIP central directory entry in ${apkPath}`);
      }
      const nameLength = cd.readUInt16LE(cursor + 28);
      const extraLength = cd.readUInt16LE(cursor + 30);
      const commentLength = cd.readUInt16LE(cursor + 32);
      const nameStart = cursor + 46;
      const name = cd.subarray(nameStart, nameStart + nameLength).toString("utf8");
      if (name.startsWith("lib/")) {
        const parts = name.split("/");
        if (parts.length >= 3 && parts[1] && parts[2]) {
          abis.add(parts[1]);
        }
      }
      cursor = nameStart + nameLength + extraLength + commentLength;
    }
    return [...abis].sort();
  } finally {
    await handle.close();
  }
}

function runSync(command, args, options = {}) {
  const result = NodeChildProcess.spawnSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "").trim();
    throw new Error(`${command} ${args.join(" ")} failed (${result.status}): ${detail}`);
  }
  return result.stdout;
}

export function readApkSignerDigests(apkPath, apksignerPath = "apksigner") {
  const output = runSync(apksignerPath, ["verify", "--print-certs", apkPath]);
  const digests = [...output.matchAll(/certificate SHA-256 digest:\s*([0-9a-f]{64})/giu)].map((m) =>
    m[1].toLowerCase(),
  );
  if (digests.length === 0) {
    throw new Error(`apksigner reported no signer certificates for ${apkPath}`);
  }
  return [...new Set(digests)].sort();
}

export function readApkBadging(apkPath, aapt2Path = "aapt2") {
  const output = runSync(aapt2Path, ["dump", "badging", apkPath]);
  const match = output.match(
    /package:\s+name='([^']+)'\s+versionCode='(\d+)'\s+versionName='([^']+)'/u,
  );
  if (!match) {
    throw new Error(`Could not parse package identity from aapt2 output for ${apkPath}`);
  }
  return {
    applicationId: match[1],
    buildNumber: Number(match[2]),
    versionName: match[3],
  };
}

export async function verifyAndroidApkPair({
  universalApk,
  splitApks,
  version,
  build,
  applicationId = CONVENE_ANDROID_APPLICATION_ID,
  apksignerPath = null,
  aapt2Path = null,
}) {
  if (!Number.isSafeInteger(build) || build < 1) {
    throw new Error(`Invalid Android build number: ${build}`);
  }
  const universalStat = await NodeFSP.stat(universalApk);
  if (universalStat.size === 0) throw new Error(`Empty universal APK: ${universalApk}`);
  const universalAbis = await inspectApkAbis(universalApk);
  if (universalAbis.length < 2) {
    throw new Error(
      `Universal APK must package multiple ABIs for fallback coverage; found: ${universalAbis.join(", ") || "none"}`,
    );
  }
  const universalSigners = apksignerPath ? readApkSignerDigests(universalApk, apksignerPath) : null;
  if (aapt2Path) {
    const id = readApkBadging(universalApk, aapt2Path);
    if (
      id.applicationId !== applicationId ||
      id.versionName !== version ||
      id.buildNumber !== build
    ) {
      throw new Error(
        `Universal APK identity mismatch: expected ${applicationId} ${version} (${build}), got ${id.applicationId} ${id.versionName} (${id.buildNumber})`,
      );
    }
  }

  const abis = {};
  for (const [abi, apkPath] of Object.entries(splitApks)) {
    if (!ABI_NAME_PATTERN.test(abi) || abi === "universal") {
      throw new Error(`Invalid split ABI name: ${abi}`);
    }
    if (!universalAbis.includes(abi)) {
      throw new Error(`Universal APK is missing split ABI ${abi}`);
    }
    const splitStat = await NodeFSP.stat(apkPath);
    if (splitStat.size === 0) throw new Error(`Empty ${abi} APK: ${apkPath}`);
    if (splitStat.size >= universalStat.size) {
      throw new Error(
        `${abi} APK (${splitStat.size} B) is not smaller than universal APK (${universalStat.size} B)`,
      );
    }
    const packagedAbis = await inspectApkAbis(apkPath);
    if (packagedAbis.length !== 1 || packagedAbis[0] !== abi) {
      throw new Error(
        `${abi} APK must package only ${abi} native libraries; found: ${packagedAbis.join(", ") || "none"}`,
      );
    }
    if (apksignerPath) {
      const splitSigners = readApkSignerDigests(apkPath, apksignerPath);
      if (JSON.stringify(splitSigners) !== JSON.stringify(universalSigners)) {
        throw new Error(
          `${abi} APK signing certificate does not match universal APK; in-place upgrade would fail`,
        );
      }
    }
    if (aapt2Path) {
      const id = readApkBadging(apkPath, aapt2Path);
      if (
        id.applicationId !== applicationId ||
        id.versionName !== version ||
        id.buildNumber !== build
      ) {
        throw new Error(
          `${abi} APK identity mismatch: expected ${applicationId} ${version} (${build}), got ${id.applicationId} ${id.versionName} (${id.buildNumber})`,
        );
      }
    }
    abis[abi] = {
      size: splitStat.size,
      sha256: await sha256File(apkPath),
      version_key: conveneAndroidVersionKey(version, build, abi),
    };
  }

  return {
    application_id: applicationId,
    channel: "official",
    version_name: version,
    build_number: build,
    size: universalStat.size,
    sha256: await sha256File(universalApk),
    version_key: conveneAndroidVersionKey(version, build),
    ...(Object.keys(abis).length > 0 ? { abis } : {}),
  };
}

export async function buildConveneAndroidApks({
  androidDir,
  outputDir,
  version,
  build,
  splitAbis = CONVENE_ANDROID_DEFAULT_SPLIT_ABIS,
  gradleArgs = [],
  apksignerPath = null,
  aapt2Path = null,
}) {
  const gradlew = NodePath.join(androidDir, NodePath.sep === "\\" ? "gradlew.bat" : "gradlew");
  const builtApk = NodePath.join(androidDir, "app/build/outputs/apk/release/app-release.apk");
  await NodeFSP.mkdir(outputDir, { recursive: true });

  // Build universal APK first (all configured architectures from gradle.properties).
  runSync(gradlew, [":app:assembleRelease", "--no-daemon", ...gradleArgs], {
    cwd: androidDir,
    stdio: "inherit",
  });
  const universalApk = NodePath.join(outputDir, conveneAndroidApkFilename(version, build));
  await NodeFSP.copyFile(builtApk, universalApk);

  // Build each single-ABI split APK with identical versionCode, versionName, and signing config.
  const splitApks = {};
  for (const abi of splitAbis) {
    runSync(
      gradlew,
      [":app:assembleRelease", "--no-daemon", `-PreactNativeArchitectures=${abi}`, ...gradleArgs],
      { cwd: androidDir, stdio: "inherit" },
    );
    const target = NodePath.join(outputDir, conveneAndroidApkFilename(version, build, abi));
    await NodeFSP.copyFile(builtApk, target);
    splitApks[abi] = target;
  }

  const manifest = await verifyAndroidApkPair({
    universalApk,
    splitApks,
    version,
    build,
    apksignerPath,
    aapt2Path,
  });
  const manifestPath = NodePath.join(outputDir, "android-release-candidate.json");
  await NodeFSP.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  return { universalApk, splitApks, manifest, manifestPath };
}

function parseSplitEntries(values) {
  const result = {};
  for (const raw of values ?? []) {
    const separator = raw.indexOf("=");
    if (separator <= 0 || separator === raw.length - 1) {
      throw new Error(`Expected --split <abi>=<path>, got: ${raw}`);
    }
    result[raw.slice(0, separator)] = raw.slice(separator + 1);
  }
  return result;
}

if (
  process.argv[1] &&
  import.meta.url === NodeURL.pathToFileURL(NodePath.resolve(process.argv[1])).href
) {
  const [command, ...rest] = process.argv.slice(2);
  const versionFile = new URL("../convene-version.json", import.meta.url);
  const defaults = JSON.parse(NodeFS.readFileSync(versionFile, "utf8"));

  if (command === "verify") {
    const { values } = NodeUtil.parseArgs({
      args: rest,
      options: {
        universal: { type: "string" },
        split: { type: "string", multiple: true },
        version: { type: "string", default: defaults.version },
        build: { type: "string", default: String(defaults.build) },
        apksigner: { type: "string" },
        aapt2: { type: "string" },
      },
    });
    if (!values.universal) {
      throw new Error("Required: verify --universal <apk> [--split arm64-v8a=<apk>]");
    }
    const manifest = await verifyAndroidApkPair({
      universalApk: values.universal,
      splitApks: parseSplitEntries(values.split),
      version: values.version,
      build: Number(values.build),
      apksignerPath: values.apksigner ?? null,
      aapt2Path: values.aapt2 ?? null,
    });
    console.log(JSON.stringify(manifest, null, 2));
  } else if (command === "build") {
    const { values } = NodeUtil.parseArgs({
      args: rest,
      options: {
        "android-dir": {
          type: "string",
          default: NodePath.resolve(
            NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
            "../android",
          ),
        },
        "output-dir": { type: "string" },
        abi: { type: "string", multiple: true },
        version: { type: "string", default: defaults.version },
        build: { type: "string", default: String(defaults.build) },
        apksigner: { type: "string" },
        aapt2: { type: "string" },
      },
    });
    if (!values["output-dir"]) {
      throw new Error("Required: build --output-dir <dir>");
    }
    const { manifestPath } = await buildConveneAndroidApks({
      androidDir: values["android-dir"],
      outputDir: values["output-dir"],
      version: values.version,
      build: Number(values.build),
      splitAbis: values.abi?.length ? values.abi : CONVENE_ANDROID_DEFAULT_SPLIT_ABIS,
      apksignerPath: values.apksigner ?? null,
      aapt2Path: values.aapt2 ?? null,
    });
    console.log(manifestPath);
  } else {
    throw new Error("Usage: convene-android-apks.mjs <build|verify> [options]");
  }
}
