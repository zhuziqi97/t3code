import { type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { pendingDraftWork } from "./pendingDraftWork";
import { countPreparingComposerImages } from "./preparingComposerImages";
import { cn, randomUUID } from "~/lib/utils";
import { isElementOfAnyWindow, useOwnerWindow } from "~/lib/ownerWindow";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { environmentCatalog } from "../../connection/catalog";
import { useAtomValue } from "@effect/atom-react";
import {
  ComposerPredictionController,
  type PredictionView,
  threadPredictionContext,
} from "@t3tools/client-runtime/composer-prediction";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { useNavigate } from "@tanstack/react-router";
import { XIcon } from "lucide-react";

import { useEffect, useEffectEvent, useLayoutEffect, useState, useSyncExternalStore } from "react";
import {
  composerDraftHasUserContent,
  composerTargetKey,
  type DraftId,
  useComposerDraftStore,
} from "../../composerDraftStore";
import {
  getClientSettings,
  isClientSettingsHydrated,
  subscribeClientSettings,
  subscribeClientSettingsHydration,
} from "../../hooks/useSettings";
import { useTranslate } from "../../i18n";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readThreadShell } from "../../state/entities";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";

const PREDICTION_NOTICE_AUTO_DISMISS_MS = 3500;

export function useComposerPrediction(props: {
  readonly threadRef: ScopedThreadRef;
  readonly draftTarget: ScopedThreadRef | DraftId;
  readonly selectedInstanceId: ProviderInstanceId;
  readonly codex: boolean;
  readonly blocked: boolean;
}) {
  const commands = serverEnvironment.composer;
  const { environmentId, threadId } = props.threadRef;
  const permitted = useAtomValue(
    commands.requestPrediction.permissionAtom(props.threadRef.environmentId),
  );
  const draftKey = composerTargetKey(props.draftTarget);
  const isDraftEmpty = () => {
    const draft = useComposerDraftStore.getState().getComposerDraft(props.draftTarget);
    return !composerDraftHasUserContent(draft) && (draft?.prompt.length ?? 0) === 0;
  };
  const readDraftRevision = () =>
    useComposerDraftStore.getState().getComposerDraftRevision(props.draftTarget) +
    pendingDraftWork.revision(draftKey);
  const read = () => {
    const store = useComposerDraftStore.getState();
    const draft = store.getComposerDraft(props.draftTarget);
    const connection = appAtomRegistry.get(
      environmentCatalog.stateAtom(props.threadRef.environmentId),
    );
    return threadPredictionContext(readThreadShell(props.threadRef), {
      mode: isClientSettingsHydrated() ? getClientSettings().codexNativePredictions : "off",
      connectionGeneration: AsyncResult.isSuccess(connection) ? connection.value.generation : 0,
      connected:
        appAtomRegistry.get(
          environmentPresentations.presentationAtom(props.threadRef.environmentId),
        )?.connection.phase === "connected",
      permitted: appAtomRegistry.get(
        commands.requestPrediction.permissionAtom(props.threadRef.environmentId),
      ),
      selectedInstanceId: draft?.activeProvider ?? props.selectedInstanceId,
      codex: props.codex,
      blocked:
        props.blocked ||
        pendingDraftWork.has(draftKey) ||
        countPreparingComposerImages(draftKey) > 0,
      draftEmpty: isDraftEmpty(),
      draftRevision: readDraftRevision(),
    });
  };
  const createController = () =>
    new ComposerPredictionController({
      read: () => null,
      requestId: randomUUID,
      request: async (target) => {
        const result = await runAtomCommand(appAtomRegistry, commands.requestPrediction, target, {
          reportFailure: false,
        });
        return result._tag === "Success" ? result.value : null;
      },
      cancel: async (target) => {
        const result = await runAtomCommand(appAtomRegistry, commands.cancelPrediction, target, {
          reportFailure: false,
        });
        if (result._tag !== "Success") throw new Error("Prediction cancellation failed");
      },
    });
  const [state, setState] = useState(() => ({ key: draftKey, controller: createController() }));
  let controller = state.controller;
  if (state.key !== draftKey) {
    controller = createController();
    setState({ key: draftKey, controller });
  }
  const prediction = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const readDraftRevisionEvent = useEffectEvent(readDraftRevision);
  const hasThreadShellEvent = useEffectEvent(() => readThreadShell(props.threadRef) !== null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize native prediction work with authoritative thread, connection, settings and draft changes.
  useEffect(() => {
    let lastDraftRevision = readDraftRevisionEvent();
    const syncDraftChange = () => {
      const nextDraftRevision = readDraftRevisionEvent();
      if (nextDraftRevision !== lastDraftRevision) {
        lastDraftRevision = nextDraftRevision;
        // Draft routes have no persisted thread shell, so dismiss transient notices on typing directly.
        if (!hasThreadShellEvent()) controller.dismiss();
      }
      controller.update();
    };
    const unsubscribers = [
      useComposerDraftStore.subscribe(syncDraftChange),
      pendingDraftWork.subscribe(syncDraftChange),
      subscribeClientSettings(controller.update),
      subscribeClientSettingsHydration(controller.update),
      appAtomRegistry.subscribe(environmentCatalog.stateAtom(environmentId), controller.update),
      appAtomRegistry.subscribe(
        environmentThreadShells.threadShellAtom(scopeThreadRef(environmentId, threadId)),
        controller.update,
      ),
      appAtomRegistry.subscribe(
        environmentPresentations.presentationAtom(environmentId),
        controller.update,
      ),
      appAtomRegistry.subscribe(
        commands.requestPrediction.permissionAtom(environmentId),
        controller.update,
      ),
    ];
    controller.update();
    return () => {
      for (const unsubscribe of unsubscribers) unsubscribe();
      controller.invalidate();
    };
  }, [controller, commands, environmentId, threadId]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the native request reader on the committed composer state.
  useLayoutEffect(() => {
    controller.setContextReader(read);
    controller.update();
  });
  const hint = useSyncExternalStore(controller.subscribe, () => {
    const context = read();
    return (
      context?.mode === "manual" &&
      context?.draftEmpty === true &&
      context?.idle === true &&
      context?.available === true
    );
  });
  return {
    view: prediction,
    hint: permitted && hint,
    isDraftEmpty,
    request: controller.requestManual,
    accept: controller.accept,
    dismiss: controller.dismiss,
  };
}

function PredictionStatusPill(props: {
  readonly view: Exclude<PredictionView, { readonly status: "idle" | "suggestion" }>;
  readonly dismiss: () => void;
  readonly shortcut: string | null;
  readonly offsetForScrollButton: boolean;
}) {
  const t = useTranslate();
  const ownerWindow = useOwnerWindow();
  const navigate = useNavigate();
  const [paused, setPaused] = useState(false);
  const prediction = props.view;
  const isPending = prediction.status === "pending";
  const onAutoDismiss = useEffectEvent(props.dismiss);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Auto-dismiss transient manual prediction notices after a short timeout.
  useEffect(() => {
    if (isPending || paused) return;
    const timer = ownerWindow.setTimeout(() => {
      onAutoDismiss();
    }, PREDICTION_NOTICE_AUTO_DISMISS_MS);
    return () => {
      ownerWindow.clearTimeout(timer);
    };
  }, [isPending, ownerWindow, paused]);

  const message = prediction.reason
    ? t(`prediction.reason.${prediction.reason}`)
    : props.shortcut &&
        (prediction.status === "empty" ||
          prediction.status === "error" ||
          prediction.status === "cancelled")
      ? t(`prediction.${prediction.status}Retry`, { shortcut: props.shortcut })
      : t(`prediction.${prediction.status}`);

  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-x-0 bottom-full z-20 flex justify-center px-3",
        props.offsetForScrollButton ? "mb-12" : "mb-2",
      )}
    >
      <div
        data-composer-prediction={prediction.status}
        data-chat-composer-collapsed-controls="true"
        className="pointer-events-auto inline-flex max-w-full items-center gap-1.5 rounded-full border border-border/80 bg-popover/95 py-1 ps-3 pe-1 text-xs text-muted-foreground shadow-sm backdrop-blur-sm"
        onPointerEnter={() => setPaused(true)}
        onPointerLeave={() => setPaused(false)}
        onFocusCapture={() => setPaused(true)}
        onBlurCapture={(event) => {
          if (
            !isElementOfAnyWindow(event.relatedTarget) ||
            !event.currentTarget.contains(event.relatedTarget)
          ) {
            setPaused(false);
          }
        }}
        onKeyDown={(event) => {
          if (
            event.key === "Escape" &&
            !event.altKey &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            props.dismiss();
          }
        }}
      >
        {isPending ? (
          <Spinner size="xs" tone="muted" aria-hidden="true" role="presentation" />
        ) : null}
        <span role="status" aria-live="polite" aria-atomic="true" className="min-w-0 truncate">
          {message}
        </span>
        {prediction.status === "off" ? (
          <Button
            type="button"
            size="xs-pill"
            variant="outline"
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => {
              props.dismiss();
              void navigate({ to: "/settings/chat", hash: "codex-native-predictions" });
            }}
          >
            {t("prediction.openSettings")}
          </Button>
        ) : null}
        <Button
          type="button"
          size="icon-xs-pill"
          variant="ghost-muted"
          onPointerDown={(event) => event.preventDefault()}
          onClick={props.dismiss}
          aria-label={t(isPending ? "prediction.cancel" : "prediction.dismissNotice")}
        >
          <XIcon />
        </Button>
      </div>
    </div>
  );
}

export function ComposerPrediction(props: {
  readonly view: PredictionView;
  readonly dismiss: () => void;
  readonly shortcut: string | null;
  readonly offsetForScrollButton: boolean;
  readonly hidden?: boolean | undefined;
}) {
  const t = useTranslate();
  const prediction = props.view;
  if (prediction.status === "suggestion")
    return (
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {t("prediction.readyAnnouncement", { text: prediction.text })}
      </span>
    );
  if (prediction.status === "idle" || props.hidden) return null;
  return (
    <PredictionStatusPill
      key={prediction.noticeId ?? prediction.status}
      view={prediction}
      dismiss={props.dismiss}
      shortcut={props.shortcut}
      offsetForScrollButton={props.offsetForScrollButton}
    />
  );
}
