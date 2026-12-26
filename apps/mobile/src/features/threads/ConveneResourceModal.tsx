import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  conveneResourceTransportFailure,
  createConveneResourceReader,
  isConveneResourceLink,
  type ConveneResourceReaderState,
} from "@t3tools/client-runtime/convene-resource-reader";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useState } from "react";
import { Linking, Modal, Pressable, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { useGT } from "gt-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Menu } from "../../components/ui/Menu";
import { SymbolView } from "../../components/ui/AppSymbol";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useTranslate } from "../../i18n";
import {
  SelectableMarkdownText,
  type NativeMarkdownTextStyle,
} from "../../native/SelectableMarkdownText";
import { conveneEnvironment } from "../../state/convene";
import { useAtomCommand } from "../../state/use-atom-command";

function ResourceDetail(props: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  uri: string;
  textStyle: NativeMarkdownTextStyle;
  onNavigate: (uri: string) => void;
  onClose: () => void;
}) {
  const t = useTranslate();
  const gt = useGT();
  const permitted = useAtomValue(
    conveneEnvironment.readResource.permissionAtom(props.environmentId),
  );
  const connection = useAtomValue(
    conveneEnvironment.status({ environmentId: props.environmentId, input: {} }),
  );
  const phase = AsyncResult.isSuccess(connection) ? connection.value.phase : undefined;
  const changes = useAtomValue(
    conveneEnvironment.resourceChanges({
      environmentId: props.environmentId,
      input: { threadId: props.threadId },
    }),
  );
  const revision = AsyncResult.isSuccess(changes) ? changes.value : 0;
  const command = useAtomCommand(conveneEnvironment.readResource, { reportFailure: false });
  const [state, setState] = useState<ConveneResourceReaderState>({
    uri: props.uri,
    pending: true,
    needsRefresh: false,
    result: null,
  });
  const [reader] = useState(() =>
    createConveneResourceReader(async (uri, page) => {
      const response = await command({
        environmentId: props.environmentId,
        input: { threadId: props.threadId, uri, page },
      });
      return response._tag === "Success"
        ? response.value
        : conveneResourceTransportFailure(uri, squashAtomCommandFailure(response));
    }, setState),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- URI and permission pushes invalidate remote reads; cleanup rejects late responses.
  useEffect(() => {
    if (permitted && phase !== "offline" && phase !== "unpaired") void reader.load(props.uri);
    return reader.clear;
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Permission notifications invalidate the resource even when its URI is unchanged.
  }, [reader, props.uri, permitted, phase, revision]);
  const result = !permitted
    ? { status: "unauthorized" as const, resource_uri: props.uri }
    : phase === "offline" || phase === "unpaired"
      ? { status: "disconnected" as const, resource_uri: props.uri }
      : state.uri === props.uri
        ? state.result
        : null;
  const ready = result?.status === "ready" && "issue" in result ? result : null;
  const markdown = (body: string) => (
    <SelectableMarkdownText
      markdown={body}
      textStyle={props.textStyle}
      onLinkPress={(href) => {
        if (isConveneResourceLink(href)) props.onNavigate(href);
        else if (/^https?:\/\//.test(href)) void Linking.openURL(href);
      }}
    />
  );
  const focusedComment = ready?.comments.find(
    (comment) => comment.number === ready.focused_comment_number,
  );
  const commentRow = (comment: NonNullable<typeof ready>["comments"][number], focused = false) => (
    <View
      key={comment.number}
      className={
        focused
          ? "gap-1 rounded-xl bg-adaptive-blue-50-blue-400-a14 px-[16px] pb-3"
          : "gap-1 border-t border-border-subtle pb-2"
      }
    >
      {focused && (
        <View
          pointerEvents="none"
          className="absolute bottom-3 left-0 top-3 w-[3px] rounded-full bg-primary"
        />
      )}
      <Pressable
        accessibilityRole="button"
        className="min-h-[44px] min-w-[44px] justify-center self-start active:opacity-70 android:min-h-[48px] android:min-w-[48px]"
        onPress={() => props.onNavigate(comment.resource_uri)}
      >
        <Text className="text-[15px] font-t3-semibold text-primary-text">
          {focused
            ? gt`Linked comment ${{ number: comment.number }}`
            : t("convene.resource.comment", { number: comment.number })}
        </Text>
      </Pressable>
      {comment.is_deleted ? (
        <Text className="text-foreground-muted">{t("convene.resource.deleted")}</Text>
      ) : (
        markdown(comment.body ?? "")
      )}
    </View>
  );

  return (
    <>
      <View className="flex-row items-center gap-2 border-b border-border-subtle bg-header px-[16px]">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("convene.resource.back")}
          onPress={props.onClose}
          className="size-[44px] items-center justify-center active:opacity-70 android:size-[48px]"
        >
          <SymbolView name="xmark" size={20} tintColorClassName="accent-header-foreground" />
        </Pressable>
        <Text
          numberOfLines={1}
          accessibilityRole="header"
          className="min-w-0 flex-1 text-[18px] font-t3-bold text-header-foreground"
        >
          {t("convene.resource.title")}
        </Text>
        <Menu
          accessibilityRole="button"
          accessibilityLabel={gt`More actions`}
          actions={[
            { id: "copy", title: t("convene.resource.copyLink") },
            {
              id: "refresh",
              title: t("convene.resource.refresh"),
              attributes: { disabled: state.pending },
            },
            ...(ready ? [{ id: "platform", title: t("convene.resource.openPlatform") }] : []),
          ]}
          onPressAction={({ nativeEvent }) => {
            switch (nativeEvent.event) {
              case "copy":
                void Clipboard.setStringAsync(ready?.resource_uri ?? props.uri);
                break;
              case "refresh":
                void reader.load(props.uri);
                break;
              case "platform":
                if (ready) void Linking.openURL(ready.web_url);
                break;
            }
          }}
        >
          <View className="size-[44px] items-center justify-center android:size-[48px]">
            <SymbolView name="ellipsis" size={20} tintColorClassName="accent-header-foreground" />
          </View>
        </Menu>
      </View>
      <NativeScrollView
        key={props.uri}
        className="flex-1"
        contentInsetAdjustmentBehavior="never"
        contentContainerClassName="mx-auto w-full max-w-[760px] gap-3 px-[16px] pb-5 pt-3"
      >
        {state.pending && permitted && <Text>{t("convene.resource.loading")}</Text>}
        {result?.status === "ready" && "document" in result && (
          <Text accessibilityRole="alert">{t("convene.resource.unsupported")}</Text>
        )}
        {result && result.status !== "ready" && (
          <Text accessibilityRole="alert">{t(`convene.resource.${result.status}`)}</Text>
        )}
        {ready && (
          <>
            <View className="flex-row flex-wrap items-baseline gap-x-3 gap-y-1">
              <Text
                accessibilityRole="header"
                className="min-w-0 shrink text-[18px] font-t3-bold text-foreground"
              >
                #{ready.issue.number} {ready.issue.title}
              </Text>
              <Text className="text-[13px] text-foreground-muted">
                {t(
                  ready.issue.state === "OPEN"
                    ? "convene.resource.issueStateOpen"
                    : "convene.resource.issueStateClosed",
                )}
              </Text>
            </View>
            {focusedComment && commentRow(focusedComment, true)}
            {ready.focused_comment_number !== null && (
              <Button
                label={t("convene.resource.viewIssue")}
                tone="text"
                onPress={() => props.onNavigate(ready.issue.resource_uri)}
              />
            )}
            {ready.issue.body !== undefined && markdown(ready.issue.body)}
            {ready.comments
              .filter((comment) => comment.number !== ready.focused_comment_number)
              .map((comment) => commentRow(comment))}
            {ready.focused_comment_number === null &&
              ready.page * ready.page_size < ready.total && (
                <Button
                  label={t("convene.resource.moreComments")}
                  onPress={() => void reader.load(props.uri, ready.page + 1)}
                />
              )}
          </>
        )}
      </NativeScrollView>
    </>
  );
}

export function ConveneResourceModal(props: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  uri: string | null;
  textStyle: NativeMarkdownTextStyle;
  onNavigate: (uri: string) => void;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  return (
    <Modal
      visible={props.uri !== null}
      onRequestClose={props.onClose}
      animationType="slide"
      statusBarTranslucent
      navigationBarTranslucent
    >
      <View
        className="flex-1 bg-screen"
        style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}
      >
        {props.uri !== null && (
          <ResourceDetail
            key={`${props.environmentId}:${props.threadId}`}
            {...props}
            uri={props.uri}
          />
        )}
      </View>
    </Modal>
  );
}
