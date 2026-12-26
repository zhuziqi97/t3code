import {
  connectionRouteId,
  connectionRoutes,
  isConveneRoute,
} from "@t3tools/client-runtime/connection";
import { allowsPreviewTunnel } from "@t3tools/contracts/managedPolicy";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "~/connection/catalog";
import { environmentAtomList } from "~/state/environmentAtomList";
import { environmentServerConfigsAtom } from "~/state/server";
import { environmentSession } from "~/state/session";

import { tunnelsEnvironmentLoopback } from "./browserTargetResolver";

const previewRouteAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const entry = get(environmentCatalog.catalogValueAtom).entries.get(environmentId);
    const prepared = Option.getOrNull(
      get(environmentSession.preparedConnectionValueAtom(environmentId)),
    );
    const target = prepared?.target ?? entry?.target;
    const route =
      entry &&
      target &&
      connectionRoutes(entry).find(
        (candidate) => connectionRouteId(candidate.target) === connectionRouteId(target),
      );
    return { target, convene: route !== undefined && isConveneRoute(route) };
  }),
);

export const convenePreviewSessionAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get) => environmentId !== null && get(previewRouteAtom(environmentId)).convene),
);

export const previewTunnelAvailableAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get) => {
    if (environmentId === null) return false;
    const { target, convene } = get(previewRouteAtom(environmentId));
    if (convene || !tunnelsEnvironmentLoopback(target)) return false;
    const config = get(environmentServerConfigsAtom).get(environmentId);
    return config !== undefined && allowsPreviewTunnel(config);
  }),
);

export const previewTunnelAvailabilityAtom = environmentAtomList(
  "preview:tunnel-availability",
  previewTunnelAvailableAtom,
);
