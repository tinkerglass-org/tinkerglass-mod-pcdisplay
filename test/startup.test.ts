import assert from "node:assert/strict";
import { test } from "node:test";
import { startStream, type StreamOptions } from "../web/stream.ts";
import { EP_VERSION } from "../web/wire.ts";

test("USB loss during Info or Configure releases each stream exactly once", async t => {
  let closed = 0, stopped = 0, encoderClosed = 0;
  const browser = {
    window: globalThis,
    VideoEncoder: class {
      static async isConfigSupported() { return { supported: true }; }
      readonly callbacks: VideoEncoderInit;
      constructor(callbacks: VideoEncoderInit) { this.callbacks = callbacks; }
      configure() {}
      encode() { this.callbacks.output({} as EncodedVideoChunk); }
      close() { encoderClosed++; }
    },
    OffscreenCanvas: class { getContext() { return { fillRect() {} }; } },
    VideoFrame: class { close() {} },
  };
  for (const [key, value] of Object.entries(browser)) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (saved) Object.defineProperty(globalThis, key, saved);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  let configured = false;
  let announce = false;
  let sends = 0;
  let disconnect!: () => void;
  const configuring = new Promise<void>(resolve => { disconnect = resolve; });
  const stream = {
    async open() {},
    async send() {
      if (configured && ++sends === 2) disconnect();
    },
    async recv() {
      if (announce) {
        announce = false;
        const info = Buffer.from("0000000fda030c080010800f18b80820023024", "hex");
        info[8] = EP_VERSION;
        return info;
      }
      if (configured) await configuring;
      throw new Error("unplugged");
    },
    async close() { closed++; },
  };
  const options = {
    client: { stream, async launch() { return { pid: 1 }; } },
    capture: { timeOrigin: null, async stop() { stopped++; } },
    fps: 60, bitrate: 20e6, codec: "auto", accel: "auto",
  } as unknown as StreamOptions;
  await assert.rejects(startStream(options), /USB connection ended/);
  assert.deepEqual([closed, stopped, encoderClosed], [1, 1, 1]);
  configured = announce = true;
  await assert.rejects(startStream(options), /USB connection ended/);
  assert.equal(sends, 2);
  assert.deepEqual([closed, stopped, encoderClosed], [2, 2, 2]);

  const controller = new AbortController();
  stream.open = async () => { controller.abort(new Error("panel closed")); };
  stream.close = async () => { closed++; throw new Error("USB gone"); };
  await assert.rejects(startStream({ ...options, signal: controller.signal }), /panel closed/);
  assert.deepEqual([closed, stopped, encoderClosed], [3, 3, 3]);
});

test("closing the panel during screen selection releases the returned capture once", async () => {
  let stopped = 0;
  const options = {
    capture: { async stop() { stopped++; throw new Error("already disconnected"); } },
    signal: AbortSignal.abort(new Error("panel closed")),
  } as unknown as StreamOptions;
  await assert.rejects(startStream(options), /panel closed/);
  assert.equal(stopped, 1);
});
