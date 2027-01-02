import Constants from "expo-constants";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { convenePrivacyUrl } from "./conveneAccountApi";

export function openConvenePrivacy(baseUrl?: string | null) {
  return tryOpenExternalUrl(
    convenePrivacyUrl(baseUrl, Constants.expoConfig?.extra?.convenePlatformUrl),
  );
}
