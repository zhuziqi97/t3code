import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import * as Function from "effect/Function";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigation } from "@react-navigation/native";
import * as Clipboard from "expo-clipboard";
import { CONVENE_DESKTOP_IDENTITY } from "@t3tools/shared/conveneDesktopIdentity";
import { i18n } from "../../i18n";
import { useMessages, useGT } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { projectEnvironment } from "../../state/projects";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  createNewTaskDraft,
  setComposerDraftText,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { usePrepareTriage } from "./usePrepareTriage";

const CLI_COMMAND = `${CONVENE_DESKTOP_IDENTITY.executableName} triage`;

/**
 * In-app `t3 triage`, as on web: the server writes the session files and
 * clones the matching source, then a No project draft opens with the prompt.
 */
export function useStartTriage() {
  const m = useMessages();
  const navigation = useNavigation();
  const gt = useGT();
  const selectDetail = useSelectWorkspaceDetail();
  const prepare = usePrepareTriage();
  const openScratch = useAtomCommand(projectEnvironment.openScratch, { reportFailure: false });

  const fail = (message: string) =>
    Dialog.alert(
      i18n.t("triage.startFailed"),
      `${message} ${i18n.t("triage.cliFallback", { command: CLI_COMMAND })}`,
      [
        {
          text: i18n.t("triage.copyCommand"),
          onPress: () =>
            void Clipboard.setStringAsync(CLI_COMMAND).catch(() =>
              Dialog.alert(i18n.t("triage.copyFailed", { command: CLI_COMMAND })),
            ),
        },
        { text: gt`OK`, style: "cancel" },
      ],
    );
  const errorMessage = (error: unknown, fallback: string) =>
    error instanceof Error ? (errorDisplayMessage(error, m) ?? error.message) : fallback;

  const activeRoute = () => {
    const state = navigation.getState();
    return state?.routes[state.index];
  };

  return async (environmentId: EnvironmentId) => {
    // If the user goes elsewhere while this waits, the draft stays closed
    // instead of pulling them away. Split view changes params, not the route.
    const startRoute = activeRoute();
    const routeChanged = () => {
      const route = activeRoute();
      if (route === startRoute) return false;
      if (route === undefined || startRoute === undefined) return true;
      return route.key !== startRoute.key || route.params !== startRoute.params;
    };
    const scratch = await openScratch({ environmentId, input: {} });
    if (scratch._tag === "Failure") {
      if (!isAtomCommandInterrupted(scratch)) {
        Function.pipe(
          squashAtomCommandFailure(scratch),
          (failure) => errorMessage(failure, i18n.t("triage.scratchUnavailable")),
          fail,
        );
      }
      return;
    }
    const prepared = await prepare(environmentId);
    if (prepared._tag === "Failure") {
      if (!isAtomCommandInterrupted(prepared)) {
        Function.pipe(
          squashAtomCommandFailure(prepared),
          (failure) => errorMessage(failure, i18n.t("triage.prepareFailed")),
          fail,
        );
      }
      return;
    }
    try {
      await waitForComposerDraftsLoaded();
    } catch {
      fail(i18n.t("triage.draftsFailed"));
      return;
    }
    if (routeChanged()) return;
    const draftId = createNewTaskDraft({
      environmentId,
      projectId: scratch.value.id,
    });
    setComposerDraftText(draftId, prepared.value.prompt);
    selectDetail({
      name: "Thread",
      params: {
        draft: {
          environmentId,
          projectId: scratch.value.id,
          title: i18n.t("command.triage.title"),
          draftId,
        },
      },
    });
  };
}
