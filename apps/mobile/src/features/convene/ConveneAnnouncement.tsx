import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import type { SavedConveneAccount } from "../connection/conveneAccountStorage";
import { PlatformError, PlatformFrame, PlatformGate, usePlatformData } from "./PlatformScreen";
import { ConveneIssueHeader } from "./ConveneIssueHeader";
import { ConveneBody } from "./ConveneIssueDetail";
import { announcementBody } from "./announcementBody";

type Params = { slug: string; title: string; accountKey: string };

export function ConveneAnnouncement({ route }: { route: { params: Params } }) {
  const gt = useGT();
  const navigation = useNavigation();
  return (
    <>
      <ConveneIssueHeader title={gt`Announcement`} onBack={() => navigation.goBack()} />
      <PlatformGate requiredAccountKey={route.params.accountKey}>
        {(account) => <Article account={account} {...route.params} />}
      </PlatformGate>
    </>
  );
}

function Article({ account, slug, title }: Params & { account: SavedConveneAccount }) {
  const result = usePlatformData(account.base + "/" + slug, async () => {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/i.test(slug)) throw new Error("Invalid announcement slug");
    const response = await fetch(account.base + "/announcements/posts/" + slug + "/", {
      credentials: "omit",
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    return announcementBody(await response.text());
  });
  return (
    <PlatformFrame loading={result.loading} refresh={() => void result.refresh()}>
      <Text accessibilityRole="header" className="font-t3-bold text-xl text-foreground">
        {title}
      </Text>
      {result.loading && !result.data && (
        <AppActivityIndicator colorClassName="accent-icon-muted" />
      )}
      {result.error !== undefined && (
        <PlatformError error={result.error} retry={() => void result.refresh()} />
      )}
      {result.data && <ConveneBody account={account} body={result.data} />}
    </PlatformFrame>
  );
}
