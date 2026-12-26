import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type EditorId } from "@t3tools/contracts/editor";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";

import { useEffect } from "react";
import {
  readPreferredEditor,
  useEditorAction,
  type EditorWorkspace,
} from "../../editorPreferences";
import { editorLabelForPlatform } from "../../editorLabels";
import { isOpenFavoriteEditorShortcut } from "../../keybindings";
import { announce } from "../../lib/announce";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { toastManager } from "../ui/toast";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useTranslate } from "../../i18n";
import { registerCommands } from "../../shortcuts/dispatcher";

/** Marks an OpenInPicker's primary button as the target of `editor.openFavorite`. */
export const OPEN_FAVORITE_EDITOR_ATTRIBUTE = "data-open-favorite-editor";

/**
 * `editor.openFavorite` presses the marked OpenInPicker primary button, so the shortcut opens
 * exactly what the button on screen would. A missing button leaves the chord to the
 * bubble-phase fallback below. Capture phase, so a focused terminal does not swallow the chord.
 */
export function registerOpenFavoriteEditorCommand(view: Window = window): () => void {
  return registerCommands(
    {
      "editor.openFavorite": (event) => {
        if (event.repeat) return false;
        const button = [
          ...view.document.querySelectorAll<HTMLButtonElement>(
            `[${OPEN_FAVORITE_EDITOR_ATTRIBUTE}]`,
          ),
        ].at(-1);
        if (button === undefined) return false;
        event.preventDefault();
        if (!button.disabled) button.click();
      },
    },
    { view, capture: true },
  );
}

export function useOpenFavoriteEditorShortcut({
  enabled,
  environmentId,
  keybindings,
  availableEditors,
  openInCwd,
  workspace,
  isFile = false,
  capture = true,
}: {
  enabled: boolean;
  environmentId: EnvironmentId;
  keybindings: ResolvedKeybindingsConfig;
  availableEditors: ReadonlyArray<EditorId>;
  openInCwd: string | null;
  workspace?: EditorWorkspace | undefined;
  isFile?: boolean;
  capture?: boolean;
}) {
  const action = useEditorAction(environmentId, availableEditors, workspace);
  const t = useTranslate();
  const view = useOwnerWindow();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Register the window keydown listener while this editor shortcut target is enabled, and remove it on replacement or unmount.
  useEffect(() => {
    if (!enabled || !openInCwd) return;
    const handler = (event: globalThis.KeyboardEvent) => {
      if (
        event.repeat ||
        event.defaultPrevented ||
        !isOpenFavoriteEditorShortcut(event, keybindings)
      )
        return;
      event.preventDefault();
      const preferredEditor = readPreferredEditor();
      const label =
        preferredEditor === "browser"
          ? t("chat.editor.browser")
          : editorLabelForPlatform(preferredEditor, navigator.platform);
      void action.open(openInCwd, { isFile, exactPath: isFile }).then((result) => {
        if (result._tag === "Failure")
          toastManager.add({
            type: "error",
            title: t("chat.editor.open"),
            description: String(squashAtomCommandFailure(result)),
          });
        if (result._tag === "Success") announce(t("chat.editor.opened", { editor: label }));
      });
    };
    // File pickers run before the chat fallback and claim the shortcut once.
    view.addEventListener("keydown", handler, capture);
    return () => view.removeEventListener("keydown", handler, capture);
  }, [view, enabled, keybindings, openInCwd, action, isFile, capture, t]);
}
