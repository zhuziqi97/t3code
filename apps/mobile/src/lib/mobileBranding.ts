import Constants from "expo-constants";
import { useGT } from "gt-react-native";

export const mobileAppVariant = Constants.expoConfig?.extra?.appVariant;
export const isConveneMobileBuild = mobileAppVariant === "convene";
export const isConveneInternalBuild =
  isConveneMobileBuild && Constants.expoConfig?.extra?.conveneInternal === true;
export const CONVENE_MOBILE_PRODUCT_NAME = "C3 Code";
export const mobileProductName = isConveneMobileBuild
  ? (Constants.expoConfig?.name ?? CONVENE_MOBILE_PRODUCT_NAME)
  : "T3 Code";

export function useMobileProductName() {
  const gt = useGT();
  return isConveneMobileBuild ? gt`C3 Code` : mobileProductName;
}

export type MobileStageLabel = "Dev" | "Nightly";

export function resolveMobileStageLabel(appVariant: unknown): MobileStageLabel | null {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- release channel names
  if (appVariant === "development") return "Dev";
  // oxlint-disable-next-line t3code/no-untranslated-copy -- release channel names
  if (appVariant === "preview") return "Nightly";
  return null;
}
