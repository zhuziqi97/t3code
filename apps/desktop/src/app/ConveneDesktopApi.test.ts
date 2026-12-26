import { expect, it, vi } from "vite-plus/test";
import { conveneDesktopApi } from "./ConveneDesktopApi.ts";

it("distinguishes revoked desktop credentials from an intermediary or permission denial", async () => {
  const account = {
    base: "https://qa.invalid",
    deviceId: "be03eac9-150e-4d78-99ad-02906fd650fd",
    username: "Owner",
    displayName: null,
    refreshToken: "refresh",
  };
  const api = conveneDesktopApi(account.base);
  const failure = { success: false, error: { code: "AUTH_INVALID_CREDENTIALS" } };
  using _responses = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("unexpected request"))
    .mockResolvedValueOnce(new Response("Unauthorized", { status: 401 }))
    .mockResolvedValueOnce(Response.json(failure, { status: 403 }))
    .mockResolvedValueOnce(Response.json(failure, { status: 401 }));
  await expect(api.refresh(account)).rejects.toMatchObject({ invalidCredentials: false });
  await expect(api.refresh(account)).rejects.toMatchObject({ invalidCredentials: false });
  await expect(api.refresh(account)).rejects.toMatchObject({ invalidCredentials: true });
});
