import { sessionGrantsScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  AUTH_SCOPE_OPTIONS,
  sessionPermissionsUnavailableMessage,
} from "@t3tools/shared/authScopeOptions";
import { useMessages } from "gt-react";
import { useEnvironmentSessionState } from "~/state/session";
import { useTranslate } from "../../i18n";
import { authScopePresentation } from "./authScopePresentation";

export function SessionPermissions({
  environmentId,
  connected,
  routeContext = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
  readonly routeContext?: boolean;
}) {
  const t = useTranslate();
  const messages = useMessages();
  const session = useEnvironmentSessionState(environmentId);
  return connected && !session.hasError && !session.isPending && session.data?.authenticated ? (
    <div className="space-y-3 py-3 text-xs">
      <p className="text-muted-foreground">
        {routeContext ? t("permissions.routeDescription") : t("permissions.connectionDescription")}
      </p>
      <ul className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
        {AUTH_SCOPE_OPTIONS.map((option) => authScopePresentation(option, t)).map(
          ({ scope, title }) => (
            <li key={scope} className="flex items-start justify-between gap-3">
              <span>{messages(title)}</span>
              <span className="shrink-0 text-muted-foreground">
                {sessionGrantsScope(session.data!, scope)
                  ? t("permissions.allowed")
                  : t("permissions.notGranted")}
              </span>
            </li>
          ),
        )}
      </ul>
    </div>
  ) : (
    <p className="py-3 text-xs text-muted-foreground">
      {sessionPermissionsUnavailableMessage(
        {
          connected,
          failed: session.hasError,
          rejected:
            !session.hasError && !session.isPending && session.data?.authenticated === false,
        },
        messages,
      )}
    </p>
  );
}
