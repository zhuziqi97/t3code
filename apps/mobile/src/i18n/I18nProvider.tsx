import {
  isLanguagePreference,
  resolveLanguageSelection,
  type LanguagePreference,
} from "@t3tools/client-runtime/i18n";
import { changeLanguage, i18n } from "../i18n";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { getNativeLocales, GTProvider, setLocale } from "gt-react-native";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AppState, View } from "react-native";

import { mobilePreferencesAtom } from "../state/preferences";
import { FormattingLocaleContext } from "./formattingLocale";
import { DEFAULT_LOCALE } from "./locales";

function readDeviceLocales(): readonly string[] {
  const native = getNativeLocales();
  if (native.length > 0) return native;
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().locale;
    return resolved ? [resolved] : [];
  } catch {
    return [];
  }
}

function sameLocales(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((locale, index) => locale === b[index]);
}

export function useLanguagePreference(): LanguagePreference {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const configured = AsyncResult.isSuccess(preferences)
    ? preferences.value.languagePreference
    : null;
  return isLanguagePreference(configured) ? configured : "system";
}

/** Translates the app into the saved language; "system" follows the device. Mounted once in App. */
export function I18nProvider(props: { readonly children: ReactNode }) {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const waiting = AsyncResult.isInitial(preferences);
  const language = AsyncResult.isSuccess(preferences)
    ? preferences.value.languagePreference
    : undefined;
  const [deviceLocales, setDeviceLocales] = useState(readDeviceLocales);
  const { catalogLocale, formattingLocale } = resolveLanguageSelection(language, deviceLocales);
  const [displayedFormat, setDisplayedFormat] = useState<string>();
  const started = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-read system locales when returning to the foreground so "System default" follows OS language changes.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      if (next !== "active") return;
      const latest = readDeviceLocales();
      setDeviceLocales((current) => (sameLocales(current, latest) ? current : latest));
    });
    return () => subscription.remove();
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- GT's native store can start with a different language from the saved T3 preference.
  useEffect(() => {
    if (waiting) return;
    let cancelled = false;
    async function activate() {
      let next = formattingLocale;
      let displayedLocale = catalogLocale;
      try {
        await setLocale(catalogLocale);
      } catch (error) {
        if (cancelled) return;
        console.warn("Could not load language", catalogLocale, error);
        if (started.current) return;
        await setLocale(DEFAULT_LOCALE);
        next = DEFAULT_LOCALE;
        displayedLocale = DEFAULT_LOCALE;
      }
      if (cancelled) return;
      if (i18n.resolvedLanguage !== displayedLocale) {
        await changeLanguage(displayedLocale);
      }
      if (cancelled) return;
      started.current = true;
      setDisplayedFormat(next);
    }
    void activate();
    return () => {
      cancelled = true;
    };
  }, [waiting, catalogLocale, formattingLocale]);

  if (displayedFormat === undefined) return <View className="flex-1 bg-screen" />;
  return (
    <GTProvider fallback={<View className="flex-1 bg-screen" />}>
      <FormattingLocaleContext value={displayedFormat}>{props.children}</FormattingLocaleContext>
    </GTProvider>
  );
}
