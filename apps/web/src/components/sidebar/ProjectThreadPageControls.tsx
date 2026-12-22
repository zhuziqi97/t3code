import type { OlderSettledScope } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "../../state/olderSettledShelf";
import type { SidebarThreadSummary } from "../../types";
import { useTranslate } from "../../i18n";
import { ProjectStatusIndicator, useProjectThreadStatus } from "./ProjectStatusIndicator";

export function ProjectThreadPageControls(props: {
  parent?: string;
  hiddenThreads: readonly SidebarThreadSummary[];
  unloadedCount?: number;
  loading?: boolean;
  failed?: boolean;
  pageSize: number;
  expanded: boolean;
  onMore: () => void;
  onLess: () => void;
}) {
  const t = useTranslate();
  const remaining = props.hiddenThreads.length + (props.unloadedCount ?? 0);
  const status = useProjectThreadStatus(props.hiddenThreads);
  const buttonClass =
    "flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs text-sidebar-foreground hover:bg-sidebar-row-hover focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring";
  return (
    <>
      {(remaining > 0 || props.loading || props.failed) && (
        <button
          type="button"
          data-sidebar-parent={props.parent}
          data-sidebar-row={props.parent && props.parent + ":more"}
          aria-disabled={props.loading}
          onClick={() => {
            if (!props.loading) props.onMore();
          }}
          className={`${buttonClass} aria-disabled:cursor-default`}
        >
          <ProjectStatusIndicator status={status} compact />
          {props.loading
            ? t("common.loading")
            : props.failed
              ? t("thread.more.failed")
              : t("convene.sidebar.moreRemaining", {
                  count: Math.min(props.pageSize, remaining),
                  remaining,
                })}
        </button>
      )}
      {props.expanded && (
        <button
          type="button"
          data-sidebar-parent={props.parent}
          data-sidebar-row={props.parent && props.parent + ":less"}
          onClick={props.onLess}
          className={buttonClass}
        >
          {t("legacy.showLess")}
        </button>
      )}
    </>
  );
}

export function ProjectSettledPageControls({
  scopes,
  rows,
  limit,
  ...controls
}: Parameters<typeof ProjectThreadPageControls>[0] & {
  scopes: readonly OlderSettledScope[];
  rows: readonly EnvironmentThreadShell[];
  limit: number;
}) {
  const shelf = useOlderSettledShelf({ scopes, expanded: true, visibleCount: limit });
  const failed = useOlderSettledShelfGrowth(shelf, rows.filter(shelf.isListed));
  return (
    <ProjectThreadPageControls
      {...controls}
      loading={shelf.loading}
      failed={failed}
      onMore={failed ? shelf.retry : controls.onMore}
    />
  );
}
