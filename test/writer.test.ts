import assert from "node:assert/strict";
import { test } from "node:test";
import { StreamWriter } from "../web/writer.ts";

test("slow USB bounds video, prioritizes control, and resumes at a keyframe", async () => {
  const sent: number[] = [];
  const releases: (() => void)[] = [];
  const writer = new StreamWriter(async (bytes) => {
    sent.push(bytes[0]);
    await new Promise<void>((resolve) => releases.push(resolve));
  });
  const frame = (value: number, keyframe = false) => writer.video(new Uint8Array([value]), keyframe);
  const pending = [frame(1, true)!, frame(2)!, frame(3)!, frame(4)!];
  assert.equal(writer.queuedVideo, 4);
  assert.equal(frame(5), null);
  assert.equal(writer.needsKeyframe, true);
  const control = writer.control(new Uint8Array([9]));
  releases.shift()!();
  await pending[0];
  assert.deepEqual(sent, [1, 9]);
  assert.equal(frame(6), null);
  const key = frame(7, true)!;
  assert.equal(writer.needsKeyframe, false);
  releases.shift()!();
  await control;
  for (const promise of pending.slice(1)) {
    releases.shift()!();
    await promise;
  }
  releases.shift()!();
  await key;
  assert.deepEqual(sent, [1, 9, 2, 3, 4, 7]);
  await writer.close();
});

test("USB failure rejects pending records and shutdown discards queued video", async () => {
  let fail!: (error: Error) => void;
  const writer = new StreamWriter(() => new Promise<void>((_resolve, reject) => { fail = reject; }));
  const active = writer.video(new Uint8Array([1]), true)!;
  const queued = writer.video(new Uint8Array([2]), false)!;
  const control = writer.control(new Uint8Array([3]));
  writer.discardVideo();
  await queued;
  fail(new Error("USB disconnected"));
  await assert.rejects(active, /USB disconnected/);
  await assert.rejects(control, /USB disconnected/);
  await assert.rejects(writer.control(new Uint8Array([4])), /USB disconnected/);
  await writer.close();
});

test("closing a stalled link cancels queued controls before the next session", { timeout: 5000 }, async () => {
  const sent: number[] = [];
  let release!: () => void;
  const writer = new StreamWriter(async bytes => {
    sent.push(bytes[0]);
    if (bytes[0] === 1) await new Promise<void>(resolve => { release = resolve; });
  });
  const active = writer.video(Uint8Array.of(1), true)!;
  const control = writer.control(Uint8Array.of(2));
  const queued = writer.video(Uint8Array.of(3), false)!;
  writer.close();
  writer.close();
  // the write is still stalled: the control must not wait for it
  await assert.rejects(control, /writer closed/);
  release();
  await Promise.all([active, queued]);
  assert.equal(writer.queuedVideo, 0);
  assert.deepEqual(sent, [1]);
});
