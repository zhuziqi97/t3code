import { initializeGT } from "gt-react";

import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "./locales";
import zh from "./translations/zh.json";

// English is the source text, so it never loads a chunk.
async function loadTranslations(locale: string): Promise<unknown> {
  return locale === "zh" ? zh : {};
}

initializeGT({
  defaultLocale: DEFAULT_LOCALE,
  locales: [...SUPPORTED_LOCALES],
  loadTranslations,
});
