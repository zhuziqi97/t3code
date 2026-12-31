import Constants from "expo-constants";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { convenePlatformUrl, PUBLIC_CONVENE_URL } from "./conveneAccountApi";

export function openConvenePrivacy() {
  const base =
    convenePlatformUrl(Constants.expoConfig?.extra?.convenePlatformUrl) ?? PUBLIC_CONVENE_URL;
  return tryOpenExternalUrl(new URL("/announcements/c3/privacy/", base).href);
}
