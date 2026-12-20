import { resolveLanguage } from "@t3tools/client-runtime/i18n";

import { getClientSettings, subscribeClientSettings } from "../hooks/useSettings";
import { requestLocale } from "./runtime";

function applyLanguageSetting(): void {
  const preferred = window.desktopBridge?.getPreferredSystemLanguages?.() ?? [];
  const languages = preferred.length > 0 ? preferred : navigator.languages;
  void requestLocale(resolveLanguage(getClientSettings().languagePreference, languages));
}

export function startI18n(): void {
  subscribeClientSettings(applyLanguageSetting);
  window.addEventListener("languagechange", applyLanguageSetting);
  applyLanguageSetting();
}
