/** The fork's installed identity is separate from upstream and its development builds. */
export const CONVENE_DESKTOP_IDENTITY = {
  name: "C3 Code",
  appId: "tech.ziqi.c3code",
  executableName: "c3-code",
  homeDirectoryName: ".c3-code",
  electronUserDataName: "c3-code",
  developmentUserDataName: "t3code-convene-dev",
  scheme: "t3code-convene",
  developmentScheme: "t3code-convene-dev",
} as const;

export const LEGACY_CONVENE_DESKTOP_IDENTITY = {
  name: "T3 Code for Convene",
  executableName: "t3code-convene",
  homeDirectoryName: ".convene-code",
  electronUserDataName: "t3code-convene-v2",
} as const;

// Release packaging rewrites package versions; this records the fixed upstream input.
export const CONVENE_UPSTREAM_VERSION = "0.1.15";

/** Default fork release for the checked-out upstream base. Explicit artifact versions override it. */
export function resolveConveneVersion(upstreamVersion: string): string {
  if (upstreamVersion.includes("-")) return upstreamVersion;
  return `${upstreamVersion}-1`;
}

export const CONVENE_SOURCE_REPOSITORY_URL = "https://github.com/zhuziqi97/t3code";
export const CONVENE_FEEDBACK_MODULE_PATH = "zzq/software-factory/t3code";
