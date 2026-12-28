import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { LoadingScreen } from "../../components/LoadingScreen";
import { MachineBadge } from "../../components/ui/MachineBadge";

export function WorkspaceLoadingScreen({
  environmentId,
  ...props
}: {
  readonly environmentId: EnvironmentId | null;
  readonly message: string;
  readonly messagePlacement?: "above-spinner" | "below-spinner";
}) {
  const insets = useSafeAreaInsets();
  return (
    <View className="flex-1 bg-screen" style={{ paddingTop: insets.top }}>
      {environmentId !== null && (
        <View className="flex-row items-center px-5 py-1.5">
          <MachineBadge environmentId={environmentId} />
        </View>
      )}
      <LoadingScreen embedded {...props} />
    </View>
  );
}
