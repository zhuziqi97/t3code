import {
  parseConveneMobileIssueUri,
  type ConveneMobileMessage,
} from "@t3tools/contracts/conveneMobile";
import { StackActions, useIsFocused, useNavigation } from "@react-navigation/native";
import { msg, useGT, useMessages } from "gt-react-native";
import { use, useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import ReanimatedSwipeable from "react-native-gesture-handler/ReanimatedSwipeable";

import { AppText as Text } from "../../components/ui/AppText";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { confirm } from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { refreshConveneInboxSummary, useConveneInboxSummary } from "../connection/conveneAccount";
import { conveneInboxBadge } from "../connection/conveneInboxSummary";
import type { SavedConveneAccount } from "../connection/conveneAccountStorage";
import {
  convenePlatformApi,
  PlatformError,
  PlatformFrame,
  PlatformGate,
  PlatformPager,
  platformAccountKey,
  usePlatformData,
} from "./PlatformScreen";
import { ConveneSegments, useConveneSegmentColors } from "./ConveneSegments";
import { formatConveneInboxTimestamp } from "./formatConveneTimestamp";
import { inboxTarget, type InboxFilter } from "./platformApi";

const FILTERS = {
  all: msg({ context: "Convene inbox filter, all messages" })`All`,
  unread: msg("Unread"),
  read: msg({ context: "Convene inbox filter, messages marked as read" })`Read`,
  issues: msg("Issue notifications"),
  announcements: msg({ context: "Convene inbox filter, announcements" })`Notices`,
  mentions: msg({ context: "Convene inbox filter, mentions of the current user" })`@Me`,
} as const;

const QUICK_FILTERS = ["all", "unread", "mentions", "announcements"] as const;
const OTHER_FILTERS = ["read", "issues"] as const;

const FIRST_PAGE: { page: number; through: string | null } = { page: 1, through: null };

const NOTICE_LABELS = {
  ASSIGNED: msg("Assigned to you"),
  TRANSFERRED_TO_YOU: msg("Transferred to you"),
  TRANSFERRED_AWAY: msg("Transferred from you"),
  UNASSIGNED: msg("Assignment removed"),
  ISSUE_CREATED: msg("Issue created"),
  COMMENT_CREATED: msg("New comment"),
  STATE_CHANGED: msg("Status updated"),
  MENTIONED: msg("Mentioned you"),
  maintenance: msg("Maintenance"),
  release: msg("Release notes"),
  notice: msg("Announcement"),
} as const;

export function ConveneInbox({ embeddedHeader }: { embeddedHeader?: boolean } = {}) {
  const gt = useGT();
  return (
    <PlatformGate
      workspace
      fallbackHeader={<AppBar embedded={embeddedHeader} title={gt`Messages`} />}
    >
      {(account, authorize) => (
        <InboxContent account={account} authorize={authorize} embeddedHeader={embeddedHeader} />
      )}
    </PlatformGate>
  );
}

function InboxContent(props: {
  account: SavedConveneAccount;
  authorize: () => void;
  embeddedHeader?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const navigation = useNavigation();
  const focused = useIsFocused();
  const pane = use(NativeWorkspaceTabActivityContext);
  const active = focused && (pane?.active ?? true);
  const [filter, setFilter] = useState<InboxFilter>("all");
  const [cursor, setCursor] = useState(FIRST_PAGE);
  const summary = useConveneInboxSummary();
  const count = conveneInboxBadge(summary);
  const { selectedColor, selectedTextColor } = useConveneSegmentColors();
  const [pendingWrites, setPendingWrites] = useState(0);
  const [mutationError, setMutationError] = useState<{ cause: unknown; retry: () => void } | null>(
    null,
  );
  const api = convenePlatformApi(props.account);
  const data = usePlatformData(
    JSON.stringify([filter, cursor]),
    () => api.messages(filter, cursor, summary),
    summary?.server_time ?? null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh the server summary when Messages becomes active so badge, cutoff and mark-all stay current.
  useEffect(() => {
    if (!active) return;
    void refreshConveneInboxSummary(false, props.account);
  }, [active, props.account]);
  const refreshLatest = () => {
    setCursor(FIRST_PAGE);
    const previousServerTime = summary?.server_time ?? null;
    void refreshConveneInboxSummary(true, props.account).then((result) => {
      if (!result || result.server_time === previousServerTime) void data.refresh();
    });
  };
  const markRead = (operation: () => Promise<unknown>, resetPage = false) => {
    setPendingWrites((pending) => pending + 1);
    setMutationError(null);
    const previousServerTime = summary?.server_time ?? null;
    void operation()
      .catch((cause) => {
        setMutationError({ cause, retry: () => markRead(operation, resetPage) });
      })
      .then(async () => {
        // Mark-all may have cleared only one source before the other request failed.
        if (resetPage) setCursor(FIRST_PAGE);
        const result = await refreshConveneInboxSummary(true, props.account);
        if (!result || result.server_time === previousServerTime) await data.refresh();
      })
      .finally(() => setPendingWrites((pending) => pending - 1));
  };
  const open = (message: ConveneMobileMessage) => {
    const target = inboxTarget(message, platformAccountKey(props.account));
    if (!target) return;
    navigation.dispatch(StackActions.push(target.name, target.params));
    if (message.unread) markRead(() => api.markRead(message));
  };
  const selectFilter = (item: InboxFilter) => {
    setFilter(item);
    setCursor(FIRST_PAGE);
  };
  const markAllLabel = gt`Mark all as read`;
  const markAll = () => {
    if (!summary || !count || pendingWrites > 0) return;
    confirm({
      title: gt`Mark all messages as read?`,
      cancelText: gt`Cancel`,
      confirmText: markAllLabel,
      onConfirm: () => markRead(api.startMarkAllRead(summary), true),
    });
  };
  const content = data.data;
  const extraFilter = filter === "read" || filter === "issues";
  const filters = (
    <View className="flex-row items-center gap-[6px]">
      <ConveneSegments
        options={QUICK_FILTERS.map((item) => ({
          value: item,
          label: m(FILTERS[item]),
          ...(item === "unread" && count
            ? { count, accessibilityLabel: gt`Unread messages: ${{ count }}` }
            : {}),
        }))}
        selected={extraFilter ? undefined : filter}
        onSelect={selectFilter}
      />
      <Menu
        actions={OTHER_FILTERS.map((item) => ({
          id: item,
          title: m(FILTERS[item]),
          state: filter === item ? "on" : "off",
        }))}
        onPressAction={({ nativeEvent }) => {
          if (nativeEvent.event === "read" || nativeEvent.event === "issues")
            selectFilter(nativeEvent.event);
        }}
        accessibilityLabel={extraFilter ? m(FILTERS[filter]) : gt`More message filters`}
        accessibilityRole="button"
        className="shrink"
      >
        <View className="min-h-[44px] min-w-[44px] max-w-[78px] justify-center android:min-h-[48px] android:min-w-[48px]">
          <View
            className="min-h-[32px] flex-row items-center justify-center gap-[2px] rounded-full px-[4px]"
            style={extraFilter ? { backgroundColor: selectedColor } : undefined}
          >
            {extraFilter && (
              <Text
                numberOfLines={2}
                className="shrink text-[13px] font-t3-bold"
                style={{ color: selectedTextColor }}
              >
                {m(FILTERS[filter])}
              </Text>
            )}
            <SymbolView
              name={
                extraFilter
                  ? "line.3.horizontal.decrease.circle.fill"
                  : "line.3.horizontal.decrease.circle"
              }
              size={extraFilter ? 16 : 20}
              tintColor={extraFilter ? selectedTextColor : undefined}
              tintColorClassName={extraFilter ? undefined : "accent-icon-muted"}
            />
          </View>
        </View>
      </Menu>
    </View>
  );
  return (
    <>
      <AppBar
        embedded={props.embeddedHeader}
        title={gt`Messages`}
        menus={[
          {
            title: gt`Message actions`,
            icon: "ellipsis",
            items: [
              {
                id: "mark-all-read",
                title: markAllLabel,
                icon: "checkmark",
                disabled: !count || pendingWrites > 0,
                onPress: markAll,
              },
            ],
          },
        ]}
      />
      <ScreenContent surface="screen">
        <PlatformFrame
          workspace
          compact
          filters={filters}
          loading={data.loading}
          refresh={refreshLatest}
        >
          {data.error !== undefined && (
            <PlatformError error={data.error} retry={refreshLatest} authorize={props.authorize} />
          )}
          {mutationError && (
            <PlatformError
              error={mutationError.cause}
              retry={mutationError.retry}
              authorize={props.authorize}
            />
          )}
          {content?.messages.items.length === 0 && (
            <Text className="py-3 text-foreground-muted">{gt`No messages match this filter.`}</Text>
          )}
          {content && (
            <View>
              {content.messages.items.map((message) => (
                <InboxRow
                  key={
                    message.kind === "issue"
                      ? `issue:${message.activity_id}`
                      : `announcement:${message.slug}`
                  }
                  message={message}
                  kind={m(
                    message.kind === "issue"
                      ? (NOTICE_LABELS[message.event] ?? FILTERS.issues)
                      : (NOTICE_LABELS[message.kind] ?? NOTICE_LABELS.notice),
                  )}
                  time={formatConveneInboxTimestamp(message.attention_at, locale, gt`Yesterday`)}
                  open={() => open(message)}
                  markRead={() => markRead(() => api.markRead(message))}
                />
              ))}
            </View>
          )}
          {content && content.through !== null && (
            <PlatformPager
              page={content.messages.page}
              pages={content.messages.total_pages}
              onPage={(page) => setCursor({ page, through: content.through })}
            />
          )}
        </PlatformFrame>
      </ScreenContent>
    </>
  );
}

function InboxRow(props: {
  message: ConveneMobileMessage;
  kind: string;
  time: string;
  open: () => void;
  markRead: () => void;
}) {
  const gt = useGT();
  const { message, kind, time, open, markRead } = props;
  const readLabel = gt`Mark as read`;
  const issue = message.kind === "issue" ? message : null;
  const comment = issue ? parseConveneMobileIssueUri(issue.resource_uri)?.comment : null;
  const actor = issue?.actor_name;
  const row = (
    <Pressable
      accessibilityRole="button"
      accessibilityHint={message.unread ? gt`Unread` : undefined}
      accessibilityActions={message.unread ? [{ name: "markRead", label: readLabel }] : undefined}
      onAccessibilityAction={({ nativeEvent }) => {
        if (message.unread && nativeEvent.actionName === "markRead") markRead();
      }}
      onPress={open}
      className="min-h-[68px] justify-center gap-1 border-b border-border-subtle bg-screen py-2 active:bg-subtle"
    >
      <View className="flex-row items-center gap-2">
        <Text
          numberOfLines={1}
          className={
            message.unread
              ? "min-w-0 flex-1 font-t3-semibold text-[16px] text-foreground"
              : "min-w-0 flex-1 text-[16px] text-foreground"
          }
        >
          {issue ? `#${issue.number} ` : ""}
          {message.title}
        </Text>
        <View className="flex-row items-center gap-[5px]">
          {message.unread && <View className="size-[6px] rounded-full bg-primary" />}
          <Text numberOfLines={1} className="text-[13px] text-foreground-muted">
            {time}
          </Text>
        </View>
      </View>
      <View className="flex-row items-center">
        <Text numberOfLines={1} className="shrink text-[13px] text-foreground-muted">
          {actor ? `${kind} · ${actor}` : kind}
        </Text>
        {comment != null && (
          <Text numberOfLines={1} className="text-[13px] text-foreground-muted">
            {" · "}
            {gt`Comment ${{ number: comment }}`}
          </Text>
        )}
      </View>
    </Pressable>
  );
  if (!message.unread) return row;
  return (
    <ReanimatedSwipeable
      failOffsetY={[-12, 12]}
      overshootRight={false}
      renderRightActions={(_progress, _translation, actions) => (
        <Pressable
          accessible={false}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          onPress={() => {
            actions.close();
            markRead();
          }}
          className="min-w-24 items-center justify-center bg-primary px-3"
        >
          <Text className="text-sm font-t3-medium text-primary-foreground">{readLabel}</Text>
        </Pressable>
      )}
    >
      <Menu
        shouldOpenOnLongPress
        actions={[{ id: "mark-read", title: readLabel }]}
        onPressAction={markRead}
      >
        {row}
      </Menu>
    </ReanimatedSwipeable>
  );
}
