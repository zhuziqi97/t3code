import { expect, it } from "vite-plus/test";
import { gatherTrickle } from "./convenePeerIce.ts";

it("serializes candidate batches and snapshots the last mapping even when completion arrives first", async () => {
  const host = "candidate:1 1 udp 100 192.0.2.1 4000 typ host";
  const first = "candidate:2 1 udp 90 192.0.2.2 4001 typ srflx";
  const last = "candidate:3 1 udp 80 192.0.2.3 4002 typ srflx";
  let sdp = `a=mid:0\r\na=${host}\r\n`;
  let candidate!: (line: string, mid: string) => void;
  let gather!: (state: string) => void;
  const controller = new AbortController();
  const ice = await gatherTrickle(
    {
      localDescription: () => ({ type: "offer", sdp }),
      onLocalCandidate: (callback) => {
        candidate = callback;
      },
      onGatheringStateChange: (callback) => {
        gather = callback;
      },
    },
    controller.signal,
    () => candidate(`a=${host}`, "0"),
  );
  const firstSent = Promise.withResolvers<void>();
  const accepted = Promise.withResolvers<void>();
  const batches: unknown[] = [];
  candidate(`a=${first}`, "0");
  const complete = ice.upload(async (seq, candidates, end) => {
    batches.push({ seq, candidates, end });
    if (seq === 1) {
      firstSent.resolve();
      await accepted.promise;
    }
  });
  await firstSent.promise;
  sdp += `a=${first}\r\na=${last}\r\n`;
  gather("complete");
  candidate(last, "0");
  expect(batches).toHaveLength(1);
  accepted.resolve();
  await complete;
  expect(batches).toEqual([
    { seq: 1, candidates: [{ candidate: first, mid: "0" }], end: false },
    { seq: 2, candidates: [{ candidate: last, mid: "0" }], end: true },
  ]);
});
