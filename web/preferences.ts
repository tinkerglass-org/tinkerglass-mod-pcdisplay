// The control room's preferences in the app's store for this panel, which is asynchronous and takes 1 KB a value: without the
// pinned runs, which last as long as the panel.
import type { PanelClient } from "#tg/panel";
import { PREFERENCES_KEY as KEY } from "../host/web/src/lib/ui-preferences.ts";
import type { AccelPref, CodecPref } from "./encoder.ts";

/** The choices for the browser's own stream, as last made in the panel. */
export interface StreamChoices { fps: number; mbps: number; codec: CodecPref; accel: AccelPref }
/** What the panel offers: its menus are made of these, and a stored value must be one of them. */
export const FPS: readonly number[] = [60, 100];
export const MBPS: readonly number[] = [10, 20, 40];
const STREAM_KEY = "browser-stream";
const CODECS: readonly CodecPref[] = ["auto", "h264", "hevc"];
const ACCELS: readonly AccelPref[] = ["auto", "hardware", "software"];

/** The last choices; `fallback` for each that was never made or is not offered any more. */
export async function loadChoices(client: Pick<PanelClient, "getPreference">, fallback: StreamChoices): Promise<StreamChoices> {
  try {
    const stored = JSON.parse(await client.getPreference(STREAM_KEY) ?? "{}") as Partial<Record<keyof StreamChoices, unknown>> | null;
    const pick = <T>(offered: readonly T[], value: unknown, other: T): T => offered.find((o) => o === value) ?? other;
    return {
      fps: pick(FPS, stored?.fps, fallback.fps),
      mbps: pick(MBPS, stored?.mbps, fallback.mbps),
      codec: pick(CODECS, stored?.codec, fallback.codec),
      accel: pick(ACCELS, stored?.accel, fallback.accel),
    };
  } catch { return fallback; }
}

export function saveChoices(client: Pick<PanelClient, "setPreference">, choices: StreamChoices): void {
  client.setPreference(STREAM_KEY, JSON.stringify(choices))
    .catch((e: Error) => console.warn(`pcdisplay: stream choices not kept: ${e.message}`));
}

export async function controlRoomStorage(client: Pick<PanelClient, "getPreference" | "setPreference">): Promise<Pick<Storage, "getItem" | "setItem">> {
  let stored = await client.getPreference(KEY).catch(() => null);
  return {
    getItem: () => stored,
    setItem: (_, value) => {
      const next = JSON.stringify({ ...JSON.parse(value) as object, pins: [] });
      if (next === stored) return;
      stored = next;
      client.setPreference(KEY, next).catch((e: Error) => console.warn(`pcdisplay: preferences not kept: ${e.message}`));
    },
  };
}
