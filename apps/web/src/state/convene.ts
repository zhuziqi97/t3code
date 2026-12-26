import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { createConveneEnvironmentAtoms } from "@t3tools/client-runtime/state/convene";
import { connectionAtomRuntime } from "../connection/runtime";

export const conveneEnvironment = createConveneEnvironmentAtoms(connectionAtomRuntime);

// The native revocation removes its routes before the unavailable thread can explain why.
export const revokedDesktopEnvironments = Atom.make<ReadonlySet<EnvironmentId>>(
  new Set<EnvironmentId>(),
).pipe(Atom.keepAlive);
