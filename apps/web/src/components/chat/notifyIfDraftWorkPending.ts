import { msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import { hasPendingKeys } from "./pendingKeys";
import { toastManager } from "../ui/toast";
import { pendingDraftWork } from "./pendingDraftWork";

export function notifyIfDraftWorkPending(draftKey: string, resolve: MessageResolver): boolean {
  if (hasPendingKeys(draftKey)) {
    toastManager.add({
      type: "info",
      title: resolve(msg("Secure or remove pending keys before sending.")),
    });
    return true;
  }
  if (!pendingDraftWork.has(draftKey)) return false;
  toastManager.add(
    pendingDraftWork.readingSkillText(draftKey)
      ? {
          type: "info",
          title: resolve(msg("Still inserting skill instructions into this message.")),
          description: resolve(msg("Send again once they appear in the draft.")),
        }
      : {
          type: "info",
          title: resolve(msg("Still bringing attached context into this message.")),
          description: resolve(msg("Send again once its chip resolves.")),
        },
  );
  return true;
}
