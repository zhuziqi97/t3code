import {
  DesktopConveneAccountSchema,
  DesktopConveneComputerSchema,
  DesktopConveneConnectionSchema,
  DesktopConveneOpenComputerSchema,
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

const RunnerId = Schema.String.check(Schema.isUUID());

export const open = DesktopIpc.makeIpcMethod({
  channel: Channels.OPEN_CONVENE_COMPUTER_CHANNEL,
  payload: DesktopConveneOpenComputerSchema,
  result: Schema.NullOr(DesktopConveneConnectionSchema),
  handler: (input) =>
    DesktopConveneAccount.pipe(
      Effect.flatMap((account) => account.open(input)),
      Effect.catchIf(
        (error) => error.denied === true,
        () => Effect.succeed(null),
      ),
    ),
});

export const close = DesktopIpc.makeIpcMethod({
  channel: Channels.CLOSE_CONVENE_COMPUTER_CHANNEL,
  payload: RunnerId,
  result: Schema.Void,
  handler: (runnerId) =>
    DesktopConveneAccount.pipe(Effect.flatMap((account) => account.close(runnerId))),
});
