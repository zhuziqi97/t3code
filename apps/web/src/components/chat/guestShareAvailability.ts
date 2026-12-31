import { canShareWithGuest } from "@t3tools/client-runtime/state/guest-share";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { environmentPresentations } from "~/state/presentation";
import { serverEnvironment } from "~/state/server";

export const canShareWithGuestAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    return (
      hasCloudPublicConfig() &&
      canShareWithGuest(
        get(serverEnvironment.createGuestShare.permissionAtom(environmentId)),
        get(environmentPresentations.serverConfigsAtom).get(environmentId),
      )
    );
  }).pipe(Atom.withLabel(`guest-share:available:${environmentId}`)),
);
