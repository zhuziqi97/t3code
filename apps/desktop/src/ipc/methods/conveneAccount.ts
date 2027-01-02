import {
  DesktopConveneAccountSchema,
  DesktopConveneComputerSchema,
  DesktopConveneOpenComputerSchema,
  DesktopConveneOpenResultSchema,
} from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { DesktopConveneAccount } from "../../app/DesktopConveneAccount.ts";
import * as Channels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const get = DesktopIpc.makeIpcMethod({
  channel: Channels.GET_CONVENE_ACCOUNT_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(DesktopConveneAccountSchema),
  handler: () => DesktopConveneAccount.pipe(Effect.flatMap((account) => account.get)),
});

export const signIn = DesktopIpc.makeIpcMethod({
  channel: Channels.SIGN_IN_CONVENE_CHANNEL,
  payload: Schema.String.check(Schema.isMaxLength(2_048)),
  result: Schema.NullOr(DesktopConveneAccountSchema),
  handler: (base) => DesktopConveneAccount.pipe(Effect.flatMap((account) => account.signIn(base))),
});

export const cancelSignIn = DesktopIpc.makeIpcMethod({
  channel: Channels.CANCEL_CONVENE_SIGN_IN_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: () => DesktopConveneAccount.pipe(Effect.flatMap((account) => account.cancelSignIn)),
});

export const signOut = DesktopIpc.makeIpcMethod({
  channel: Channels.SIGN_OUT_CONVENE_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: () => DesktopConveneAccount.pipe(Effect.flatMap((account) => account.signOut)),
});

export const list = DesktopIpc.makeIpcMethod({
  channel: Channels.LIST_CONVENE_COMPUTERS_CHANNEL,
  payload: Schema.Void,
  result: Schema.Array(DesktopConveneComputerSchema),
  handler: () => DesktopConveneAccount.pipe(Effect.flatMap((account) => account.list)),
});

export const open = DesktopIpc.makeIpcMethod({
  channel: Channels.OPEN_CONVENE_COMPUTER_CHANNEL,
  payload: DesktopConveneOpenComputerSchema,
  result: DesktopConveneOpenResultSchema,
  handler: (input) =>
    DesktopConveneAccount.pipe(
      Effect.flatMap((account) => account.open(input)),
      Effect.catch((error) => {
        if (error.denied) return Effect.succeed(null);
        if (error.unavailableAt) return Effect.succeed({ unavailableAt: error.unavailableAt });
        return Effect.fail(error);
      }),
    ),
});

export const close = DesktopIpc.makeIpcMethod({
  channel: Channels.CLOSE_CONVENE_COMPUTER_CHANNEL,
  payload: Schema.Struct({
    runnerId: Schema.String.check(Schema.isUUID()),
    expectedHttpBaseUrl: Schema.optional(Schema.String),
  }),
  result: Schema.Void,
  handler: ({ runnerId, expectedHttpBaseUrl }) =>
    DesktopConveneAccount.pipe(
      Effect.flatMap((account) => account.close(runnerId, expectedHttpBaseUrl)),
    ),
});

export const setGrant = DesktopIpc.makeIpcMethod({
  channel: Channels.SET_CONVENE_GRANT_CHANNEL,
  payload: Schema.Struct({
    runnerId: Schema.String.check(Schema.isUUID()),
    expectedDeviceId: Schema.String,
    allow: Schema.Boolean,
  }),
  result: Schema.Void,
  handler: (input) =>
    DesktopConveneAccount.pipe(Effect.flatMap((account) => account.setGrant(input))),
});

export const network = DesktopIpc.makeIpcMethod({
  channel: Channels.CONVENE_NETWORK_CHANNEL,
  payload: Schema.Boolean,
  result: Schema.Void,
  handler: (online) =>
    DesktopConveneAccount.pipe(Effect.flatMap((account) => account.network(online))),
});
