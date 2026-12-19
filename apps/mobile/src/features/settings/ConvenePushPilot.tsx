import * as Clipboard from "expo-clipboard";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { useConveneAccount } from "../connection/conveneAccount";
import { platformAccountKey, type SavedConveneAccount } from "../connection/conveneAccountStorage";
import { convenePushAvailable, syncConvenePush, timPush } from "../connection/convenePush";

import { AppText as Text } from "../../components/ui/AppText";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";

export function ConvenePushPilot() {
  const { account } = useConveneAccount();
  return (
    <PushSettings key={account ? platformAccountKey(account) : "anonymous"} account={account} />
  );
}

function PushSettings({ account }: { readonly account: SavedConveneAccount | null }) {
  const gt = useGT();
  const [credential, setCredential] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [busy, setBusy] = useState(false);
  const provider = timPush;
  const channel = gt`Convene notifications`;

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage(undefined);
    try {
      await action();
    } catch {
      setMessage(gt`Push operation failed.`);
    }
    setBusy(false);
  }

  async function register() {
    await run(async () => {
      const id = await syncConvenePush(account, channel, "register");
      if (!id) {
        setMessage(gt`Allow notifications in system settings to register this device.`);
        return;
      }
      setCredential(id === "centrifugo" ? undefined : id);
      setMessage(
        account
          ? gt`Device registered for Convene notifications.`
          : gt`Device registered for test notifications.`,
      );
    });
  }

  return (
    <SettingsScreen title={gt`Push testing`}>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-4 px-5 pt-4"
      >
        {convenePushAvailable ? (
          <SettingsSection
            footer={
              account
                ? gt`Receive approval requests, end-of-turn notices and issue mentions on this phone.`
                : gt`Registration enables the push provider to deliver test notifications to this installation.`
            }
          >
            <SettingsRow
              icon="bell.badge"
              label={gt`Register this device`}
              disabled={busy}
              onPress={() => void register()}
            />
            {credential ? (
              <SettingsRow
                icon="doc.on.doc"
                label={timPush ? gt`Copy TIMPush registration ID` : gt`Copy APNs device token`}
                disabled={busy}
                onPress={() =>
                  void run(async () => {
                    await Clipboard.setStringAsync(credential);
                    setMessage(gt`Copied.`);
                  })
                }
              />
            ) : null}
            {provider ? (
              <SettingsRow
                icon="arrow.clockwise"
                label={gt`Read last notification tap`}
                disabled={busy}
                onPress={() =>
                  void run(async () => {
                    const ext = await provider.readLastClick();
                    setMessage(
                      ext === null
                        ? gt`No tap recorded.`
                        : ext || gt`Tap recorded without payload.`,
                    );
                  })
                }
              />
            ) : null}
            {timPush || account ? (
              <SettingsRow
                icon="bell.badge"
                label={gt`Unregister this device`}
                disabled={busy}
                onPress={() =>
                  void run(async () => {
                    await syncConvenePush(account, channel, "unregister");
                    setCredential(undefined);
                    setMessage(gt`Device unregistered.`);
                  })
                }
              />
            ) : null}
          </SettingsSection>
        ) : (
          <Text className="text-base text-foreground-muted">
            {gt`This build has no push configuration.`}
          </Text>
        )}
        {message ? <Text className="text-base text-foreground-muted">{message}</Text> : null}
      </ScreenScrollView>
    </SettingsScreen>
  );
}
