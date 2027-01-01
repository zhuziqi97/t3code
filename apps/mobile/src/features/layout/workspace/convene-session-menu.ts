import { mSource, msg } from "gt-react-native";

import type { AppBarMenu, AppBarMenuItem } from "../../../components/ui/AppBar.types";
import type { MessageResolver } from "../../../i18n/messages";

export interface ConveneSessionMenuGrouping {
  readonly byProject: boolean;
  readonly groupByMachine: boolean;
  readonly onGroupByMachineChange: (groupByMachine: boolean) => void;
}

export function buildConveneSessionMenu(
  input: {
    readonly enabled: boolean;
    readonly filter?: AppBarMenu;
    readonly grouping?: ConveneSessionMenuGrouping | null;
    readonly onOpenPullRequests: () => void;
    readonly onOpenExternalIssues: () => void;
  },
  resolve: MessageResolver = mSource,
): AppBarMenu | null {
  if (!input.enabled) return null;
  const groupingItem: AppBarMenuItem | null = input.grouping
    ? {
        id: "thread-grouping",
        title: resolve(
          msg({ context: "thread list menu heading, how threads are grouped" })`Thread grouping`,
        ),
        items: [
          {
            id: "thread-grouping-project",
            title: resolve(
              input.grouping.byProject
                ? msg({ context: "thread grouping option" })`By project`
                : msg({ context: "thread grouping option, ungrouped list" })`No grouping`,
            ),
            selected: !input.grouping.groupByMachine,
            onPress: () => input.grouping?.onGroupByMachineChange(false),
          },
          {
            id: "thread-grouping-computer",
            title: resolve(msg({ context: "thread grouping option" })`By computer`),
            selected: input.grouping.groupByMachine,
            onPress: () => input.grouping?.onGroupByMachineChange(true),
          },
        ],
      }
    : null;

  return {
    title: resolve(msg("More")),
    icon: "ellipsis",
    items: [
      ...(input.filter
        ? [{ id: "thread-filters", title: input.filter.title, items: input.filter.items }]
        : []),
      ...(groupingItem ? [groupingItem] : []),
      {
        id: "workspace-pull-requests",
        title: resolve(msg("Pull requests")),
        onPress: input.onOpenPullRequests,
      },
      {
        id: "workspace-external-issues",
        title: resolve(msg("External issues")),
        onPress: input.onOpenExternalIssues,
      },
    ],
  };
}
