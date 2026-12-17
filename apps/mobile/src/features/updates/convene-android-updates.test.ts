import { expect, it, vi } from "vite-plus/test";

import {
  checkConveneAndroidUpdate,
  conveneAndroidDownloadAvailable,
} from "./convene-android-updates";

const base = "https://convene.example/prefix";
const release = {
  application_id: "tech.ziqi.c3code.mobile",
  channel: "preview",
  version_name: "0.1.0",
  build_number: 12,
  release_notes: "Preview notes",
  version_key: "android/preview/C3-Code-Android-0.1.0-12.apk",
};

function reply(status: number, body?: unknown, contentType = "application/json") {
  return vi.fn(
    async () =>
      new Response(body === undefined ? null : JSON.stringify(body), {
        status,
        headers: { "Content-Type": contentType },
      }),
  );
}

it("offers only a newer public APK under the same platform prefix", async () => {
  const fetch = reply(200, release);
  const update = await checkConveneAndroidUpdate(fetch, base, 11);
  expect(update).toEqual({
    kind: "available",
    release,
    url: `${base}/downloads/file/${release.version_key}`,
  });
  expect(fetch).toHaveBeenLastCalledWith(
    `${base}/downloads/file/android/preview/release.json`,
    expect.objectContaining({
      method: "GET",
      redirect: "error",
      credentials: "omit",
      headers: { "Cache-Control": "no-cache" },
    }),
  );
  expect(await checkConveneAndroidUpdate(fetch, base, 12)).toEqual({ kind: "current" });
  expect(await checkConveneAndroidUpdate(fetch, base, 13)).toEqual({ kind: "current" });
  expect(
    await checkConveneAndroidUpdate(reply(200, { ...release, channel: "production" }), base, 11),
  ).toEqual({ kind: "unavailable" });
  expect(
    await checkConveneAndroidUpdate(
      reply(200, { ...release, application_id: "another.app" }),
      base,
      11,
    ),
  ).toEqual({ kind: "unavailable" });
});

it("distinguishes an absent manifest, invalid build, and unusable APK", async () => {
  expect(await checkConveneAndroidUpdate(reply(404), base, 11)).toEqual({ kind: "unavailable" });
  await expect(
    checkConveneAndroidUpdate(reply(200, { ...release, build_number: 12.5 }), base, 11),
  ).rejects.toThrow();
  expect(
    await checkConveneAndroidUpdate(
      reply(200, { ...release, version_key: `https://another.example/${release.version_key}` }),
      base,
      11,
    ),
  ).toEqual({ kind: "bad-link" });
  const url = `${base}/downloads/file/${release.version_key}`;
  expect(await conveneAndroidDownloadAvailable(reply(200, undefined, "text/html"), url)).toBe(
    false,
  );
  expect(await conveneAndroidDownloadAvailable(reply(404), url)).toBe(false);
  const fetch = reply(200, undefined, "application/octet-stream");
  expect(await conveneAndroidDownloadAvailable(fetch, url)).toBe(true);
  expect(fetch).toHaveBeenLastCalledWith(
    url,
    expect.objectContaining({ method: "HEAD", redirect: "error", credentials: "omit" }),
  );
});
