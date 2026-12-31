/** Projections of the platform's inbox and issue REST responses used by C3 mobile. */
export type ConveneMobilePage<T> = {
  readonly items: readonly T[];
  readonly page: number;
  readonly total_pages: number;
};

type MessageBase = {
  readonly title: string;
  readonly unread: boolean;
  readonly attention_at: string;
};

export type ConveneMobileIssueNotice = MessageBase & {
  readonly kind: "issue";
  readonly activity_id: string;
  readonly event:
    | "ASSIGNED"
    | "TRANSFERRED_TO_YOU"
    | "TRANSFERRED_AWAY"
    | "UNASSIGNED"
    | "ISSUE_CREATED"
    | "COMMENT_CREATED"
    | "STATE_CHANGED"
    | "MENTIONED";
  readonly actor_name: string | null;
  readonly number: number;
  readonly resource_uri: string;
};

export type ConveneMobileAnnouncement = MessageBase & {
  readonly kind: "release" | "maintenance" | "notice";
  readonly slug: string;
  readonly summary: string;
  readonly href: string;
};

export type ConveneMobileMessage = ConveneMobileIssueNotice | ConveneMobileAnnouncement;

export type ConveneMobileInboxSummary = {
  readonly unread_count: number;
  readonly unread_agent_issue_count?: number;
  readonly server_time: string;
};

export type ConveneMobileWorkflow = "TODO" | "IN_PROGRESS" | "IN_REVIEW" | "DONE" | "CANCELLED";

type IssueBase = {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly resource_uri: string;
  readonly workflow_status: ConveneMobileWorkflow;
};

export type ConveneMobileIssueRow = IssueBase & {
  readonly project_name: string;
  readonly module_name: string;
  readonly last_activity_at: string;
};

export type ConveneMobileIssue = IssueBase & {
  readonly body: string;
  readonly module_path: string;
  readonly comment_count: number;
  readonly created_at: string;
};

export type ConveneMobileComment = {
  readonly id: string;
  readonly number: number;
  readonly body: string | null;
  readonly is_deleted: boolean;
  readonly created_at: string;
  readonly resource_uri: string;
};

export type ConveneMobileActivity = {
  readonly id: string;
  readonly kind:
    | "ISSUE_CREATED"
    | "CONTENT_UPDATED"
    | "COMMENT_CREATED"
    | "COMMENT_UPDATED"
    | "COMMENT_DELETED"
    | "STATE_CHANGED"
    | "LABELS_CHANGED"
    | "ASSIGNEE_CHANGED";
  readonly created_at: string;
  readonly comment_number: number | null;
  readonly comment_resource_uri: string | null;
};

export type ConveneMobileRevision = {
  readonly id: string;
  readonly title?: string;
  readonly body: string;
  readonly created_at: string;
};

export type ConveneMobileScope = {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly project_name: string | null;
};

export type ConveneMobileImage = {
  readonly url: string;
  readonly width: number | null;
  readonly height: number | null;
};

export type ConveneMobileIssueLocator = {
  readonly module_path: string;
  readonly number: number;
};

export function parseConveneMobileIssueUri(uri: string) {
  const match =
    /^convene:\/\/issues\/([^/?#]+\/[^/?#]+\/[^/?#]+)\/(\d+)(?:\/comments\/(\d+))?$/.exec(uri);
  if (!match) return null;
  try {
    const module_path = decodeURIComponent(match[1]!);
    const number = Number(match[2]);
    const comment = match[3] === undefined ? null : Number(match[3]);
    if (module_path.split("/").length !== 3 || !Number.isSafeInteger(number) || number < 1)
      return null;
    if (comment !== null && (!Number.isSafeInteger(comment) || comment < 1)) return null;
    return { issue: { module_path, number }, comment };
  } catch {
    return null;
  }
}
