import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { View } from "react-native";
import { MachineBadge } from "../../components/ui/MachineBadge";
import { useContentTopInset } from "../../components/ui/useBarInset";

export function WorkspaceMachineBar({
  environmentId,
}: {
  readonly environmentId: EnvironmentId | null;
}) {
  const top = useContentTopInset();
  return (
    <View style={{ paddingTop: top }}>
      {environmentId !== null && (
        <View className="flex-row items-center px-5 py-1.5">
          <MachineBadge environmentId={environmentId} />
        </View>
      )}
    </View>
  );
}
