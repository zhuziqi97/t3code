import { useAtomValue } from "@effect/atom-react";
import { connectionRoutes, isConveneRoute } from "@t3tools/client-runtime/connection";
import { retryConveneComputer } from "./conveneAccount";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { environmentCatalog } from "../../connection/catalog";
import { useAtomCommand } from "../../state/use-atom-command";

export function useRetryEnvironment() {
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const retryNow = useAtomCommand(environmentCatalog.retryNow, "environment retry");
  const setEnabled = useAtomCommand(environmentCatalog.setEnabled, "environment toggle");

  return (environmentId: EnvironmentId) => {
    const entry = catalog.entries.get(environmentId);
    if (entry?.enabled === false) return setEnabled({ environmentId, enabled: true });
    if (entry && connectionRoutes(entry).every(isConveneRoute)) {
      const renewing = retryConveneComputer(environmentId);
      if (renewing) return renewing;
    }
    return retryNow(environmentId);
  };
}
