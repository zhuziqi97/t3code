import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useState } from "react";
import * as Schema from "effect/Schema";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { unloadedOlderSettledCount } from "@t3tools/client-runtime/state/threads";
import {
  resolveOlderSettledScopes,
  THREAD_LIST_SETTLED_INITIAL_COUNT,
  THREAD_LIST_SETTLED_PAGE_COUNT,
} from "@t3tools/client-runtime/state/thread-list";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useClientSettings } from "../../hooks/useSettings";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import type { useOlderSettledShelf } from "../../state/olderSettledShelf";
import { resolveProjectExpanded, useUiStateStore } from "../../uiStateStore";
import { groupSidebarThreadsByProject, sidebarFolderExpansionKeys } from "../Sidebar.logic";

const sections = ["active", "working", "snoozed", "settled"] as const;
type Section = (typeof sections)[number];
const shelfSchema = Schema.Record(Schema.String, Schema.Boolean);

export function useProjectFolders(input: {
  groups: readonly SidebarProjectSnapshot[] | null;
  collapsedMachines: ReadonlySet<EnvironmentId>;
  keepEmpty: (group: SidebarProjectSnapshot) => boolean;
  threads: Record<Section | "all", readonly EnvironmentThreadShell[]>;
  defaults: Record<Section, boolean>;
  routeKey: string | null;
  older: ReturnType<typeof useOlderSettledShelf>;
}) {
  const expandedById = useUiStateStore((s) => s.projectExpandedById);
  const preview = useClientSettings((s) => s.sidebarThreadPreviewCount);
  const [shelves, setShelves] = useLocalStorage("t3code:sidebar:project-shelves", {}, shelfSchema);
  const [limits, setLimits] = useState<Record<string, number>>({});
  const { groups, threads, older } = input;
  if (!groups) return null;

  const bucket = (rows: readonly EnvironmentThreadShell[]) =>
    groupSidebarThreadsByProject(groups, rows, () => true);
  const all = bucket(threads.all);
  const buckets = {
    active: bucket(threads.active),
    working: bucket(threads.working),
    snoozed: bucket(threads.snoozed),
    settled: bucket(threads.settled),
  };
  return all.flatMap(({ group, threads: local }, index) => {
    const machineCollapsed =
      group.logicalProjectKey !== undefined && input.collapsedMachines.has(group.environmentId);
    const collapsed = !resolveProjectExpanded(expandedById, sidebarFolderExpansionKeys(group));
    const projectRefs = group.memberProjectRefs;
    const scopes = resolveOlderSettledScopes({
      projectRefs,
      environmentIds: [...new Set(projectRefs.map((ref) => ref.environmentId))],
    });
    const unloaded = unloadedOlderSettledCount({
      scopes,
      threads: local,
      olderSettled: (id) => older.environments.get(id)?.older ?? null,
    });
    const pages = sections.flatMap((section) => {
      const rows = buckets[section][index]!.threads;
      const count = rows.length + (section === "settled" ? unloaded : 0);
      if (!count) return [];
      const key = section + ":" + group.projectKey;
      const open = section === "active" || (shelves[key] ?? input.defaults[section]);
      const initial = section === "settled" ? THREAD_LIST_SETTLED_INITIAL_COUNT : preview;
      const pageSize = section === "settled" ? THREAD_LIST_SETTLED_PAGE_COUNT : preview;
      const limit = limits[key] ?? initial;
      const end = collapsed || !open ? 0 : limit;
      const visible = rows.slice(0, end);
      const hidden = rows.slice(end);
      if (input.routeKey !== null) {
        const routed = hidden.findIndex(
          (t) => scopedThreadKey(scopeThreadRef(t.environmentId, t.id)) === input.routeKey,
        );
        if (routed >= 0) visible.push(...hidden.splice(routed, 1));
      }
      return [
        {
          key,
          section,
          rows,
          count,
          open,
          visible,
          hidden,
          limit,
          pageSize,
          expanded: limit > initial,
          toggle: () => setShelves((previous) => ({ ...previous, [key]: !open })),
          more: () => setLimits((previous) => ({ ...previous, [key]: limit + pageSize })),
          less: () =>
            setLimits((previous) => {
              const next = { ...previous };
              delete next[key];
              return next;
            }),
        },
      ];
    });
    if (!pages.length && !input.keepEmpty(group)) return [];
    return [
      {
        group,
        collapsed,
        machineCollapsed,
        pages: machineCollapsed ? [] : pages,
        scopes,
        unloaded,
        threads: machineCollapsed ? [] : pages.flatMap((page) => page.visible),
        hiddenThreads: pages.flatMap((page) => page.hidden),
      },
    ];
  });
}
