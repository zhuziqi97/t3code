import { getMessages, initializeGT } from "gt-react/testing";
import chinese from "../src/i18n/translations/zh.json" with { type: "json" };

initializeGT({ defaultLocale: "en", locale: "zh", translations: { zh: chinese } });
export const resolveChineseMessage = await getMessages();
initializeGT({ defaultLocale: "en", translations: { zh: chinese } });
