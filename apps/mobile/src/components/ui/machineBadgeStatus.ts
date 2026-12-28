import {
  connectionStatusTitle,
  type EnvironmentConnectionPresentation,
} from "@t3tools/client-runtime/connection";
import { msg, type M } from "gt-react-native";

export function machineBadgeStatus(
  presentation: {
    readonly entry: { readonly enabled: boolean; readonly target: { readonly label: string } };
    readonly connection: EnvironmentConnectionPresentation;
  } | null,
  resolve: M,
) {
  const label = presentation?.entry.target.label.trim() || resolve(msg("Unknown computer"));
  const disabled =
    presentation && !presentation.entry.enabled && presentation.connection.phase !== "unsupported";
  const status = !presentation
    ? resolve(msg("Status unknown"))
    : disabled
      ? resolve(msg({ context: "environment is switched off" })`Off`)
      : connectionStatusTitle(presentation.connection, resolve);
  return {
    label,
    accessibilityLabel: `${label}, ${status}`,
    state: !presentation || disabled ? ("available" as const) : presentation.connection.phase,
  };
}
