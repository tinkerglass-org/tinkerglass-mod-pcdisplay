<script lang="ts">
  // PC Display panel: use the goggles as a PC monitor. Two ways to stream, picked here: the PC Display program (the
  // desktop app runs it; lower latency, any GPU, opentrack output) or this page (the app captures the screen, WebCodecs
  // encodes it). One stream at a time.
  import { onMount, tick } from "svelte";
  import type { PanelClient } from "#tg/panel";
  import BrowserStream from "./BrowserStream.svelte";
  import { MODE_KEY, resolveMode, type Mode, type Phase } from "./mode.ts";
  import ProgramStream, { programEnded } from "./ProgramStream.svelte";

  let { client }: { client: PanelClient } = $props();
  const hasProgram = $derived(!!client.launchHost);

  // undefined until the saved choice is read
  let mode = $state<Mode | undefined>();
  // the mode being switched to, while the program of the old one ends
  let next = $state<Mode | undefined>();
  let phase = $state<Phase>("idle");
  let note = $state("");

  onMount(async () => {
    mode = resolveMode(await client.getPreference(MODE_KEY).catch(() => null), hasProgram);
  });

  async function choose(chosen: Mode) {
    client.setPreference(MODE_KEY, chosen).catch((e: Error) => { note = `Choice not kept: ${e.message}`; });
    next = chosen;
    mode = undefined;
    await tick();
    await programEnded().catch(() => {});
    phase = "idle";
    mode = next;
    next = undefined;
  }

  // a stream that runs or starts holds the one stream: leaving the mode would end it
  const switching = $derived(phase !== "idle");
  const pill = $derived(
    phase === "streaming" ? { tone: "ok", text: "Streaming" }
    : phase === "starting" ? { tone: "warn", text: "Starting" }
    : { tone: "idle", text: "Idle" },
  );
</script>

<div class="stack pc">
  {#if hasProgram}
    <section class="card flat mode" aria-labelledby="pc-mode-label">
      <div class="row between">
        <label class="field">
          <span class="eyebrow" id="pc-mode-label">Streaming mode</span>
          <select
            id="pc-mode"
            value={mode ?? next}
            disabled={mode === undefined || switching}
            onchange={(e) => void choose(e.currentTarget.value as Mode)}
          >
            <option value="program">PC Display program</option>
            <option value="browser">This page (browser capture)</option>
          </select>
        </label>
        <span class="pill {pill.tone}" role="status"><span class="dot" class:live={phase === "streaming"}></span>{pill.text}</span>
      </div>
      <p class="small muted">
        {#if mode === "program"}
          Runs the PC Display program on this computer, which captures the screen with the GPU and encodes it with low latency.
          It adds statistics, picture-in-picture, transparency and opentrack head tracking.
        {:else if mode === "browser"}
          Streams a screen or window of this computer from the page. A quick way to try it; the program has lower latency and works with any GPU.
        {/if}
        {#if switching}Stop the stream to switch.{/if}
      </p>
    </section>
  {:else}
    <div class="row between">
      <p class="small muted">
        Streams a screen or window of this computer from the page. A quick way to try it. For lower latency and any GPU, open this
        panel in the tinkerglass desktop app, or run <code>tg run pcdisplay</code>.
      </p>
      <span class="pill {pill.tone}" role="status"><span class="dot" class:live={phase === "streaming"}></span>{pill.text}</span>
    </div>
  {/if}

  {#if mode === "program"}
    <ProgramStream {client} onphase={(p) => (phase = p)} />
  {:else if mode === "browser"}
    <BrowserStream {client} onphase={(p) => (phase = p)} />
  {/if}
  {#if note}<div class="small muted" role="status">{note}</div>{/if}
</div>

<style>
  .pc { min-width: 0; }
  .mode { gap: 10px; }
  .field { display: grid; gap: 6px; min-width: 0; }
  select { min-width: min(320px, 100%); }
</style>
