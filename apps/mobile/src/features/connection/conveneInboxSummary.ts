import type { ConveneMobileInboxSummary } from "@t3tools/contracts/conveneMobile";
import * as Schema from "effect/Schema";

import { ConveneHttpError } from "./conveneAccountApi";
import { platformAccountKey, type SavedConveneAccount } from "./conveneAccountStorage";

const isConveneHttpError = Schema.is(ConveneHttpError);

// The default inbox lists all sources, but unread_count covers only notices and members.
export function conveneInboxBadge(summary: ConveneMobileInboxSummary | null) {
  if (!summary) return undefined;
  const unread = summary.unread_count + (summary.unread_agent_issue_count ?? 0);
  return unread > 99 ? "99+" : unread > 0 ? String(unread) : undefined;
}

export function createConveneInboxSummary(
  load: (account: SavedConveneAccount) => Promise<ConveneMobileInboxSummary>,
) {
  let account: SavedConveneAccount | null = null;
  let summary: ConveneMobileInboxSummary | null = null;
  let pending: Promise<ConveneMobileInboxSummary | null> | undefined;
  const consumedMentions = new Set<string>();
  const listeners = new Set<() => void>();

  function publish(next: ConveneMobileInboxSummary | null) {
    if (summary === next) return;
    summary = next;
    for (const listener of listeners) listener();
  }

  const store = {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => summary,
    badge: () => conveneInboxBadge(summary),
    setAccount(next: SavedConveneAccount | null) {
      consumedMentions.clear();
      account = next;
      pending = undefined;
      publish(null);
    },
    async readMention(
      owner: SavedConveneAccount,
      target: { accountKey: string; resourceUri: string; mentionActivityId?: string },
      resolvedUri: string | undefined,
      markRead: (id: string) => Promise<unknown>,
    ): Promise<void> {
      const id = target.mentionActivityId;
      if (
        !id ||
        !account?.platformData ||
        account.identity !== owner.identity ||
        target.accountKey !== platformAccountKey(account) ||
        resolvedUri !== target.resourceUri ||
        consumedMentions.has(id)
      )
        return;
      consumedMentions.add(id);
      const grant = account;
      try {
        await markRead(id);
      } catch (error) {
        if (account === grant) consumedMentions.delete(id);
        throw error;
      }
      if (account === grant) await store.refresh(true);
    },
    refresh(afterWrite = false, owner = account) {
      if (!account?.platformData || owner?.identity !== account.identity)
        return Promise.resolve(null);
      if (pending && !afterWrite) return pending;
      const request = load(account)
        .then(
          (result) => {
            if (pending !== request) return null;
            publish(result);
            return result;
          },
          (error: unknown) => {
            if (
              pending === request &&
              isConveneHttpError(error) &&
              (error.status === 401 || error.status === 403)
            ) {
              publish(null);
            }
            return null;
          },
        )
        .finally(() => {
          if (pending === request) pending = undefined;
        });
      pending = request;
      return request;
    },
  };
  return store;
}
