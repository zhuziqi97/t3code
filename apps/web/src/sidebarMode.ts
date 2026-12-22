import type { ClientSettings } from "@t3tools/contracts/settings";

export function usesProjectSidebar(
  settings: Pick<ClientSettings, "boringSidebarEnabled" | "legacySidebarEnabled">,
) {
  return settings.boringSidebarEnabled || settings.legacySidebarEnabled;
}
