// The browser stream's encoder choice, kept in the app's store for this panel.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadEncoder, saveEncoder, type EncoderChoice } from "../web/preferences.ts";

const fallback: EncoderChoice = { codec: "auto", accel: "hardware" };
const store = (values: Record<string, string> = {}) => ({
  async getPreference(key: string) { return values[key] ?? null; },
  async setPreference(key: string, value: string) { values[key] = value; },
});

test("the encoder choice comes back on the next visit", async () => {
  const client = store();
  assert.deepEqual(await loadEncoder(client, fallback), fallback);
  saveEncoder(client, { codec: "h264", accel: "software" });
  assert.deepEqual(await loadEncoder(client, fallback), { codec: "h264", accel: "software" });
});

test("a stored choice that is not known, not readable or not available leaves the default", async () => {
  for (const [stored, want] of [
    ['{"codec":"av1","accel":"software"}', { codec: "auto", accel: "software" }],
    ["null", fallback], ["[]", fallback], ["{", fallback],
  ] as const) assert.deepEqual(await loadEncoder(store({ "browser-encoder": stored }), fallback), want);
  assert.deepEqual(await loadEncoder({ getPreference: async () => { throw new Error("no store"); } }, fallback), fallback);
});
