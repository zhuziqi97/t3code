import { conveneDownloadsPage } from "@t3tools/shared/cliRelease";
import type { ConveneDesktopUpdate, DesktopRuntimeInfo } from "@t3tools/contracts/ipc";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";
import * as Schema from "effect/Schema";
import type { AppImageUpdateTarget } from "./appImageStaticDelta.ts";

const Sha256Hex = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));

export const ConveneAppImageDelta = Schema.Struct({
  format: Schema.Literal("zstd-patch"),
  from_sha256: Sha256Hex,
  version_key: Schema.NonEmptyString,
  size: Schema.Int.check(Schema.isGreaterThan(0)),
  sha256: Sha256Hex,
  from_version: Schema.optionalKey(Schema.NonEmptyString),
  from_build_id: Schema.optionalKey(Schema.NonEmptyString),
});

export const ConveneRelease = Schema.Struct({
  version: Schema.NonEmptyString,
  build_id: Schema.NonEmptyString,
  release_notes: Schema.optionalKey(Schema.Unknown),
  packages: Schema.Array(
    Schema.Struct({
      platform: Schema.String,
      version_key: Schema.NonEmptyString,
      size: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
      sha256: Schema.optionalKey(Sha256Hex),
      deltas: Schema.optionalKey(Schema.Array(ConveneAppImageDelta)),
    }),
  ),
});

/** Use the same prefix-preserving rule as Convene's API connection. */
export const conveneUrl = (baseUrl: string, path: string) =>
  `${baseUrl.replace(/\/$/, "")}/${path}`;

function findMatchingPackage(
  release: typeof ConveneRelease.Type,
  current: {
    readonly platform: NodeJS.Platform;
    readonly runtimeInfo: DesktopRuntimeInfo;
    readonly packageType: string | null;
    readonly appImage: boolean;
  },
) {
  const arch =
    current.platform === "darwin" && current.runtimeInfo.hostArch === "arm64"
      ? "arm64"
      : current.runtimeInfo.appArch;
  const platform =
    current.platform === "darwin"
      ? `macos-${arch}`
      : current.platform === "win32"
        ? `windows-${arch}`
        : `${current.platform}-${arch}`;
  const extension =
    current.platform === "linux"
      ? current.appImage
        ? ".AppImage"
        : current.packageType === "deb"
          ? ".deb"
          : null
      : current.platform === "win32"
        ? ".exe"
        : current.platform === "darwin"
          ? ".dmg"
          : null;
  return extension === null
    ? undefined
    : release.packages.find(
        (item) => item.platform === platform && item.version_key.endsWith(extension),
      );
}

export function resolveConveneAppImageUpdateTarget(
  release: typeof ConveneRelease.Type,
  current: {
    readonly baseUrl: string;
    readonly platform: NodeJS.Platform;
    readonly runtimeInfo: DesktopRuntimeInfo;
    readonly packageType: string | null;
    readonly appImage: boolean;
  },
): AppImageUpdateTarget | null {
  if (current.platform !== "linux" || !current.appImage) return null;
  const item = findMatchingPackage(release, current);
  if (
    !item ||
    item.size === undefined ||
    item.sha256 === undefined ||
    !item.deltas ||
    item.deltas.length === 0
  ) {
    return null;
  }
  return {
    downloadUrl: conveneUrl(current.baseUrl, `downloads/file/${item.version_key}`),
    size: item.size,
    sha256: item.sha256,
    deltas: item.deltas.map((delta) => ({
      format: delta.format,
      fromSha256: delta.from_sha256,
      downloadUrl: conveneUrl(current.baseUrl, `downloads/file/${delta.version_key}`),
      size: delta.size,
      sha256: delta.sha256,
    })),
  };
}

export function resolveConveneRelease(
  release: typeof ConveneRelease.Type,
  current: {
    readonly version: string;
    readonly buildId: string | null;
    readonly baseUrl: string;
    readonly platform: NodeJS.Platform;
    readonly runtimeInfo: DesktopRuntimeInfo;
    readonly packageType: string | null;
    readonly appImage: boolean;
  },
): ConveneDesktopUpdate {
  const releaseVersion = release.version.split("+", 1)[0] ?? release.version;
  const currentVersion = current.version.split("+", 1)[0] ?? current.version;
  if (!parseSemver(releaseVersion) || !parseSemver(currentVersion)) {
    throw new Error("The release version is not a semantic version.");
  }
  const comparison = compareSemverVersions(releaseVersion, currentVersion);
  const relation =
    comparison > 0
      ? "newer"
      : comparison < 0
        ? "older"
        : current.buildId === null
          ? "unknown-build"
          : release.build_id !== current.buildId
            ? "different-build"
            : "same";
  const item = findMatchingPackage(release, current);
  const helpUrl = conveneDownloadsPage(current.baseUrl);
  return {
    baseUrl: current.baseUrl,
    currentBuildId: current.buildId,
    releaseVersion: release.version,
    releaseBuildId: release.build_id,
    relation,
    // Pin the result to this release, rather than a mutable latest object.
    downloadUrl: item ? conveneUrl(current.baseUrl, `downloads/file/${item.version_key}`) : null,
    downloadsUrl: helpUrl,
    helpUrl,
  };
}
