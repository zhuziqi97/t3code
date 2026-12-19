import type { TFunction } from "i18next";
import { i18n } from "~/i18n";

import { ensureClientSettingsHydrated, getClientSettings } from "~/hooks/useSettings";

import { requestConfirmDialog } from "~/confirmDialog";

const pendingConfirmations = new Map<Window, number>();

/** Whether a terminal-close action is waiting on settings or user confirmation. */
export function isTerminalCloseConfirmPending(view: Window): boolean {
  return pendingConfirmations.has(view);
}

export async function confirmTerminalClose(
  labels: readonly [string, ...string[]],
  view: Window,
  translate: TFunction = i18n.t,
): Promise<boolean> {
  pendingConfirmations.set(view, (pendingConfirmations.get(view) ?? 0) + 1);
  try {
    let shouldConfirm = true;
    try {
      await ensureClientSettingsHydrated();
      shouldConfirm = getClientSettings().confirmTerminalClose;
    } catch {
      // If saved settings cannot be read, keep the destructive confirmation.
    }
    if (view.closed) return false;
    if (!shouldConfirm) return true;
    return (
      (await requestConfirmDialog(
        labels.length === 1
          ? translate("terminal.closeConfirm.single", { label: labels[0] })
          : translate("terminal.closeConfirm.multiple", {
              count: labels.length,
              labels: labels.map((label) => `"${label}"`).join(", "),
            }),
        { variant: "destructive" },
        view,
      )) ?? false
    );
  } catch {
    return false;
  } finally {
    const remaining = pendingConfirmations.get(view)! - 1;
    if (remaining === 0) pendingConfirmations.delete(view);
    else pendingConfirmations.set(view, remaining);
  }
}
