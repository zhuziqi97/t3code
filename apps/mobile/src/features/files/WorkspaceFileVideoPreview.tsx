import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MediaVideoPlayer } from "../../components/MediaVideoPlayer";
import type { MediaVideoPreviewSource } from "../../lib/videoPreviewSource";

export function WorkspaceFileVideoPreview(props: {
  readonly name: string;
  readonly thumbnailKey: string;
  readonly uri: string | null;
  readonly source: MediaVideoPreviewSource | null;
  readonly resolvePlaybackUri: () => Promise<string | null>;
}) {
  const uri = props.uri;
  const insets = useSafeAreaInsets();

  return (
    <View
      className="flex-1 items-center justify-center bg-sheet px-4 pt-4"
      style={{ paddingBottom: Math.max(insets.bottom, 16) }}
    >
      <MediaVideoPlayer
        uri={uri}
        resolvePlaybackUri={props.resolvePlaybackUri}
        name={props.name}
        thumbnailKey={props.thumbnailKey}
        fitToVideo
        hideMoreActions
        actionsSource={props.source?.actionsSource}
      />
    </View>
  );
}
