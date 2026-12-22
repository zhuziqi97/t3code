import { useTranslate } from "../../i18n";
import { T, useGT } from "gt-react";

import { isElectron } from "../../env";
import { useDownloadBase } from "../convene/useDownloadBase";
import { conveneDownloadsPage } from "@t3tools/shared/cliRelease";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { QRCodeSvg } from "../ui/qr-code";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function MobileAppSettingsRow() {
  const t = useTranslate();
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const baseUrl = useDownloadBase();
  const downloadsUrl = conveneDownloadsPage(baseUrl);
  return (
    <SettingsRow
      {...searchableSetting("mobile-app", t)}
      description={
        downloadsUrl
          ? t("update.platform.mobileHelp")
          : baseUrl
            ? gt`An HTTPS Convene entry is required for the download QR code.`
            : t("update.platform.mobileConnect")
      }
      control={downloadsUrl ? <ConveneMobileDownloadButton url={downloadsUrl} /> : null}
    />
  );
}

export function ConveneMobileDownloadButton({ url }: { readonly url: string }) {
  const gt = useGT();
  const t = useTranslate();
  return (
    <Popover>
      <PopoverTrigger render={<Button size="sm" variant="outline" />}>
        <T>Download mobile app</T>
      </PopoverTrigger>
      <PopoverPopup align="end">
        <div className="flex flex-col items-center gap-3">
          <PopoverTitle>
            <T>Mobile app download</T>
          </PopoverTitle>
          <p className="text-xs text-muted-foreground">{t("update.platform.mobileHelp")}</p>
          <div className="rounded-lg bg-white p-1.5">
            <QRCodeSvg
              value={url}
              size={128}
              level="M"
              marginSize={2}
              title={gt`Mobile app download`}
            />
          </div>
          <Button
            size="sm"
            variant="outline"
            render={
              isElectron ? undefined : <a href={url} target="_blank" rel="noreferrer noopener" />
            }
            onClick={isElectron ? () => void window.desktopBridge?.openExternal(url) : undefined}
          >
            {t("update.platform.downloads")}
          </Button>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
