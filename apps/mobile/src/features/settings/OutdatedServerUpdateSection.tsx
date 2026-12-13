import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { CONVENE_MOBILE_PRODUCT_NAME } from "../../lib/mobileBranding";
import { SettingsSection } from "./components/SettingsSection";

export function OutdatedServerUpdateSection({ label }: { readonly label: string }) {
  const gt = useGT();
  return (
    <SettingsSection title={CONVENE_MOBILE_PRODUCT_NAME}>
      <View className="gap-1 p-4">
        <Text className="text-base text-foreground">{gt`Update required`}</Text>
        <Text className="text-sm text-foreground-muted">
          {gt`Update C3 Code on ${{ environment: label }} using its installation source, then reconnect.`}
        </Text>
      </View>
    </SettingsSection>
  );
}
