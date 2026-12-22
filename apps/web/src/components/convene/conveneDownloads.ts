import { conveneDownloadsPage } from "@t3tools/shared/cliRelease";
import { webBasePath } from "../../webBasePath";

export function mountedConveneBase(origin: string, path: string): string | null {
  const mount = /^(.*)\/(?:client-web|clients)\/[^/]+$/u.exec(path);
  return mount ? origin + mount[1] : null;
}

export function hostedDownloadUrl() {
  return conveneDownloadsPage(mountedConveneBase(window.location.origin, webBasePath()));
}
