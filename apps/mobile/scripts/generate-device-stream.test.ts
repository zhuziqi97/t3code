import * as NodeVM from "node:vm";
import { expect, it } from "vite-plus/test";
import {
  generateDeviceStreamScript,
  generatePreviewStreamScript,
} from "./generate-device-stream.mts";

it("loads both viewers on Android 12 WebView without Object.hasOwn", async () => {
  for (const [name, generate] of [
    ["T3DeviceStream", generateDeviceStreamScript],
    ["T3PreviewStream", generatePreviewStreamScript],
  ] as const) {
    const script = await generate();
    const result: unknown = NodeVM.runInNewContext(
      `delete Object.hasOwn;\n${script}\ntypeof ${name}.start`,
      {
        TextEncoder,
        TextDecoder,
        URL,
        AbortController,
        setTimeout,
        clearTimeout,
        performance,
        crypto,
      },
    );
    expect(result).toBe("function");
  }
});
