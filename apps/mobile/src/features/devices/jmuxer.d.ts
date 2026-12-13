declare module "jmuxer" {
  export default class JMuxer {
    constructor(options: {
      node: HTMLVideoElement;
      mode: "video";
      flushingTime: number;
      maxDelay: number;
      onReady: () => void;
      onUnsupportedCodec: () => void;
      onError: () => void;
    });
    feed(packet: { video: Uint8Array; duration: number; isLastVideoFrameComplete: boolean }): void;
    destroy(): void;
  }
}
