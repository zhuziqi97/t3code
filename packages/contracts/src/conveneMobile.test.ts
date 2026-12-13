import { describe, expect, it } from "vite-plus/test";
import { parseConveneMobileIssueUri } from "./conveneMobile.ts";

describe("Convene issue links on mobile", () => {
  it("retains the exact comment number and strips it from the parent issue locator", () => {
    expect(
      parseConveneMobileIssueUri("convene://issues/owner/project/module/47/comments/103"),
    ).toEqual({
      issue: { module_path: "owner/project/module", number: 47 },
      comment: 103,
    });
    expect(
      parseConveneMobileIssueUri("convene://issues/owner/project/module/47")?.comment,
    ).toBeNull();
  });

  it("keeps repository trackers and incomplete locators out of the platform routes", () => {
    expect(parseConveneMobileIssueUri("https://github.com/owner/project/issues/47")).toBeNull();
    expect(
      parseConveneMobileIssueUri("convene://issues/owner/project/module/47/comments/0"),
    ).toBeNull();
  });
});
