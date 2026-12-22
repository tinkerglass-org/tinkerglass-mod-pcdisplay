// The control room's preferences in the app's store for this panel, which is asynchronous and takes 1 KB a value: without the
// pinned runs, which last as long as the panel.
import type { PanelClient } from "#tg/panel";
import { PREFERENCES_KEY as KEY } from "../host/web/src/lib/ui-preferences.ts";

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
