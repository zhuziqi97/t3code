import * as Schema from "effect/Schema";

export const CONVENE_ANDROID_APPLICATION_ID = "tech.ziqi.c3code.mobile";
const PREVIEW_DIRECTORY = "android/preview";
type PreviewFetch = (
  url: string,
  init: RequestInit,
) => Promise<Pick<Response, "status" | "ok" | "headers" | "json">>;

const decodeRelease = Schema.decodeUnknownSync(
  Schema.Struct({
    application_id: Schema.String,
    channel: Schema.String,
    version_name: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u)),
    build_number: Schema.Int.check(Schema.isGreaterThan(0)),
    release_notes: Schema.String,
    version_key: Schema.String,
  }),
);

async function requestPreviewFile(fetch: PreviewFetch, url: string, method: "GET" | "HEAD") {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch(url, {
      method,
      credentials: "omit",
      redirect: "error",
      headers: { "Cache-Control": "no-cache" },
      signal: controller.signal,
    });
    return {
      status: response.status,
      contentType: response.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase(),
      body: method === "GET" && response.ok ? await response.json() : undefined,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function checkConveneAndroidUpdate(
  fetch: PreviewFetch,
  base: string,
  installedBuild: number,
) {
  const downloadRoot = `${base}/downloads/file`;
  const { status, body } = await requestPreviewFile(
    fetch,
    `${downloadRoot}/${PREVIEW_DIRECTORY}/release.json`,
    "GET",
  );
  if (status === 404) return { kind: "unavailable" } as const;
  if (status !== 200) throw new Error(`Checking the C3 Android release failed (${status}).`);
  const release = decodeRelease(body);
  if (release.application_id !== CONVENE_ANDROID_APPLICATION_ID || release.channel !== "preview") {
    return { kind: "unavailable" } as const;
  }
  if (release.build_number <= installedBuild) return { kind: "current" } as const;
  const versionKey = `${PREVIEW_DIRECTORY}/C3-Code-Android-${release.version_name}-${release.build_number}.apk`;
  if (release.version_key !== versionKey) return { kind: "bad-link" } as const;

  return { kind: "available", release, url: `${downloadRoot}/${versionKey}` } as const;
}

export async function conveneAndroidDownloadAvailable(fetch: PreviewFetch, url: string) {
  const { status, contentType } = await requestPreviewFile(fetch, url, "HEAD");
  return (
    status === 200 &&
    (contentType === "application/vnd.android.package-archive" ||
      contentType === "application/octet-stream")
  );
}
