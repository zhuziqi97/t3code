import { useTranslate } from "../../i18n";
import { msg, T, useGT, useMessages, Var } from "gt-react";

import { isElectron } from "../../env";
import { useDesktopUpdateState } from "../../state/desktopUpdate";
import { conveneDownloadsPage } from "../convene/conveneDownloads";
import { AndroidIcon, AppleIcon } from "../Icons";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { QRCodeSvg } from "../ui/qr-code";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const stores = [
  {
    label: msg("iPhone and iPad"),
    store: "App Store",
    url: "https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824",
    Icon: AppleIcon,
  },
  {
    label: "Android",
    store: "Google Play",
    url: "https://play.google.com/store/apps/details?id=com.t3tools.t3code",
    Icon: AndroidIcon,
  },
];

export function MobileAppSettingsRow() {
  const t = useTranslate();
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const baseUrl = useDesktopUpdateState()?.convene?.baseUrl;
  const downloadsUrl = conveneDownloadsPage(baseUrl);
  if (isElectron) {
    return (
      <SettingsRow
        {...searchableSetting("mobile-app", t)}
        description={
          downloadsUrl
            ? gt`Download the mobile app, then authorize it separately.`
            : baseUrl
              ? gt`An HTTPS Convene entry is required for the download QR code.`
              : t("update.platform.connectFirst")
        }
        control={downloadsUrl ? <ConveneMobileDownloadButton url={downloadsUrl} /> : null}
      />
    );
  }
  return (
    <SettingsRow
      {...searchableSetting("mobile-app", t)}
      description={t("about.mobile.description")}
      control={
        <div className="flex items-center gap-2">
          {stores.map(({ label, store, url, Icon }) => (
            <Popover key={store}>
              <PopoverTrigger render={<Button size="sm" variant="outline" />}>
                <Icon />
                {m(label)}
              </PopoverTrigger>
              <PopoverPopup align="end">
                <div className="flex flex-col items-center gap-3">
                  <PopoverTitle>{store}</PopoverTitle>
                  <p className="text-xs text-muted-foreground">
                    <T>Scan with your phone camera.</T>
                  </p>
                  <div className="rounded-lg bg-white p-1.5">
                    <QRCodeSvg
                      value={url}
                      size={128}
                      level="M"
                      marginSize={1}
                      title={gt`${{ store }} link`}
                    />
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    render={<a href={url} target="_blank" rel="noreferrer noopener" />}
                  >
                    <T>
                      Open <Var>{store}</Var>
                    </T>
                  </Button>
                </div>
              </PopoverPopup>
            </Popover>
          ))}
        </div>
      }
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
          <p className="text-xs text-muted-foreground">
            <T>Scan with your phone camera.</T>
          </p>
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
            onClick={() => void window.desktopBridge?.openExternal(url)}
          >
            {t("update.platform.downloads")}
          </Button>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
