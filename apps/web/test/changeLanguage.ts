import type { SupportedLanguage } from "@t3tools/client-runtime/i18n";

import { changeLanguage as changeLegacyLanguage } from "../src/i18n";
import { requestLocale } from "../src/i18n/runtime";

export async function changeLanguage(locale: SupportedLanguage): Promise<void> {
  await Promise.all([changeLegacyLanguage(locale), requestLocale(locale)]);
}
