// oxlint-disable effecttsgo/global-timers -- The native PeerConnection and its deadlines share the caller's AbortSignal.
import type { PeerConnection } from "node-datachannel";

const udp = /^candidate:\S+ 1 udp \d+ \S+ [1-9]\d* typ (?:host|srflx|prflx)\b/iu;

type Candidate = { candidate: string; mid: string };

export async function gatherTrickle(
  pc: Pick<PeerConnection, "localDescription" | "onLocalCandidate" | "onGatheringStateChange">,
  signal: AbortSignal,
  start: () => void,
) {
  signal.throwIfAborted();
  const started = performance.now();
  const pending = new Map<string, string>();
  let changed = Promise.withResolvers<void>();
  let sealedAt: number | undefined;
  const timer = setTimeout(seal, 3000);
  function abort() {
    clearTimeout(timer);
    changed.resolve();
  }
  function seal() {
    if (sealedAt !== undefined || signal.aborted) return;
    sealedAt = performance.now();
    clearTimeout(timer);
    // Native gathering can complete before the last candidate callback runs.
    const sdp = pc.localDescription()?.sdp ?? "";
    const mid = sdp.match(/^a=mid:(\S+)/mu)?.[1];
    if (mid) {
      for (const line of sdp.split(/\r?\n/u)) {
        if (line.startsWith("a=") && udp.test(line.slice(2))) pending.set(line.slice(2), mid);
      }
    }
    changed.resolve();
  }
  signal.addEventListener("abort", abort, { once: true });
  pc.onLocalCandidate((line, mid) => {
    const candidate = line.replace(/^a=/u, "").trim();
    if (sealedAt !== undefined || signal.aborted || !udp.test(candidate)) return;
    pending.set(candidate, mid);
    changed.resolve();
  });
  pc.onGatheringStateChange((state) => {
    if (state === "complete") seal();
  });
  start();
  await changed.promise;
  signal.throwIfAborted();
  const sdp = pc.localDescription()?.sdp;
  const sent = new Set(
    sdp
      ?.split(/\r?\n/u)
      .filter((line) => line.startsWith("a=candidate:"))
      .map((line) => line.slice(2)),
  );
  if (!sdp || !Array.from(sent).some((candidate) => udp.test(candidate)))
    throw new Error("Missing local UDP candidate");
  const offered = performance.now();
  return {
    sdp,
    seal,
    get savedMs() {
      return Math.max(0, Math.min(started + 3000, sealedAt ?? started) - offered);
    },
    async upload(send: (seq: number, candidates: Candidate[], end: boolean) => Promise<void>) {
      let seq = 0;
      while (true) {
        await changed.promise;
        signal.throwIfAborted();
        changed = Promise.withResolvers<void>();
        const candidates: Candidate[] = [];
        for (const [candidate, mid] of pending) {
          if (!sent.has(candidate)) {
            sent.add(candidate);
            candidates.push({ candidate, mid });
          }
        }
        pending.clear();
        const end = sealedAt !== undefined;
        if (end || candidates.length) await send(++seq, candidates, end);
        if (end) {
          signal.removeEventListener("abort", abort);
          return;
        }
      }
    },
  };
}
