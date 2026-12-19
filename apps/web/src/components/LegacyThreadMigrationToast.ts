import { msg, plural, part, onLocaleChange } from "gt-react";

import type { MessageResolver } from "../i18n/messages";
import { getFormattingLocale } from "../i18n/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { primaryServerLegacyThreadMigrationAtom } from "../state/server";
import { toastManager } from "./ui/toast";

type MigrationToastId = ReturnType<typeof toastManager.add>;

/** A loading toast for as long as the primary server reports a legacy thread migration running. */
export function startLegacyThreadMigrationToast(m: MessageResolver): () => void {
  let toastId: MigrationToastId | null = null;

  const render = () => {
    const migration = appAtomRegistry.get(primaryServerLegacyThreadMigrationAtom);
    if (migration?.status === "running") {
      const total = migration.totalThreadCount.toLocaleString(getFormattingLocale());
      const options = {
        type: "loading" as const,
        title: m(msg("Restoring your threads…")),
        description: m(
          msg`${plural(
            { count: migration.totalThreadCount },
            {
              one: part`Migrating ${{ total }} thread from the previous version. You can keep working while this finishes.`,
              other: part`Migrating ${{ total }} threads from the previous version. You can keep working while this finishes.`,
            },
          )}`,
        ),
        timeout: 0,
      };
      if (toastId === null) toastId = toastManager.add(options);
      else toastManager.update(toastId, options);
    } else if (toastId !== null) {
      toastManager.close(toastId);
      toastId = null;
    }
  };

  const unsubscribe = appAtomRegistry.subscribe(primaryServerLegacyThreadMigrationAtom, render, {
    immediate: true,
  });
  const unsubscribeLocale = onLocaleChange(render);
  return () => {
    unsubscribe();
    unsubscribeLocale();
    if (toastId !== null) toastManager.close(toastId);
  };
}
