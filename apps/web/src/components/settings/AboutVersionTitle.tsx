import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { msg, useGT, useMessages } from "gt-react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { InlineButton } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  APP_VERSION,
  UPSTREAM_VERSION,
  CONVENE_BUILD_ID,
  CONVENE_SOURCE_COMMIT,
} from "../../branding";
import { useTranslate } from "../../i18n";

export function AboutVersionTitle() {
  const t = useTranslate();
  const gt = useGT();
  const messages = useMessages();
  const { copyToClipboard } = useCopyToClipboard<void>({
    target: {
      target: "version",
      unavailableMessage: msg("Clipboard API is unavailable while copying version."),
      failureMessage: msg("Failed to copy version to the clipboard."),
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not copy version`,
          description: thrownErrorMessage(error, messages),
        }),
      );
    },
  });
  return (
    <span className="inline-flex flex-wrap items-baseline gap-2">
      <span>{t("about.version")}</span>
      <code className="text-2xs font-medium">
        <SharedTooltipTrigger
          render={
            <InlineButton
              tone="muted"
              aria-label={t("about.copyVersionValue", { version: APP_VERSION })}
              onClick={() => copyToClipboard(APP_VERSION, undefined)}
            >
              {APP_VERSION}
            </InlineButton>
          }
          label={t("about.copyVersion")}
        />
      </code>
      <span className="text-2xs text-muted-foreground">
        {t("convene.about.upstream", {
          version: UPSTREAM_VERSION,
          defaultValue: "Upstream base {{version}}",
        })}
      </span>
      {CONVENE_BUILD_ID ? (
        <span className="text-2xs text-muted-foreground">
          {t("convene.about.build", {
            buildId: CONVENE_BUILD_ID,
            defaultValue: "Build {{buildId}}",
          })}
        </span>
      ) : null}
      {CONVENE_SOURCE_COMMIT ? (
        <span className="break-all text-2xs text-muted-foreground">
          {t("convene.about.sourceCommit", {
            commit: CONVENE_SOURCE_COMMIT,
            defaultValue: "Source {{commit}}",
          })}
        </span>
      ) : null}
    </span>
  );
}
