import { expect, it, vi } from "vite-plus/test";

import { sendTimPushTest } from "./test-convene-timpush.ts";

const input = {
  sdkAppId: "1400000001",
  administrator: "administrator",
  userSig: "test-user-sig",
  registrationId: "test-registration",
} as const;

it("sends one device a notification with its own tap receipt", async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ ActionStatus: "OK", ErrorCode: 0, TaskId: "vendor-task" }));
  const response = await sendTimPushTest(input, request);
  const [endpoint, options] = request.mock.calls[0]!;
  expect(String(endpoint)).toMatch(/^https:\/\/console\.tim\.qq\.com\/v4\/timpush\/batch\?/);
  expect(JSON.parse(String(options?.body))).toMatchObject({
    To_Account: [input.registrationId],
    DataId: response.testId,
    OfflinePushInfo: { PushFlag: 0, Ext: JSON.stringify({ testId: response.testId }) },
  });
  expect(response.taskId).toBe("vendor-task");
});

it("treats a device rejection inside an HTTP 200 response as a failure", async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({
      ActionStatus: "OK",
      ErrorCode: 0,
      TaskId: "vendor-task",
      ErrorList: [{ ErrorCode: 70107, To_Account: input.registrationId }],
    }),
  );
  await expect(sendTimPushTest(input, request)).rejects.toThrow(
    "TIMPush rejected the device (70107)",
  );
});
