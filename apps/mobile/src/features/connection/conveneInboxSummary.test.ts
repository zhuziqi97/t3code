import type { ConveneMobileInboxSummary } from "@t3tools/contracts/conveneMobile";
import { describe, expect, it, vi } from "vite-plus/test";

import { ConveneHttpError } from "./conveneAccountApi";
import type { SavedConveneAccount } from "./conveneAccountStorage";
import { createConveneInboxSummary } from "./conveneInboxSummary";

function account(id: string, platformData?: boolean): SavedConveneAccount {
  return {
    base: "https://convene.example",
    identity: { device_id: id, user_id: id, username: id, display_name: null },
    refreshToken: "test-only",
    preferences: {},
    ...(platformData === undefined ? {} : { platformData }),
  };
}

function summary(count: number, time: string): ConveneMobileInboxSummary {
  return { unread_count: count, server_time: time };
}

describe("Convene inbox summary", () => {
  it("preloads only a granted account and shares one refresh across badge readers", async () => {
    const load = vi.fn<() => Promise<ConveneMobileInboxSummary>>();
    const pending = Promise.withResolvers<ConveneMobileInboxSummary>();
    load
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(summary(100, "over-limit"))
      .mockResolvedValueOnce(summary(0, "all-read"));
    const store = createConveneInboxSummary(load);
    const changes = vi.fn();
    store.subscribe(changes);

    store.setAccount(account("legacy"));
    await expect(store.refresh()).resolves.toBeNull();
    expect(load).not.toHaveBeenCalled();

    store.setAccount(account("approved", true));
    const refresh = store.refresh();
    expect(store.refresh()).toBe(refresh);
    expect(load).toHaveBeenCalledTimes(1);
    pending.resolve(summary(99, "at-limit"));
    await refresh;
    expect(store.badge()).toBe("99");

    await store.refresh();
    expect(store.badge()).toBe("99+");
    expect(store.snapshot()?.unread_count).toBe(100);

    await store.refresh(true);
    expect(store.badge()).toBeUndefined();
    expect(changes).toHaveBeenCalledTimes(3);
  });

  it("counts every unread source once, including agent-only updates, across refreshes", async () => {
    const load = vi
      .fn<() => Promise<ConveneMobileInboxSummary>>()
      .mockResolvedValueOnce({ ...summary(2, "first"), unread_agent_issue_count: 8 })
      .mockResolvedValueOnce({ ...summary(0, "partial"), unread_agent_issue_count: 8 })
      .mockResolvedValueOnce({ ...summary(0, "read"), unread_agent_issue_count: 0 })
      .mockResolvedValueOnce({ ...summary(99, "new"), unread_agent_issue_count: 1 });
    const store = createConveneInboxSummary(load);
    const owner = account("owner", true);
    store.setAccount(owner);
    await store.refresh();
    expect(store.badge()).toBe("10");
    await store.refresh(true, owner);
    expect(store.badge()).toBe("8");
    await store.refresh(true, owner);
    expect(store.badge()).toBeUndefined();
    store.setAccount(account("other", true));
    await store.refresh();
    expect(store.badge()).toBe("99+");
    await expect(store.refresh(true, owner)).resolves.toBeNull();
    expect(load).toHaveBeenCalledTimes(4);
  });

  it("drops older results after a read, account switch or authorization loss", async () => {
    const beforeRead = Promise.withResolvers<ConveneMobileInboxSummary>();
    const beforeSwitch = Promise.withResolvers<ConveneMobileInboxSummary>();
    const load = vi
      .fn<() => Promise<ConveneMobileInboxSummary>>()
      .mockReturnValueOnce(beforeRead.promise)
      .mockResolvedValueOnce(summary(3, "after-read"))
      .mockReturnValueOnce(beforeSwitch.promise)
      .mockResolvedValueOnce(summary(7, "new-account"))
      .mockRejectedValueOnce(new ConveneHttpError({ status: 401, message: "" }));
    const store = createConveneInboxSummary(load);

    store.setAccount(account("first", true));
    const earlierPoll = store.refresh();
    await store.refresh(true);
    beforeRead.resolve(summary(4, "before-read"));
    await earlierPoll;
    expect(store.badge()).toBe("3");

    const laterPoll = store.refresh();
    store.setAccount(account("second", true));
    expect(store.badge()).toBeUndefined();
    await store.refresh();
    beforeSwitch.resolve(summary(8, "before-switch"));
    await laterPoll;
    expect(store.badge()).toBe("7");

    await store.refresh();
    expect(store.snapshot()).toBeNull();
    expect(store.badge()).toBeUndefined();
  });
});
