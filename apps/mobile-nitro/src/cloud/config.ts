import { isReusablePairingAddress } from "@t3tools/client-runtime/environment-access";

// Production T3 Connect public configuration, the same values the store builds embed.
export const CLERK_PUBLISHABLE_KEY = "pk_live_Y2xlcmsudDMuY29kZXMk";
export const CLERK_RELAY_JWT_TEMPLATE = "t3-relay";
export const RELAY_URL = "https://relay.t3.codes";

export const guestCloudConfigured = Boolean(
  CLERK_PUBLISHABLE_KEY && CLERK_RELAY_JWT_TEMPLATE && isReusablePairingAddress(RELAY_URL),
);
