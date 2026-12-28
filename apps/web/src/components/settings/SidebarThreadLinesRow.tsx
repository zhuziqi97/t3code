import { useGT } from "gt-react";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

export function SidebarThreadLinesRow() {
  const gt = useGT();
  const setting = useSearchableSetting()("boring-sidebar-multiline");
  const multiline = useScopedSettings((settings) => settings.boringSidebarMultilineRows);
  const updateSettings = useUpdateScopedSettings();
  const labels = { auto: gt`Automatic`, single: gt`One line`, double: gt`Two lines` };
  const mode = multiline === null ? "auto" : multiline ? "double" : "single";
  return (
    <SettingsRow
      {...setting}
      devicePreference
      className="px-0 py-2 sm:px-0"
      description={gt`Automatic uses one line for a single computer and two lines for multiple computers. Customize the second line in Appearance.`}
      control={
        <Select
          value={mode}
          onValueChange={(value) => {
            if (value === null) return;
            updateSettings({
              boringSidebarMultilineRows: value === "auto" ? null : value === "double",
            });
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-40" aria-label={setting.title}>
            <SelectValue>{labels[mode]}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {Object.entries(labels).map(([value, label]) => (
              <SelectItem key={value} hideIndicator value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}
