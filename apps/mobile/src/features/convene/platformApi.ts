import type {
  ConveneMobileActivity,
  ConveneMobileComment,
  ConveneMobileImage,
  ConveneMobileIssue,
  ConveneMobileIssueLocator,
  ConveneMobileIssueRow,
  ConveneMobileMessage,
  ConveneMobileInboxSummary,
  ConveneMobilePage,
  ConveneMobileRevision,
  ConveneMobileScope,
  ConveneMobileWorkflow,
} from "@t3tools/contracts/conveneMobile";
import { parseConveneMobileIssueUri } from "@t3tools/contracts/conveneMobile";
import type { createConveneAccess } from "../connection/conveneAccess";
import { fetchConvene } from "../connection/conveneAccountApi";
import type { SavedConveneAccount } from "../connection/conveneAccountStorage";

const PAGE_SIZE = 20;

export type InboxFilter = "all" | "unread" | "read" | "issues" | "announcements" | "mentions";

export type ConveneIssueFilter = {
  readonly responsible_only: boolean;
  readonly state: "ALL" | "OPEN" | "CLOSED";
  readonly workflow_status?: ConveneMobileWorkflow;
};

function pageParams(page: number) {
  return { page, page_size: PAGE_SIZE };
}

export function inboxTarget(message: ConveneMobileMessage, accountKey: string) {
  if (message.kind === "issue") {
    if (!parseConveneMobileIssueUri(message.resource_uri)) return null;
    return {
      name: "ConveneIssue",
      params: { resourceUri: message.resource_uri, accountKey },
    } as const;
  }
  if (message.href !== `/announcements/posts/${message.slug}/`) return null;
  return {
    name: "ConveneAnnouncement",
    params: { slug: message.slug, title: message.title, accountKey },
  } as const;
}

export function createConvenePlatformApi(
  account: SavedConveneAccount,
  withConvenePlatformAccess: ReturnType<typeof createConveneAccess>["withConvenePlatformAccess"],
) {
  const call = <T>(path: string, body?: object) =>
    withConvenePlatformAccess(account, (base, token) =>
      fetchConvene<T>(base + "/api/v1" + path, body, token),
    );
  const markIssueRead = (activity_id: string) => call("/inbox/issue/read", { activity_id });
  const startMarkAllRead = (summary: ConveneMobileInboxSummary) => {
    const through = summary.server_time;
    let pendingGeneral = summary.unread_count > 0;
    let pendingAgent = (summary.unread_agent_issue_count ?? 0) > 0;
    return async () => {
      if (pendingGeneral) {
        await call("/inbox/read-all", { through });
        pendingGeneral = false;
      }
      if (pendingAgent) {
        await call("/inbox/issue/read-all", { through, source_group: "AGENT" });
        pendingAgent = false;
      }
    };
  };
  return {
    markIssueRead,
    messages: async (
      filter: InboxFilter,
      cursor: { page: number; through: string | null },
      summary: ConveneMobileInboxSummary | null,
    ) => {
      const through = cursor.through ?? summary?.server_time ?? null;
      const messages = await call<ConveneMobilePage<ConveneMobileMessage>>("/inbox/list", {
        ...pageParams(cursor.page),
        through,
        unread_only: filter === "unread",
        read_only: filter === "read",
        issues_only: filter === "issues",
        announcements_only: filter === "announcements",
        mentions_only: filter === "mentions",
      });
      return { through, messages };
    },
    markRead: (message: ConveneMobileMessage) =>
      message.kind === "issue"
        ? markIssueRead(message.activity_id)
        : call("/inbox/read", { slug: message.slug, attention_at: message.attention_at }),
    startMarkAllRead,
    markAllRead: (summary: ConveneMobileInboxSummary) => startMarkAllRead(summary)(),
    issues: (
      filter: ConveneIssueFilter,
      project: string | null,
      module: string | null,
      page: number,
    ) =>
      call<ConveneMobilePage<ConveneMobileIssueRow>>("/issues/workbench/list", {
        ...pageParams(page),
        ...filter,
        project_id: project,
        module_id: module,
      }),
    scopes: (
      filter: ConveneIssueFilter,
      kind: "PROJECT" | "MODULE",
      project: string | null,
      search: string,
      page: number,
    ) =>
      call<ConveneMobilePage<ConveneMobileScope>>("/issues/workbench/scope-options", {
        ...pageParams(page),
        ...filter,
        kind,
        project_id: project,
        search,
      }),
    issue: (locator: ConveneMobileIssueLocator) => call<ConveneMobileIssue>("/issues/get", locator),
    comment: (locator: ConveneMobileIssueLocator, comment: number) =>
      call<ConveneMobileComment>("/issues/comments/get", { ...locator, comment_number: comment }),
    comments: (issue: string, page: number) =>
      call<ConveneMobilePage<ConveneMobileComment>>("/issues/comments/list", {
        ...pageParams(page),
        issue_id: issue,
      }),
    activities: (issue: string, page: number) =>
      call<ConveneMobilePage<ConveneMobileActivity>>("/issues/activities/list", {
        ...pageParams(page),
        issue_id: issue,
      }),
    history: (owner: { issue_id: string } | { comment_id: string }, page: number) =>
      call<ConveneMobilePage<ConveneMobileRevision>>("/issues/history/list", {
        ...pageParams(page),
        ...owner,
      }),
    image: (asset_id: string) => call<ConveneMobileImage>("/issues/images/read-url", { asset_id }),
  };
}
