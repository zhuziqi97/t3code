import { createMessages, initializeI18nConfig, isI18nConfigInitialized } from "gt-i18n/internal";

import chinese from "../../../../apps/web/src/i18n/translations/zh.json" with { type: "json" };

const entries: Readonly<Record<string, unknown>> = chinese;
if (!isI18nConfigInitialized()) initializeI18nConfig({ defaultLocale: "en", locales: ["zh"] });

export const resolveChineseMessage = createMessages({
  getLocale: () => "zh",
  lookupTranslation: (_tree, { $_hash }) => entries[$_hash],
});
