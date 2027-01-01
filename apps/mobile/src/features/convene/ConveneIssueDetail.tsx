import {
  parseConveneMobileIssueUri,
  type ConveneMobileComment,
  type ConveneMobileIssue,
} from "@t3tools/contracts/conveneMobile";
import { StackActions, useNavigation, useIsFocused } from "@react-navigation/native";
import { Image } from "expo-image";
import { msg, useGT, useMessages } from "gt-react-native";
import { useEffect, useId, useState, type ReactNode } from "react";
import { Linking, Pressable, View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { useAppActive } from "../../lib/appState";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Menu } from "../../components/ui/Menu";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { readConveneMention } from "../connection/conveneAccount";
import type { SavedConveneAccount } from "../connection/conveneAccountStorage";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import {
  convenePlatformApi,
  PlatformError,
  PlatformFrame,
  PlatformGate,
  PlatformPager,
  platformAccountKey,
  usePlatformData,
} from "./PlatformScreen";
import { ConveneSegments } from "./ConveneSegments";
import { ConveneIssueHeader } from "./ConveneIssueHeader";
import { formatConveneTimestamp } from "./formatConveneTimestamp";
import { ConveneWorkflowStatus } from "./ConveneWorkflowStatus";
import { ConveneSheet } from "./ConveneSheet";

export type ConveneIssueDetailParams = {
  resourceUri: string;
  accountKey: string;
  mentionActivityId?: string;
};

function useReadMention(
  account: SavedConveneAccount,
  link: ConveneIssueDetailParams,
  resolvedUri: string | undefined,
) {
  const focused = useIsFocused();
  const active = useAppActive();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Acknowledge the external inbox only after the requested content is displayed on the focused screen.
  useEffect(() => {
    if (!focused || !active || !link.mentionActivityId || !resolvedUri) return;
    void readConveneMention(
      account,
      link,
      resolvedUri,
      convenePlatformApi(account).markIssueRead,
    ).catch(() => console.warn("Could not mark the Convene mention as read."));
  }, [account, active, focused, link, resolvedUri]);
}

const ACTIONS = {
  ISSUE_CREATED: msg("Issue created"),
  CONTENT_UPDATED: msg("Issue body updated"),
  COMMENT_CREATED: msg("New comment"),
  COMMENT_UPDATED: msg("Comment edited"),
  COMMENT_DELETED: msg("Comment deleted"),
  STATE_CHANGED: msg("Status updated"),
  LABELS_CHANGED: msg("Labels updated"),
  ASSIGNEE_CHANGED: msg("Assignment updated"),
} as const;

const PANELS = {
  comments: msg("Comments"),
  activities: msg("Activity"),
  history: msg("History"),
} as const;

type Panel = keyof typeof PANELS;

export function ConveneIssueDetail(props: { route: { params: ConveneIssueDetailParams } }) {
  const gt = useGT();
  const navigation = useNavigation();
  const { resourceUri, accountKey } = props.route.params;
  const target = parseConveneMobileIssueUri(resourceUri);
  return (
    <>
      <ConveneIssueHeader onBack={() => navigation.goBack()} />
      <PlatformGate requiredAccountKey={accountKey}>
        {(account, authorize) =>
          target ? (
            <IssueContent
              key={resourceUri}
              link={props.route.params}
              account={account}
              target={target}
              authorize={authorize}
            />
          ) : (
            <PlatformFrame>
              <Text accessibilityRole="alert">{gt`This Convene issue link is invalid.`}</Text>
            </PlatformFrame>
          )
        }
      </PlatformGate>
    </>
  );
}

function IssueContent(props: {
  link: ConveneIssueDetailParams;
  account: SavedConveneAccount;
  target: NonNullable<ReturnType<typeof parseConveneMobileIssueUri>>;
  authorize: () => void;
}) {
  const locale = useFormattingLocale();
  const api = convenePlatformApi(props.account);
  const { issue: locator, comment } = props.target;
  const issue = usePlatformData(JSON.stringify(locator), () => api.issue(locator));
  useReadMention(
    props.account,
    props.link,
    comment === null && !issue.loading && issue.error === undefined
      ? issue.data?.resource_uri
      : undefined,
  );
  return (
    <PlatformFrame compact loading={issue.loading} refresh={() => void issue.refresh()}>
      {issue.error !== undefined && (
        <PlatformError
          error={issue.error}
          retry={() => void issue.refresh()}
          authorize={props.authorize}
        />
      )}
      {issue.data && (
        <>
          <View className="gap-1">
            <View className="flex-row items-start gap-2">
              <Text
                accessibilityRole="header"
                className="min-w-0 flex-1 font-t3-bold text-xl text-foreground"
              >
                {issue.data.title}
              </Text>
              <View className="pt-1">
                <ConveneWorkflowStatus status={issue.data.workflow_status} />
              </View>
            </View>
            <View className="flex-row flex-wrap items-center gap-x-2">
              <Text className="text-sm text-foreground-muted">#{issue.data.number}</Text>
              <Text className="text-sm text-foreground-muted">
                {formatConveneTimestamp(issue.data.created_at, locale)}
              </Text>
            </View>
            <Text className="text-sm text-foreground-muted">{issue.data.module_path}</Text>
          </View>
          <Discussion
            key={issue.data.id}
            link={props.link}
            account={props.account}
            api={api}
            issue={issue.data}
            target={props.target}
            focusNumber={comment}
            authorize={props.authorize}
          />
        </>
      )}
    </PlatformFrame>
  );
}

function Discussion(props: {
  link: ConveneIssueDetailParams;
  account: SavedConveneAccount;
  api: ReturnType<typeof convenePlatformApi>;
  issue: ConveneMobileIssue;
  target: NonNullable<ReturnType<typeof parseConveneMobileIssueUri>>;
  focusNumber: number | null;
  authorize: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [panel, setPanel] = useState<Panel>("comments");
  const [commentHistory, setCommentHistory] = useState<ConveneMobileComment | null>(null);
  const discussionProps = { ...props, showHistory: setCommentHistory };
  return (
    <View className="gap-3 pt-1">
      {panel === "comments" && props.focusNumber !== null && (
        <FocusedComment
          locator={props.target.issue}
          number={props.focusNumber}
          {...discussionProps}
        />
      )}
      <CollapsibleIssueBody account={props.account} body={props.issue.body} />
      <View className="flex-row">
        <ConveneSegments
          options={(Object.keys(PANELS) as Panel[]).map((item) => ({
            value: item,
            label: m(PANELS[item]),
          }))}
          selected={panel}
          onSelect={setPanel}
        />
      </View>
      {panel === "comments" ? (
        <Comments {...discussionProps} />
      ) : panel === "activities" ? (
        <Activity {...discussionProps} />
      ) : (
        <History {...discussionProps} comment={null} />
      )}
      {commentHistory && (
        <ConveneSheet
          title={gt`History for comment ${{ number: commentHistory.number }}`}
          onClose={() => setCommentHistory(null)}
        >
          <SheetScrollView contentContainerClassName="px-4">
            <View className="mx-auto w-full max-w-[680px]">
              <History {...discussionProps} comment={commentHistory} />
            </View>
          </SheetScrollView>
        </ConveneSheet>
      )}
    </View>
  );
}

type DiscussionData = {
  readonly account: SavedConveneAccount;
  readonly api: ReturnType<typeof convenePlatformApi>;
  readonly issue: ConveneMobileIssue;
  readonly authorize: () => void;
  readonly focusNumber: number | null;
  readonly showHistory: (comment: ConveneMobileComment) => void;
};

function FocusedComment(
  props: DiscussionData & {
    link: ConveneIssueDetailParams;
    locator: NonNullable<ReturnType<typeof parseConveneMobileIssueUri>>["issue"];
    number: number;
  },
) {
  const gt = useGT();
  const result = usePlatformData(String(props.number), () =>
    props.api.comment(props.locator, props.number),
  );
  useReadMention(
    props.account,
    props.link,
    !result.loading && result.error === undefined && !result.data?.is_deleted
      ? result.data?.resource_uri
      : undefined,
  );
  return (
    <View className="rounded-xl bg-adaptive-blue-50-blue-400-a14 px-4 py-1">
      <View
        pointerEvents="none"
        className="absolute bottom-3 left-0 top-3 w-[3px] rounded-full bg-primary"
      />
      {!result.data && (
        <Text accessibilityRole="header" className="py-2 font-t3-semibold text-foreground">
          {gt`Linked comment ${{ number: props.number }}`}
        </Text>
      )}
      {result.error !== undefined && (
        <PlatformError
          error={result.error}
          retry={() => void result.refresh()}
          authorize={props.authorize}
        />
      )}
      {result.data && (
        <Comment
          account={props.account}
          comment={result.data}
          showHistory={props.showHistory}
          linked
        />
      )}
    </View>
  );
}

function Comments(props: DiscussionData) {
  return (
    <DiscussionPage
      load={(page) => props.api.comments(props.issue.id, page)}
      authorize={props.authorize}
      render={(item) =>
        item.number === props.focusNumber ? null : (
          <Comment
            key={item.id}
            account={props.account}
            comment={item}
            showHistory={props.showHistory}
          />
        )
      }
    />
  );
}

function Comment(props: {
  account: SavedConveneAccount;
  comment: ConveneMobileComment;
  showHistory: (comment: ConveneMobileComment) => void;
  linked?: boolean;
}) {
  const gt = useGT();
  const { account, comment } = props;
  const locale = useFormattingLocale();
  const history = gt`Comment history`;
  return (
    <View className={props.linked ? "pb-2" : "border-b border-border pb-2"}>
      <View className="min-h-10 flex-row items-center gap-2">
        <Text accessibilityRole="header" className="font-t3-semibold text-foreground">
          {props.linked
            ? gt`Linked comment ${{ number: comment.number }}`
            : gt`Comment ${{ number: comment.number }}`}
        </Text>
        <Text className="min-w-0 flex-1 text-sm text-foreground-muted" numberOfLines={1}>
          {formatConveneTimestamp(comment.created_at, locale)}
        </Text>
        {!comment.is_deleted && (
          <Menu
            accessibilityRole="button"
            accessibilityLabel={gt`More for comment ${{ number: comment.number }}`}
            actions={[{ id: "history", title: history }]}
            onPressAction={() => props.showHistory(comment)}
          >
            <View className="size-[44px] items-center justify-center android:size-[48px]">
              <SymbolView name="ellipsis" size={18} tintColorClassName="accent-icon-muted" />
            </View>
          </Menu>
        )}
      </View>
      {comment.is_deleted ? (
        <Text className="text-foreground-muted">{gt`This comment was deleted.`}</Text>
      ) : (
        <ConveneBody account={account} body={comment.body ?? ""} />
      )}
    </View>
  );
}

function Activity(props: DiscussionData) {
  const locale = useFormattingLocale();
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  return (
    <DiscussionPage
      load={(page) => props.api.activities(props.issue.id, page)}
      authorize={props.authorize}
      render={(item) => (
        <View key={item.id} className="gap-1 border-t border-border py-3">
          <Text className="font-t3-semibold text-foreground">
            {m(ACTIONS[item.kind] ?? PANELS.activities)}
          </Text>
          <Text className="text-sm text-foreground-muted">
            {formatConveneTimestamp(item.created_at, locale)}
          </Text>
          {item.comment_resource_uri && item.comment_number && (
            <Button
              label={gt`Open comment ${{ number: item.comment_number }}`}
              tone="text"
              onPress={() => {
                if (item.comment_resource_uri)
                  navigation.dispatch(
                    StackActions.push("ConveneIssue", {
                      resourceUri: item.comment_resource_uri,
                      accountKey: platformAccountKey(props.account),
                    }),
                  );
              }}
            />
          )}
        </View>
      )}
    />
  );
}

function History(props: DiscussionData & { comment: ConveneMobileComment | null }) {
  const locale = useFormattingLocale();
  return (
    <DiscussionPage
      load={(page) =>
        props.api.history(
          props.comment ? { comment_id: props.comment.id } : { issue_id: props.issue.id },
          page,
        )
      }
      authorize={props.authorize}
      render={(item) => (
        <View key={item.id} className="gap-2 border-t border-border py-3">
          {item.title && <Text className="font-t3-semibold text-foreground">{item.title}</Text>}
          <Text className="text-sm text-foreground-muted">
            {formatConveneTimestamp(item.created_at, locale)}
          </Text>
          <ConveneBody account={props.account} body={item.body} />
        </View>
      )}
    />
  );
}

function DiscussionPage<T>(props: {
  load: (page: number) => Promise<{ items: readonly T[]; page: number; total_pages: number }>;
  render: (item: T) => ReactNode;
  authorize: () => void;
}) {
  const gt = useGT();
  const [page, setPage] = useState(1);
  const data = usePlatformData(String(page), () => props.load(page));
  return (
    <>
      {data.error !== undefined && (
        <PlatformError
          error={data.error}
          retry={() => void data.refresh()}
          authorize={props.authorize}
        />
      )}
      {data.data?.items.length === 0 && (
        <Text className="text-foreground-muted">{gt`Nothing here yet.`}</Text>
      )}
      {data.data?.items.map(props.render)}
      {data.data && (
        <PlatformPager page={data.data.page} pages={data.data.total_pages} onPage={setPage} />
      )}
    </>
  );
}

const BODY_PREVIEW_HEIGHT = 144;

function CollapsibleIssueBody(props: { account: SavedConveneAccount; body: string }) {
  const gt = useGT();
  const { colors } = useControlTheme();
  const fade = `convene-body-fade-${useId().replaceAll(":", "")}`;
  const [expanded, setExpanded] = useState(false);
  const [measurement, setMeasurement] = useState<{
    body: string;
    width: number;
    height: number;
  } | null>(null);
  if (!props.body) return null;
  const natural = measurement?.body === props.body ? measurement : null;
  const canCollapse = natural !== null && natural.height > BODY_PREVIEW_HEIGHT;
  const collapsed = canCollapse && !expanded;
  return (
    <>
      <View
        style={collapsed ? { height: BODY_PREVIEW_HEIGHT, overflow: "hidden" } : undefined}
        accessibilityElementsHidden={collapsed}
        importantForAccessibility={collapsed ? "no-hide-descendants" : "auto"}
      >
        <View
          className="shrink-0"
          style={collapsed ? { minHeight: natural.height } : undefined}
          onLayout={({ nativeEvent: { layout } }) => {
            // Yoga constrains intrinsic measurement once the preview is clipped.
            if (collapsed) {
              if (layout.width !== natural.width) setMeasurement(null);
            } else if (natural?.width !== layout.width || natural?.height !== layout.height) {
              setMeasurement({ body: props.body, width: layout.width, height: layout.height });
            }
          }}
        >
          <ConveneBody {...props} />
        </View>
        {collapsed && (
          <View pointerEvents="none" className="absolute inset-x-0 bottom-0 h-[24px]">
            <Svg width="100%" height="100%">
              <Defs>
                <LinearGradient id={fade} x1="0%" x2="0%" y1="0%" y2="100%">
                  <Stop offset={0} stopColor={colors["--color-screen"]} stopOpacity={0} />
                  <Stop offset={1} stopColor={colors["--color-screen"]} stopOpacity={1} />
                </LinearGradient>
              </Defs>
              <Rect width="100%" height="100%" fill={`url(#${fade})`} />
            </Svg>
          </View>
        )}
      </View>
      {canCollapse && (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded(!expanded)}
          className="min-h-[44px] min-w-[44px] justify-center self-start active:opacity-70 android:min-h-[48px]"
        >
          <Text className="text-sm font-t3-medium text-primary-text">
            {expanded ? gt`Show less` : gt`Show full issue body`}
          </Text>
        </Pressable>
      )}
    </>
  );
}

const ASSET_URI = /^convene:\/\/assets\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

const ASSET_PATH = "/api/v1/document-assets/raw?token=";

export function ConveneBody(props: { account: SavedConveneAccount; body: string }) {
  const navigation = useNavigation();
  const { colors } = useControlTheme();
  const { appearance, fontFamilies, monoFontFamily } = useAppearancePreferences();
  const [linkedAsset, setLinkedAsset] = useState<string | null>(null);
  if (!props.body) return null;
  return (
    <View className="gap-2">
      <SelectableMarkdownText
        markdown={props.body}
        textStyle={{
          color: colors["--color-foreground"],
          strongColor: colors["--color-foreground"],
          mutedColor: colors["--color-foreground-muted"],
          linkColor: colors["--color-primary"],
          inlineCodeColor: colors["--color-md-code-text"],
          codeColor: colors["--color-md-code-text"],
          codeBackgroundColor: colors["--color-md-code-bg"],
          codeBlockBackgroundColor: colors["--color-md-code-bg"],
          fileTextColor: colors["--color-foreground"],
          quoteMarkerColor: colors["--color-md-blockquote-border"],
          dividerColor: colors["--color-border"],
          fontSize: appearance.baseFontSize,
          lineHeight: Math.round(appearance.baseFontSize * 1.5),
          fontFamily: fontFamilies.regular,
          headingFontFamily: fontFamilies.bold,
          boldFontFamily: fontFamilies.bold,
          monoFontFamily,
        }}
        onLinkPress={(href) => {
          const asset = ASSET_URI.exec(href)?.[1];
          if (asset) {
            setLinkedAsset(asset);
          } else if (parseConveneMobileIssueUri(href)) {
            navigation.dispatch(
              StackActions.push("ConveneIssue", {
                resourceUri: href,
                accountKey: platformAccountKey(props.account),
              }),
            );
          } else if (/^https?:\/\//i.test(href)) {
            void Linking.openURL(href);
          }
        }}
        resolveImageSource={async (image) => {
          const asset = ASSET_URI.exec(image.href)?.[1];
          if (image.href.startsWith("/announcements/images/"))
            return { uri: props.account.base + image.href };
          if (!asset) return null;
          const signed = await convenePlatformApi(props.account).image(asset);
          return signed.url.startsWith(ASSET_PATH)
            ? { uri: props.account.base + signed.url }
            : null;
        }}
        renderImage={(image) => {
          const asset = ASSET_URI.exec(image.href)?.[1];
          if (image.href.startsWith("/announcements/images/"))
            return <AnnouncementImage uri={props.account.base + image.href} alt={image.alt} />;
          return asset ? (
            <IssueImage account={props.account} asset={asset} alt={image.alt} />
          ) : null;
        }}
      />
      {linkedAsset && (
        <IssueImage key={linkedAsset} account={props.account} asset={linkedAsset} alt={null} />
      )}
    </View>
  );
}

function IssueImage(props: { account: SavedConveneAccount; asset: string; alt: string | null }) {
  const gt = useGT();
  const result = usePlatformData(props.asset, () =>
    convenePlatformApi(props.account).image(props.asset),
  );
  const image = result.data;
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (result.loading && !image) return <Text>{gt`Loading image…`}</Text>;
  if (!image || !image.url.startsWith(ASSET_PATH) || failedUrl === image.url)
    return <Button label={gt`Retry image`} onPress={() => void result.refresh()} tone="text" />;
  return (
    <Image
      accessibilityLabel={props.alt ?? gt`Issue attachment`}
      accessible
      cachePolicy="none"
      className="w-full rounded-lg"
      style={{
        aspectRatio: (image.width ?? 4) / (image.height ?? 3),
        maxHeight: 420,
      }}
      contentFit="contain"
      source={props.account.base + image.url}
      onError={() => setFailedUrl(image.url)}
    />
  );
}

function AnnouncementImage({ uri, alt }: { uri: string; alt: string | null }) {
  const [ratio, setRatio] = useState(4 / 3);
  return (
    <Image
      source={uri}
      accessibilityLabel={alt ?? undefined}
      className="w-full rounded-lg"
      style={{ aspectRatio: ratio }}
      contentFit="contain"
      onLoad={({ source }) => {
        if (source.height > 0) setRatio(source.width / source.height);
      }}
    />
  );
}
