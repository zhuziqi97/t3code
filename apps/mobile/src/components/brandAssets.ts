import { isConveneMobileBuild, mobileAppVariant } from "../lib/mobileBranding";

export const MOBILE_BRAND_ICON_SOURCE = isConveneMobileBuild
  ? require("../../../../assets/convene/app-icon-1024.png")
  : mobileAppVariant === "development"
    ? require("../../../../assets/dev/blueprint-web-apple-touch-180.png")
    : mobileAppVariant === "preview"
      ? require("../../../../assets/nightly/nightly-web-apple-touch-180.png")
      : require("../../../../assets/prod/t3-black-web-apple-touch-180.png");
