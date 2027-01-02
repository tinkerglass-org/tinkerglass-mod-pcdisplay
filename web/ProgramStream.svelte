<script module lang="ts">
  // One program runs at a time: a start right after leaving this mode waits for the old one to end.
  let leaving: Promise<unknown> = Promise.resolve();
  /** Resolves when the program of a panel that left this mode has ended. */
  export const programEnded = () => leaving;
</script>

<script lang="ts">
  // The PC Display program, run by the desktop app for this panel (`pcdisplay --rpc`): its controls, in the app's look.
  import { onDestroy, onMount } from "svelte";
  import type { PanelClient } from "#tg/panel";
  import ControlRoom from "../host/web/src/lib/ControlRoom.svelte";
  import { RpcClient } from "../host/web/src/lib/rpc.ts";
  import { Engine } from "./engine.ts";
  import { programPhase, type Phase } from "./mode.ts";
  import { controlRoomStorage } from "./preferences.ts";

  let { client, onphase }: { client: PanelClient; onphase: (phase: Phase) => void } = $props();

  let engine = $state.raw<{ socket: Engine; storage: Pick<Storage, "getItem" | "setItem"> } | null>(null);
  let launching = $state(false);
  let note = $state("");
  let closed = false;

  async function start() {
    note = ""; launching = true; onphase("starting");
    try {
      await leaving;
      if (closed) return;
      const storage = await controlRoomStorage(client);
      const socket = new Engine(await client.launchHost!(["--rpc"]));
      if (closed) { leaving = socket.stop(); return; }
      engine = { socket, storage };
      void socket.ended.then((why) => { engine = null; note = why; if (!closed) onphase("idle"); });
    } catch (e) {
      note = e instanceof Error ? e.message : String(e);
      if (!closed) onphase("idle");
    } finally {
      launching = false;
    }
  }

  onMount(() => void start());
  onDestroy(() => { closed = true; if (engine) leaving = engine.socket.stop(); });

  /** The panel's frame may not use the clipboard API. */
  async function copy(text: string) {
    const area = document.createElement("textarea");
    area.value = text;
    document.body.append(area);
    area.select();
    const done = document.execCommand("copy");
    area.remove();
    if (!done) throw new Error("the browser refused");
  }
</script>

{#if engine}
  {@const { socket, storage } = engine}
  <div class="stack room">
    <ControlRoom
      createClient={(onEvent, onStatus) => new RpcClient(onEvent, onStatus, socket)}
      {storage}
      {copy}
      onphase={(phase) => onphase(programPhase(phase))}
    />
    <div class="row between">
      <p class="small muted">PC Display runs on this computer and ends with this panel.</p>
      <button class="ghost" onclick={() => void socket.stop()}>Close PC Display</button>
    </div>
  </div>
{:else if launching}
  <div class="note info small" role="status"><strong>Starting PC Display…</strong><span>The first start downloads the program and asks once.</span></div>
{:else}
  <div class="stack">
    {#if note}<div class="note warn small" role="alert"><strong>PC Display is not running.</strong><span>{note}</span></div>{/if}
    <div class="row"><button class="primary" onclick={start}>Start PC Display</button></div>
  </div>
{/if}

<style>
  .room { min-width: 0; }
</style>
