import { useGT } from "gt-react";
import { useTranslate } from "../../i18n";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { ConveneConnectionPanel } from "./ConveneConnectionPanel";
import { DesktopConveneComputers } from "./DesktopConveneComputers";
import { SettingsPageContainer, SettingsSection } from "../settings/settingsLayout";
import { Select, SelectTrigger, SelectValue, SelectPopup, SelectItem } from "../ui/select";

export function ConveneSettingsPanel() {
  const gt = useGT();
  const t = useTranslate();
  const { environments } = useEnvironments();
  const primaryId = usePrimaryEnvironmentId();
  const search = useSearch({ from: "/_chat/settings" });
  const navigate = useNavigate();
  const desktopAccount = window.desktopBridge?.conveneAccount;
  const environmentId = search.machine
    ? (environments.find((environment) => environment.environmentId === search.machine)
        ?.environmentId ?? null)
    : (primaryId ?? environments[0]?.environmentId ?? null);
  const machines = environments.map(({ environmentId, label }) => ({
    value: environmentId,
    label: environments.some(
      (other) => other.environmentId !== environmentId && other.label === label,
    )
      ? `${label} · ${environmentId}`
      : label,
  }));
  return (
    <SettingsPageContainer>
      {desktopAccount ? (
        <DesktopConveneComputers bridge={desktopAccount} environments={environments} />
      ) : null}
      <SettingsSection id="convene-connection" title={gt`Manage computer pairing`} variant="plain">
        <div className="space-y-5 p-4">
          {(environments.length > 1 || (search.machine && environmentId === null)) && (
            <div className="max-w-sm">
              <Select
                value={environmentId}
                onValueChange={(value) => {
                  if (value) void navigate({ to: "/settings/convene", search: { machine: value } });
                }}
                items={machines}
              >
                <SelectTrigger aria-label={t("convene.settings.environment")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {machines.map(({ value, label }) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          )}
          {environmentId ? (
            <ConveneConnectionPanel
              key={environmentId}
              environmentId={environmentId}
              computerName={
                machines.find((item) => item.value === environmentId)?.label ?? environmentId
              }
            />
          ) : (
            <p className="text-sm text-muted-foreground">{t("convene.settings.connectFirst")}</p>
          )}
        </div>
      </SettingsSection>
    </SettingsPageContainer>
  );
}
