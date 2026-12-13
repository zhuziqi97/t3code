import { describe, expect, it } from "vite-plus/test";
import {
  effectiveHiddenNavigationTabs,
  selectedConveneTab,
  selectedNavigationTab,
  visibleNavigationTabs,
} from "./navigation-tab-order";

describe("navigation tab order", () => {
  it("keeps external lists in the C3 session slot without redirecting the platform issue list", () => {
    expect(selectedConveneTab("pullRequests", false)).toBe("threads");
    expect(selectedConveneTab("issues", false)).toBe("threads");
    expect(selectedConveneTab("conveneIssues", false)).toBe("conveneIssues");
    expect(selectedConveneTab("messages", false)).toBe("messages");
    expect(selectedConveneTab("issues", true)).toBe("settings");

    const hidden = effectiveHiddenNavigationTabs([], "issues", "pullRequests");
    expect(selectedNavigationTab(undefined, "issues", false, hidden)).toBe("issues");
    expect(selectedNavigationTab(undefined, "usage", false, hidden, 2)).toBe("settings");
    expect(selectedNavigationTab(undefined, "usage", false, hidden, 5)).toBe("usage");
  });

  it("keeps the other shared entry available when its remembered holder is hidden", () => {
    const hidden = effectiveHiddenNavigationTabs(
      ["usage", "pullRequests"],
      "threads",
      "pullRequests",
    );
    expect(visibleNavigationTabs(undefined, hidden)).toEqual(["threads", "issues"]);
    const activeHidden = effectiveHiddenNavigationTabs(["issues"], "issues", "issues");
    expect(visibleNavigationTabs(undefined, activeHidden)).toEqual([
      "threads",
      "pullRequests",
      "usage",
    ]);
    expect(
      visibleNavigationTabs(
        undefined,
        effectiveHiddenNavigationTabs(["issues", "pullRequests"], "threads", "issues"),
      ),
    ).toEqual(["threads", "usage"]);
    expect(
      visibleNavigationTabs(undefined, effectiveHiddenNavigationTabs([], "threads", "issues")),
    ).toEqual(["threads", "issues", "usage"]);
  });
});
