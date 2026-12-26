import {
  ConnectionBlockedError,
  ConnectionTransientError,
  connectionErrorText,
  connectionRoutes,
  connectionStatusText,
  isConveneRoute,
  type ConnectionCatalogEntry,
  type EnvironmentConnectionPresentation,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import { translatableDetail, type MarkedText } from "@t3tools/client-runtime/errors";

import { mSource, msg } from "gt-react-native";
import type { MessageResolver } from "../../i18n/messages";

/** Connection error text from runtime state, in the current language when the error is marked. */
export function runtimeConnectionErrorText(
  state: { readonly connectionError: string | null; readonly i18nConnectionError?: MarkedText },
  resolve: MessageResolver = mSource,
): string | null {
  return connectionErrorText(
    {
      error: state.connectionError,
      ...(state.i18nConnectionError === undefined ? {} : { i18nError: state.i18nConnectionError }),
    },
    resolve,
  );
}

export function environmentStatusText(
  connection: EnvironmentConnectionPresentation,
  resolve: MessageResolver = mSource,
): string {
  const error = connectionErrorText(connection, resolve);
  return connection.phase === "unsupported" && error !== null
    ? error
    : connectionStatusText(connection, resolve);
}

// A failed session may still be replaced. Only the account directory knows whether
// a particular computer refused access. Diagnostics read the original supervisor state.
export function mobilePresentationState(
  entry: ConnectionCatalogEntry,
  state: SupervisorConnectionState,
): SupervisorConnectionState {
  const failure = state.lastFailure;
  if (
    !failure ||
    failure.reason === "approval-pending" ||
    failure.reason === "unsupported" ||
    !connectionRoutes(entry).some(isConveneRoute)
  )
    return state;

  return {
    ...state,
    lastFailure:
      failure._tag === "ConnectionTransientError"
        ? new ConnectionTransientError({
            ...failure,
            ...translatableDetail(msg("This computer is temporarily unavailable.")),
          })
        : new ConnectionBlockedError({
            ...failure,
            ...translatableDetail(msg("Check this computer’s status in My computers.")),
          }),
  };
}
