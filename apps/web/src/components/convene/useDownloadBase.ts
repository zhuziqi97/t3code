import { useEnvironmentQuery } from "../../state/query";
import { isElectron } from "../../env";
import { conveneEnvironment } from "../../state/convene";
import { useDesktopUpdateState } from "../../state/desktopUpdate";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { webBasePath } from "../../webBasePath";
import { mountedConveneBase } from "./conveneDownloads";

export function useDownloadBase() {
  const id = usePrimaryEnvironmentId();
  const desktop = useDesktopUpdateState();
  const mounted = mountedConveneBase(window.location.origin, webBasePath());
  const status = useEnvironmentQuery(
    !isElectron && !mounted && id
      ? conveneEnvironment.status({ environmentId: id, input: {} })
      : null,
  );
  if (isElectron) return desktop?.convene?.baseUrl;
  return mounted ?? status.data?.baseUrl;
}
