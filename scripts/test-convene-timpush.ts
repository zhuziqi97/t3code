// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- This CLI reads local credentials and prints one test receipt.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";

interface TimPushTestInput {
  readonly sdkAppId: string;
  readonly administrator: string;
  readonly userSig: string;
  readonly registrationId: string;
}

type TimPushResponse = {
  readonly ActionStatus?: string;
  readonly ErrorCode?: number;
  readonly ErrorList?: ReadonlyArray<{ readonly ErrorCode?: number }>;
  readonly TaskId?: string;
};

export async function sendTimPushTest(input: TimPushTestInput, request = fetch) {
  if (
    !/^\d+$/.test(input.sdkAppId) ||
    Number(input.sdkAppId) <= 0 ||
    !input.administrator ||
    !input.userSig ||
    !input.registrationId
  ) {
    throw new Error(
      "Provide the TIMPush application, administrator UserSig and one RegistrationID.",
    );
  }

  const testId = NodeCrypto.randomUUID();
  const endpoint = new URL("https://console.tim.qq.com/v4/timpush/batch");
  endpoint.search = new URLSearchParams({
    sdkappid: input.sdkAppId,
    usersig: input.userSig,
    identifier: input.administrator,
    random: String(NodeCrypto.randomInt(2 ** 32)),
    contenttype: "json",
  }).toString();
  const response = await request(endpoint, {
    method: "POST",
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({
      From_Account: input.administrator,
      To_Account: [input.registrationId],
      MsgRandom: NodeCrypto.randomInt(2 ** 32),
      DataId: testId,
      OfflinePushInfo: {
        PushFlag: 0,
        Title: "C3 Code 推送测试",
        Desc: `点击通知核对编号 ${testId}`,
        Ext: JSON.stringify({ testId }),
      },
    }),
  }).catch(() => {
    throw new Error("Unable to reach the TIMPush API.");
  });
  if (!response.ok) {
    throw new Error(`TIMPush returned HTTP ${response.status}.`);
  }
  const result = (await response.json()) as TimPushResponse | null;
  if (result?.ErrorList?.length) {
    throw new Error(
      `TIMPush rejected the device (${result.ErrorList[0]?.ErrorCode ?? "unknown"}).`,
    );
  }
  if (result?.ActionStatus !== "OK" || result.ErrorCode !== 0 || !result.TaskId) {
    throw new Error(`TIMPush did not accept the request (${result?.ErrorCode ?? "unknown"}).`);
  }
  return { testId, taskId: result.TaskId };
}

if (import.meta.main) {
  try {
    const userSigFile = process.env.T3CODE_TIMPUSH_ADMIN_USER_SIG_FILE;
    if (!userSigFile || process.argv.length !== 3) {
      throw new Error(
        "Set T3CODE_TIMPUSH_ADMIN_USER_SIG_FILE and pass one RegistrationID to test-convene-timpush.ts.",
      );
    }
    const receipt = await sendTimPushTest({
      sdkAppId: process.env.T3CODE_TIMPUSH_SDK_APP_ID?.trim() ?? "",
      administrator: process.env.T3CODE_TIMPUSH_ADMINISTRATOR?.trim() || "administrator",
      userSig: (await NodeFSP.readFile(userSigFile, "utf8")).trim(),
      registrationId: process.argv[2]?.trim() ?? "",
    });
    console.log(JSON.stringify({ accepted: true, ...receipt }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "TIMPush test failed.");
    process.exitCode = 1;
  }
}
