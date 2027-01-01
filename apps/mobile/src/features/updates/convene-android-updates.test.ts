import { expect, it, vi } from "vite-plus/test";

import {
  checkConveneAndroidUpdate,
  isSupportedConveneAndroidDevice,
} from "./convene-android-updates";

const base = "https://downloads.example.test/convene";
const release = {
  application_id: "tech.ziqi.c3code.mobile",
  channel: "official",
  version_name: "1.0.1+rc",
  build_number: 14,
  release_notes: "Release notes",
  size: 42,
  sha256: "a".repeat(64),
  version_key: "android/official/versions/1.0.1+rc/14/C3-Code-Android-1.0.1+rc-14.apk",
  history: [],
};

function reply(status: number, body: unknown = release) {
  return vi.fn(async () => ({
    status,
    url: "",
    redirected: false,
    json: async () => body,
  }));
}

it("uses the single top-level official manifest on arm64-v8a devices", async () => {
  const fetch = reply(200);
  const update = await checkConveneAndroidUpdate(fetch, base, 13, ["arm64-v8a", "armeabi-v7a"]);
  expect(fetch).toHaveBeenCalledWith(
    `${base}/downloads/file/android/official/release.json`,
    expect.objectContaining({ credentials: "omit", redirect: "error" }),
  );
  expect(update).toMatchObject({
    kind: "available",
    release: { size: 42, sha256: release.sha256, version_key: release.version_key },
    url: `${base}/downloads/file/android/official/versions/1.0.1%2Brc/14/C3-Code-Android-1.0.1%2Brc-14.apk`,
  });
});

it("reports unsupported without fetching on non-arm64 devices", async () => {
  for (const abis of [["armeabi-v7a", "armeabi"], ["x86_64", "x86"], ["x86"]]) {
    const fetch = reply(200);
    expect(isSupportedConveneAndroidDevice(abis)).toBe(false);
    expect(await checkConveneAndroidUpdate(fetch, base, 13, abis)).toEqual({
      kind: "unsupported",
    });
    expect(fetch).not.toHaveBeenCalled();
  }
  expect(isSupportedConveneAndroidDevice(["arm64-v8a"])).toBe(true);
  expect(isSupportedConveneAndroidDevice(["x86_64", "arm64-v8a"])).toBe(true);
});

it("offers updates by build number and recognizes a withdrawn channel", async () => {
  expect(await checkConveneAndroidUpdate(reply(200), base, 14, ["arm64-v8a"])).toEqual({
    kind: "current",
  });
  expect(await checkConveneAndroidUpdate(reply(200), base, 15, ["arm64-v8a"])).toEqual({
    kind: "current",
  });
  expect(await checkConveneAndroidUpdate(reply(404), base, 13, ["arm64-v8a"])).toEqual({
    kind: "unavailable",
  });
  await expect(checkConveneAndroidUpdate(reply(503), base, 13, ["arm64-v8a"])).rejects.toThrow(
    "503",
  );
});

it.each([
  { channel: "preview" },
  { application_id: "com.example.other" },
  { version_key: "android/official/latest/C3-Code-Android.apk" },
  {
    version_key: "android/official/versions/1.0.1+rc/14/C3-Code-Android-1.0.1+rc-14-arm64-v8a.apk",
  },
  { build_number: 14.5 },
  { size: 0 },
  { sha256: "A".repeat(64) },
])("rejects an invalid official record %j", async (changes) => {
  expect(
    await checkConveneAndroidUpdate(reply(200, { ...release, ...changes }), base, 13, [
      "arm64-v8a",
    ]),
  ).toEqual({
    kind: "invalid",
  });
});

it("rejects insecure bases and redirected responses", async () => {
  const fetch = reply(200);
  await expect(
    checkConveneAndroidUpdate(fetch, "http://downloads.example.test", 13),
  ).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  await expect(
    checkConveneAndroidUpdate(async () => ({ ...(await fetch()), redirected: true }), base, 13),
  ).rejects.toThrow("redirected");
});
