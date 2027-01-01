/** Generate and verify static zstd --patch-from deltas for Linux AppImage updates. */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

export const APPIMAGE_DELTA_FORMAT = "zstd-patch";
export const DEFAULT_APPIMAGE_DELTA_ZSTD_LEVEL = 3;
export const DEFAULT_APPIMAGE_DELTA_MEMORY_MB = 1024;

export async function sha256File(filePath) {
  const hash = NodeCrypto.createHash("sha256");
  for await (const chunk of NodeFS.createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

export function appImageDeltaFilename(targetFilename, fromSha256) {
  if (!/^[0-9a-f]{64}$/u.test(fromSha256)) {
    throw new Error(`Invalid baseline SHA-256: ${fromSha256}`);
  }
  return `${targetFilename}.from-${fromSha256.slice(0, 12)}.zst`;
}

function runZstd(zstdBin, args) {
  const result = NodeChildProcess.spawnSync(zstdBin, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "").trim();
    throw new Error(`${zstdBin} exited with code ${result.status}: ${detail}`);
  }
}

export async function generateAppImageDelta({
  targetPath,
  baselinePath,
  outputDir,
  fromVersion = null,
  fromBuildId = null,
  versionKeyPrefix = null,
  zstdBin = "zstd",
  level = DEFAULT_APPIMAGE_DELTA_ZSTD_LEVEL,
  memoryMb = DEFAULT_APPIMAGE_DELTA_MEMORY_MB,
  verify = true,
}) {
  const targetStat = await NodeFSP.stat(targetPath);
  if (!targetStat.isFile() || targetStat.size === 0) {
    throw new Error(`Target AppImage is missing or empty: ${targetPath}`);
  }
  const baselineStat = await NodeFSP.stat(baselinePath);
  if (!baselineStat.isFile() || baselineStat.size === 0) {
    throw new Error(`Baseline AppImage is missing or empty: ${baselinePath}`);
  }
  const [targetSha256, fromSha256] = await Promise.all([
    sha256File(targetPath),
    sha256File(baselinePath),
  ]);
  if (fromSha256 === targetSha256) {
    return null;
  }

  await NodeFSP.mkdir(outputDir, { recursive: true });
  const targetFilename = NodePath.basename(targetPath);
  const name = appImageDeltaFilename(targetFilename, fromSha256);
  const patchPath = NodePath.join(outputDir, name);
  const tempPatchPath = `${patchPath}.tmp`;

  try {
    await NodeFSP.rm(tempPatchPath, { force: true });
    runZstd(zstdBin, [
      "-q",
      `-${level}`,
      "-T1",
      `--patch-from=${baselinePath}`,
      targetPath,
      "-o",
      tempPatchPath,
    ]);
    const patchStat = await NodeFSP.stat(tempPatchPath);
    if (patchStat.size === 0 || patchStat.size >= targetStat.size) {
      await NodeFSP.rm(tempPatchPath, { force: true });
      return null;
    }

    if (verify) {
      const verifyDir = await NodeFSP.mkdtemp(
        NodePath.join(NodeOS.tmpdir(), "c3-appimage-verify-"),
      );
      try {
        const reconstructed = NodePath.join(verifyDir, "reconstructed.AppImage");
        runZstd(zstdBin, [
          "-q",
          "-d",
          `--memory=${memoryMb}MB`,
          `--patch-from=${baselinePath}`,
          tempPatchPath,
          "-o",
          reconstructed,
        ]);
        const rebuiltStat = await NodeFSP.stat(reconstructed);
        const rebuiltSha256 = await sha256File(reconstructed);
        if (rebuiltStat.size !== targetStat.size || rebuiltSha256 !== targetSha256) {
          throw new Error("AppImage static delta verification failed: reconstructed bytes differ");
        }
      } finally {
        await NodeFSP.rm(verifyDir, { recursive: true, force: true });
      }
    }

    await NodeFSP.rename(tempPatchPath, patchPath);
    const patchSha256 = await sha256File(patchPath);
    const normalizedPrefix = versionKeyPrefix?.replace(/\/+$/u, "");
    return {
      format: APPIMAGE_DELTA_FORMAT,
      name,
      path: patchPath,
      ...(normalizedPrefix ? { version_key: `${normalizedPrefix}/${name}` } : {}),
      size: patchStat.size,
      sha256: patchSha256,
      from_sha256: fromSha256,
      ...(fromVersion ? { from_version: fromVersion } : {}),
      ...(fromBuildId ? { from_build_id: fromBuildId } : {}),
      target_size: targetStat.size,
      target_sha256: targetSha256,
    };
  } catch (error) {
    await NodeFSP.rm(tempPatchPath, { force: true });
    throw error;
  }
}

export async function generateAppImageDeltas({
  targetPath,
  baselines,
  outputDir,
  versionKeyPrefix = null,
  zstdBin = "zstd",
  level = DEFAULT_APPIMAGE_DELTA_ZSTD_LEVEL,
  memoryMb = DEFAULT_APPIMAGE_DELTA_MEMORY_MB,
  verify = true,
}) {
  const seen = new Set();
  const deltas = [];
  for (const entry of baselines) {
    const item = typeof entry === "string" ? { path: entry } : entry;
    const fromSha256 = await sha256File(item.path);
    if (seen.has(fromSha256)) continue;
    seen.add(fromSha256);
    const delta = await generateAppImageDelta({
      targetPath,
      baselinePath: item.path,
      outputDir,
      fromVersion: item.fromVersion ?? null,
      fromBuildId: item.fromBuildId ?? null,
      versionKeyPrefix,
      zstdBin,
      level,
      memoryMb,
      verify,
    });
    if (delta) deltas.push(delta);
  }
  return deltas;
}

if (
  process.argv[1] &&
  import.meta.url === NodeURL.pathToFileURL(NodePath.resolve(process.argv[1])).href
) {
  const { values } = NodeUtil.parseArgs({
    options: {
      target: { type: "string" },
      baseline: { type: "string", multiple: true },
      "output-dir": { type: "string" },
      "version-prefix": { type: "string" },
      "from-version": { type: "string" },
      "from-build-id": { type: "string" },
      level: { type: "string", default: String(DEFAULT_APPIMAGE_DELTA_ZSTD_LEVEL) },
      "memory-mb": { type: "string", default: String(DEFAULT_APPIMAGE_DELTA_MEMORY_MB) },
      "no-verify": { type: "boolean", default: false },
    },
  });
  if (!values.target || !values["output-dir"] || !values.baseline?.length) {
    throw new Error(
      "Required: --target <new.AppImage> --baseline <old.AppImage> --output-dir <dir>",
    );
  }
  const baselines = values.baseline.map((path, index) => ({
    path,
    fromVersion: index === 0 ? (values["from-version"] ?? null) : null,
    fromBuildId: index === 0 ? (values["from-build-id"] ?? null) : null,
  }));
  const deltas = await generateAppImageDeltas({
    targetPath: values.target,
    baselines,
    outputDir: values["output-dir"],
    versionKeyPrefix: values["version-prefix"] ?? null,
    level: Number(values.level),
    memoryMb: Number(values["memory-mb"]),
    verify: !values["no-verify"],
  });
  console.log(JSON.stringify(deltas, null, 2));
}
