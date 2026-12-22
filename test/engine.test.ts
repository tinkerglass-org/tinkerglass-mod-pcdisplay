import assert from "node:assert/strict";
import { test } from "node:test";
import type { HostProgram } from "#tg/panel";
import { Engine, Frames } from "../web/engine.ts";

const frame = (...body: number[]) => Uint8Array.from([0, 0, 0, body.length, ...body]);

/** A program whose output the test writes; it ends at the end of its input, unless it hangs. */
function program({ hangs = false } = {}) {
  let out!: ReadableStreamDefaultController<Uint8Array>, err!: ReadableStreamDefaultController<Uint8Array>, exit!: (code: number | null) => void;
  const got: number[][] = [];
  const state = { killed: false };
  const end = (code: number | null) => { out.close(); err.close(); exit(code); };
  const p: HostProgram = {
    stdin: new WritableStream({ write: (b) => { got.push([...b]); }, close: () => { if (!hangs) end(0); } }),
    stdout: new ReadableStream({ start: (c) => { out = c; } }), stderr: new ReadableStream({ start: (c) => { err = c; } }),
    exited: new Promise((ok) => { exit = ok; }),
    kill: async () => { if (!state.killed) { state.killed = true; end(null); } },
  };
  return { p, got, state, end, say: (b: Uint8Array) => out.enqueue(b), complain: (s: string) => err.enqueue(new TextEncoder().encode(s)) };
}

test("frames are cut from any split of the stream", () => {
  const bytes = Uint8Array.from([...frame(1, 2, 3), ...frame(4), ...frame(5, 6)]);
  for (let size = 1; size <= bytes.length; size++) {
    const f = new Frames(), out: number[][] = [];
    for (let i = 0; i < bytes.length; i += size) out.push(...f.push(bytes.subarray(i, i + size)).map((x) => [...x]));
    assert.deepEqual(out, [[...frame(1, 2, 3)], [...frame(4)], [...frame(5, 6)]], `pieces of ${size}`);
  }
  assert.throws(() => new Frames().push(new TextEncoder().encode("Usage: eyepiece-pc")), /something else/);
});

test("messages go both ways, and stopping ends the program by its input", async () => {
  const t = program(), e = new Engine(t.p), seen: unknown[] = [];
  let closed = 0;
  e.addEventListener("message", (m) => seen.push([...new Uint8Array(m.data as ArrayBuffer)]));
  e.addEventListener("close", () => { closed++; });
  e.send(frame(9));
  t.say(Uint8Array.from([...frame(1), ...frame(2)]));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual([seen, t.got], [[[...frame(1)], [...frame(2)]], [[...frame(9)]]]);
  await e.stop();
  assert.deepEqual([await e.ended, closed, e.readyState, t.state.killed], ["", 1, 3, false]);
});

test("a program that fails leaves the last thing it said", async () => {
  const t = program(), e = new Engine(t.p);
  t.complain("[eyepiece-pc] starting\n[eyepiece-pc] RPC error: no config directory\n");
  t.end(1);
  assert.equal(await e.ended, "[eyepiece-pc] RPC error: no config directory");
  const silent = program(), s = new Engine(silent.p);
  silent.end(127);
  assert.equal(await s.ended, "eyepiece-pc ended with code 127");
});

test("output that is no protocol ends the program", async () => {
  const t = program(), e = new Engine(t.p);
  t.say(new TextEncoder().encode("Usage: eyepiece-pc"));
  assert.match(await e.ended, /something else/);
  assert.ok(t.state.killed);
});

test("a program that ignores the end of its input is killed", { timeout: 6000 }, async () => {
  const t = program({ hangs: true }), e = new Engine(t.p);
  await e.stop();
  assert.ok(t.state.killed);
});
