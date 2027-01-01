import * as Schema from "effect/Schema";

export const CONVENE_ANDROID_APPLICATION_ID = "tech.ziqi.c3code.mobile";
export const CONVENE_ANDROID_REQUIRED_ABI = "arm64-v8a";
const officialDirectory = "android/official";

type ReleaseFetch = (
  url: string,
  init: RequestInit,
) => Promise<Pick<Response, "status" | "url" | "redirected" | "json">>;

const decodeRelease = Schema.decodeUnknownSync(
  Schema.Struct({
    application_id: Schema.Literal(CONVENE_ANDROID_APPLICATION_ID),
    channel: Schema.Literal("official"),
    version_name: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._+-]*$/u)),
    build_number: Schema.Int.check(Schema.isGreaterThan(0)),
    release_notes: Schema.String,
    size: Schema.Int.check(Schema.isGreaterThan(0)),
    sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)),
    version_key: Schema.String,
  }),
);

export function isSupportedConveneAndroidDevice(
  supportedAbis: ReadonlyArray<string> | null | undefined,
): boolean {
  if (!supportedAbis || supportedAbis.length === 0) return true;
  return supportedAbis.some((abi) => abi.trim() === CONVENE_ANDROID_REQUIRED_ABI);
}

export async function checkConveneAndroidUpdate(
  fetch: ReleaseFetch,
  base: string,
  installedBuild: number,
  supportedAbis?: ReadonlyArray<string>,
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

  if (!isSupportedConveneAndroidDevice(supportedAbis)) {
    return { kind: "unsupported" } as const;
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
      const key = `${officialDirectory}/versions/${version}/${build}/C3-Code-Android-${version}-${build}.apk`;
      if (release.version_key !== key) return { kind: "invalid" } as const;
      if (build <= installedBuild) return { kind: "current" } as const;
      // The publisher URL-encodes each path segment, including '+' in a version name.
      const path = key.split("/").map(encodeURIComponent).join("/");
      return { kind: "available", release, url: `${downloadRoot}/${path}` } as const;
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
