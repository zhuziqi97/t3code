import { useAtomValue } from "@effect/atom-react";
import {
  deriveThreadContextWindowSnapshot,
  formatContextWindowPercentage,
  formatContextWindowTokens,
} from "@t3tools/client-runtime/contextWindow";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { Pressable } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { useTranslate } from "../../i18n";
import { mobilePreferencesAtom } from "../../state/preferences";
import { useQuietThreadStructure } from "../../state/use-thread-detail";

export function ThreadContextWindowMeter(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const t = useTranslate();
  const thread = useQuietThreadStructure(props);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const usage = deriveThreadContextWindowSnapshot(thread?.projection);
  if (
    !usage ||
    !AsyncResult.isSuccess(preferences) ||
    preferences.value.contextWindowMeterEnabled === false
  ) {
    return null;
  }
  const used = formatContextWindowTokens(usage.usedTokens);
  const percent = formatContextWindowPercentage(usage.usedPercentage);
  const summary =
    usage.maxTokens == null || percent === null
      ? t("chat.context.tokens", { tokens: used })
      : t("chat.context.summary", {
          used,
          limit: formatContextWindowTokens(usage.maxTokens),
          percent,
        });
  const details = [
    summary,
    ...(usage.totalProcessedTokens != null
      ? [`${t("chat.context.processed")}: ${formatContextWindowTokens(usage.totalProcessedTokens)}`]
      : []),
    ...(usage.cost != null
      ? [`${t("chat.context.cost")}: ${usage.cost.currency} ${usage.cost.amount}`]
      : []),
  ].join("\n");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("chat.context.window")}
      onPress={() => Dialog.alert(t("chat.context.window"), details)}
      className="self-end px-2 py-1"
    >
      <Text className="text-xs tabular-nums text-foreground-muted">{summary}</Text>
    </Pressable>
  );
}
