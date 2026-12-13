import { useMessages } from "gt-react-native";
import { AppBar } from "../../components/ui/AppBar";
import { CONVENE_ISSUES_LABEL } from "../layout/workspace/navigation-tab-order";

export function ConveneIssueHeader({
  onBack,
  title,
}: {
  readonly title?: string;
  readonly onBack: () => void;
}) {
  const m = useMessages();
  return <AppBar title={title ?? m(CONVENE_ISSUES_LABEL)} onBack={onBack} />;
}
