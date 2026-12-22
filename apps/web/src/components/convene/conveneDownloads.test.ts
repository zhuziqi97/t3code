import { describe, expect, it } from "vite-plus/test";
import { conveneDownloadsPage } from "@t3tools/shared/cliRelease";
import { mountedConveneBase } from "./conveneDownloads";

describe("conveneDownloadsPage", () => {
  it.each([
    ["https://platform.example", "https://platform.example/help/t3code"],
    [
      "https://user:password@platform.example:8443/tenant/?token=example#pairing",
      "https://platform.example:8443/tenant/help/t3code",
    ],
  ])("builds the signed-in client help URL from %s", (baseUrl, expected) => {
    expect(conveneDownloadsPage(baseUrl)).toBe(expected);
  });

  it.each([null, "", "http://platform.example/tenant", "not a URL"])(
    "omits the QR destination for %s",
    (baseUrl) => {
      expect(conveneDownloadsPage(baseUrl)).toBeNull();
    },
  );
});

it.each([
  ["/clients/runner", "https://platform.example"],
  ["/tenant/client-web/session", "https://platform.example/tenant"],
  ["", null],
  ["/tenant", null],
])("uses only the platform prefix of a Convene mount %s", (path, expected) => {
  expect(mountedConveneBase("https://platform.example", path)).toBe(expected);
});
