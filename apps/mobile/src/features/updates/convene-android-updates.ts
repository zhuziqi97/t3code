import * as Schema from "effect/Schema";

export const CONVENE_ANDROID_APPLICATION_ID = "tech.ziqi.c3code.mobile";
const officialDirectory = "android/official";
const abiNamePattern = /^[a-z0-9][a-z0-9_-]*$/u;

type ReleaseFetch = (
  url: string,
  init: RequestInit,
) => Promise<Pick<Response, "status" | "url" | "redirected" | "json">>;

const AbiArtifactSchema = Schema.Struct({
  size: Schema.Int.check(Schema.isGreaterThan(0)),
  sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)),
  version_key: Schema.String,
});

const ReleaseSchema = Schema.Struct({
  application_id: Schema.Literal(CONVENE_ANDROID_APPLICATION_ID),
  channel: Schema.Literal("official"),
  version_name: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._+-]*$/u)),
  build_number: Schema.Int.check(Schema.isGreaterThan(0)),
  release_notes: Schema.String,
  size: Schema.Int.check(Schema.isGreaterThan(0)),
  sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)),
  version_key: Schema.String,
  abis: Schema.optionalKey(Schema.Record(Schema.String, AbiArtifactSchema)),
});

const decodeRelease = Schema.decodeUnknownSync(ReleaseSchema);

export type ConveneAndroidManifest = typeof ReleaseSchema.Type;
export type ConveneAndroidArtifact = {
  readonly abi: string;
  readonly size: number;
  readonly sha256: string;
  readonly version_key: string;
};

export function expectedAndroidVersionKey(
  version: string,
  build: number,
  abi: string | null = null,
): string {
  const suffix = abi ? `-${abi}` : "";
  return `${officialDirectory}/versions/${version}/${build}/C3-Code-Android-${version}-${build}${suffix}.apk`;
}

export function selectConveneAndroidArtifact(
  release: Pick<
    ConveneAndroidManifest,
    "version_name" | "build_number" | "size" | "sha256" | "version_key" | "abis"
  >,
  supportedAbis: ReadonlyArray<string> = [],
): ConveneAndroidArtifact {
  // Match only the device's primary native ABI so x86_64 devices with ARM translation
  // keep native libraries from the universal APK instead of switching to emulated arm64.
  const primaryAbi = supportedAbis.map((entry) => entry.trim()).find((entry) => entry.length > 0);
  if (primaryAbi && release.abis && Object.hasOwn(release.abis, primaryAbi)) {
    const matched = release.abis[primaryAbi];
    if (matched) {
      return {
        abi: primaryAbi,
        size: matched.size,
        sha256: matched.sha256,
        version_key: matched.version_key,
      };
    }
  }
  return {
    abi: "universal",
    size: release.size,
    sha256: release.sha256,
    version_key: release.version_key,
  };
}

export async function checkConveneAndroidUpdate(
  fetch: ReleaseFetch,
  base: string,
  installedBuild: number,
  supportedAbis: ReadonlyArray<string> = [],
) {
  const platform = new URL(base);
  if (
    platform.protocol !== "https:" ||
    platform.username ||
    platform.password ||
    platform.search ||
    platform.hash
  ) {
    throw new Error("The Android release source must be a public HTTPS base URL.");
  }

  const downloadRoot = `${platform.href.replace(/\/+$/u, "")}/downloads/file`;
  const manifestUrl = `${downloadRoot}/${officialDirectory}/release.json`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch(manifestUrl, {
      credentials: "omit",
      redirect: "error",
      headers: { "Cache-Control": "no-cache" },
      signal: controller.signal,
    });
    if (response.redirected || (response.url && response.url !== manifestUrl)) {
      throw new Error("The Android release source redirected.");
    }
    if (response.status === 404) return { kind: "unavailable" } as const;
    if (response.status !== 200) throw new Error(`Android release HTTP ${response.status}`);

    try {
      const release = decodeRelease(await response.json());
      const { version_name: version, build_number: build } = release;
      const universalKey = expectedAndroidVersionKey(version, build);
      if (release.version_key !== universalKey) return { kind: "invalid" } as const;
      if (release.abis) {
        for (const [abi, artifact] of Object.entries(release.abis)) {
          if (
            abi === "universal" ||
            !abiNamePattern.test(abi) ||
            artifact.version_key !== expectedAndroidVersionKey(version, build, abi)
          ) {
            return { kind: "invalid" } as const;
          }
        }
      }
      if (build <= installedBuild) return { kind: "current" } as const;
      const selected = selectConveneAndroidArtifact(release, supportedAbis);
      // The publisher URL-encodes each path segment, including '+' in a version name.
      const path = selected.version_key.split("/").map(encodeURIComponent).join("/");
      return {
        kind: "available",
        abi: selected.abi,
        release: {
          ...release,
          size: selected.size,
          sha256: selected.sha256,
          version_key: selected.version_key,
        },
        url: `${downloadRoot}/${path}`,
      } as const;
    } catch (error) {
      if (controller.signal.aborted) throw error;
      return { kind: "invalid" } as const;
    }
  } finally {
    clearTimeout(timer);
  }
}

export type ConveneAndroidRelease = Extract<
  Awaited<ReturnType<typeof checkConveneAndroidUpdate>>,
  { kind: "available" }
>;
