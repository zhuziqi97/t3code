import { describe, expect, it } from "vite-plus/test";
import { conveneDownloadsPage } from "./conveneDownloads";

describe("conveneDownloadsPage", () => {
  it.each([
    ["https://platform.example", "https://platform.example/downloads"],
    [
      "https://user:password@platform.example:8443/tenant/?token=example#pairing",
      "https://platform.example:8443/tenant/downloads",
    ],
  ])("builds the public download page from %s", (baseUrl, expected) => {
    expect(conveneDownloadsPage(baseUrl)).toBe(expected);
  });

  it.each([null, "", "http://platform.example/tenant", "not a URL"])(
    "omits the QR destination for %s",
    (baseUrl) => {
      expect(conveneDownloadsPage(baseUrl)).toBeNull();
    },
  );
});
