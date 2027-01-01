// The control room's preferences in the app's store for this panel, which is asynchronous and takes 1 KB a value: without the
// pinned runs, which last as long as the panel.
import type { PanelClient } from "#tg/panel";
import { PREFERENCES_KEY as KEY } from "../host/web/src/lib/ui-preferences.ts";
import type { AccelPref, CodecPref } from "./encoder.ts";

/** What the browser's own stream encodes with, as last chosen. */
export interface EncoderChoice { codec: CodecPref; accel: AccelPref }
const ENCODER_KEY = "browser-encoder";
const CODECS: readonly string[] = ["auto", "h264", "hevc"] satisfies CodecPref[];
const ACCELS: readonly string[] = ["auto", "hardware", "software"] satisfies AccelPref[];

/** The last choice; `fallback` for what was never chosen or is not known any more. */
export async function loadEncoder(client: Pick<PanelClient, "getPreference">, fallback: EncoderChoice): Promise<EncoderChoice> {
  try {
    const stored = JSON.parse(await client.getPreference(ENCODER_KEY) ?? "{}") as Partial<EncoderChoice> | null;
    return {
      codec: CODECS.includes(stored?.codec as string) ? stored!.codec! : fallback.codec,
      accel: ACCELS.includes(stored?.accel as string) ? stored!.accel! : fallback.accel,
    };
  } catch { return fallback; }
}

export function saveEncoder(client: Pick<PanelClient, "setPreference">, { codec, accel }: EncoderChoice): void {
  client.setPreference(ENCODER_KEY, JSON.stringify({ codec, accel }))
    .catch((e: Error) => console.warn(`pcdisplay: encoder choice not kept: ${e.message}`));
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
