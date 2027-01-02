// The browser stream's choices, kept in the app's store for this panel.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadChoices, saveChoices, type StreamChoices } from "../web/preferences.ts";

const fallback: StreamChoices = { fps: 60, mbps: 20, codec: "auto", accel: "hardware" };
const store = (values: Record<string, string> = {}) => ({
  async getPreference(key: string) { return values[key] ?? null; },
  async setPreference(key: string, value: string) { values[key] = value; },
});

test("the stream choices come back on the next visit", async () => {
  const client = store();
  assert.deepEqual(await loadChoices(client, fallback), fallback);
  const chosen: StreamChoices = { fps: 100, mbps: 40, codec: "h264", accel: "software" };
  saveChoices(client, chosen);
  assert.deepEqual(await loadChoices(client, fallback), chosen);
});

test("a stored choice that is not offered, not readable or not available leaves the default", async () => {
  for (const [stored, want] of [
    ['{"codec":"av1","accel":"software"}', { ...fallback, accel: "software" }],
    ['{"fps":75,"mbps":"40","codec":"hevc"}', { ...fallback, codec: "hevc" }],
    ["null", fallback], ["[]", fallback], ["{", fallback],
  ] as const) assert.deepEqual(await loadChoices(store({ "browser-stream": stored }), fallback), want);
  assert.deepEqual(await loadChoices({ getPreference: async () => { throw new Error("no store"); } }, fallback), fallback);
});
