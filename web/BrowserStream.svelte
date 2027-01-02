<script lang="ts">
  // Stream this computer's screen to the goggles from the page: the app captures it, WebCodecs encodes it (H.264/H.265),
  // and the bridge gets it over a link stream started through the control link. Optional head tracking.
  import { onDestroy, onMount } from "svelte";
  import type { PanelClient } from "#tg/panel";
  import { describe, refusal, type AccelPref, type CodecPref, type Selection } from "./encoder.ts";
  import type { Phase } from "./mode.ts";
  import { PoseView } from "./posegfx.ts";
  import { FPS, loadChoices, MBPS, saveChoices } from "./preferences.ts";
  import { H, W, measureRefresh, probeEncoders, startStream, type ActualEncoder, type StreamHandle, type StreamStats } from "./stream.ts";

  let { client, onphase }: { client: PanelClient; onphase: (phase: Phase) => void } = $props();

  let handle: StreamHandle | null = $state(null);
  let starting = $state(false);
  let fps = $state(60);
  let mbps = $state(20);
  // an explicit codec or encoder is used or refused; only Auto falls back (and says what it took)
  let codec = $state<CodecPref>("auto");
  let accel = $state<AccelPref>("hardware");
  // the last choices come from the app; until then nothing is asked of an encoder that may not be the one wanted
  let restored = $state(false);
  onMount(async () => { ({ fps, mbps, codec, accel } = await loadChoices(client, { fps, mbps, codec, accel })); restored = true; });
  const remember = () => saveChoices(client, { fps, mbps, codec, accel });
  let head = $state(false);
  let stats = $state<StreamStats | null>(null);
  let running = $state<ActualEncoder | null>(null);
  let note = $state("");
  let canvas: HTMLCanvasElement | undefined = $state();
  let pose: PoseView | null = null;
  const lifetime = new AbortController();

  $effect(() => onphase(handle ? "streaming" : starting ? "starting" : "idle"));
  $effect(() => { if (canvas && !pose) pose = new PoseView(canvas); });
  // phones (Chrome on Android) can't share their screen with a page
  const capture = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getDisplayMedia;
  const webcodecs = typeof window !== "undefined" && "VideoEncoder" in window;
  const linux = typeof navigator !== "undefined" && /Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent);

  const want = $derived({ codec, accel, fps, bitrate: mbps * 1e6, width: W, height: H });
  // what the browser confirms for the current choices (undefined: still asking)
  let probe = $state<Selection | undefined>(undefined);
  $effect(() => {
    const w = want;
    probe = undefined;
    if (!webcodecs || !restored) return;
    let current = true;
    probeEncoders(w.fps, w.bitrate, w.codec, w.accel).then((s) => { if (current) probe = s; });
    return () => { current = false; };
  });
  const planned = $derived(probe?.candidates[0]);
  const hwRefused = $derived(!!probe?.refused.some(([, a]) => a === "hardware"));

  // this page's display refresh rate (a screen at 60 Hz gives at most 60 new frames a second)
  let refresh = $state<number | null>(null);
  $effect(() => { measureRefresh().then((r) => (refresh = r)); });

  async function start() {
    note = ""; starting = true;
    try {
      const shared = await client.capture.start({ fps, width: W, height: H });
      handle = await startStream({
        client, capture: shared, signal: lifetime.signal, fps, bitrate: mbps * 1e6, codec, accel, headTracking: head,
        onEncoder: (e) => (running = e),
        onStatus: (s) => (stats = s),
        onPose: (p) => pose?.set(p.yaw, p.pitch, p.roll),
        onLog: (l) => console.info(`pcdisplay: ${l}`),
        onStop: (r) => { note = `stopped: ${r}`; handle = null; stats = null; running = null; pose?.reset(); },
      });
    } catch (e) {
      note = e instanceof Error ? e.message : String(e);
      handle = null; running = null;
    } finally {
      starting = false;
    }
  }
  const stop = () => handle?.stop("stopped");
  onDestroy(() => { lifetime.abort(); void handle?.stop("page left"); });

  // the capture delivers clearly less than asked for: say where the limit usually is
  const slowCapture = $derived(!!stats && stats.captureFps > 0 && stats.captureFps < fps * 0.9);
  const ms = (n: number, digits = 0) => n.toFixed(digits);
</script>

<div class="stack">
  {#if !handle}
    {#if !capture}
      <div class="note warn small" role="alert">
        <strong>Streaming needs a computer.</strong>
        <span>This browser can't share a screen with a web page (phones can't). Open this page on a computer.</span>
      </div>
    {:else if !webcodecs}
      <div class="note warn small" role="alert">
        <strong>This browser has no WebCodecs video encoder.</strong>
        <span>Use Chrome or Edge, or the tinkerglass desktop app.</span>
      </div>
    {:else}
      <section class="card flat" aria-labelledby="pc-encode">
        <h3 id="pc-encode">Capture and encoding</h3>
        <div class="grid">
          <label class="field small">Frame rate
            <select id="pc-fps" bind:value={fps} onchange={remember} disabled={starting || !restored}>
              {#each FPS as n (n)}<option value={n}>{n} fps</option>{/each}
            </select>
          </label>
          <label class="field small">Bitrate
            <select id="pc-mbps" bind:value={mbps} onchange={remember} disabled={starting || !restored}>
              {#each MBPS as n (n)}<option value={n}>{n} Mbit/s</option>{/each}
            </select>
          </label>
          <label class="field small">Codec
            <select id="pc-codec" bind:value={codec} onchange={remember} disabled={starting || !restored}>
              <option value="auto">Auto (H.265, else H.264)</option><option value="h264">H.264</option><option value="hevc">H.265</option>
            </select>
          </label>
          <label class="field small">Encoder
            <select id="pc-accel" bind:value={accel} onchange={remember} disabled={starting || !restored}>
              <option value="auto">Auto (hardware, else software)</option><option value="hardware">Hardware</option><option value="software">Software</option>
            </select>
          </label>
        </div>
        <label class="switch small">
          <input type="checkbox" role="switch" id="pc-head" bind:checked={head} disabled={starting} />
          <span>Head tracking</span>
        </label>
      </section>

      {#if probe === undefined}
        <p class="small muted" role="status">Asking the browser which encoders it can use…</p>
      {:else if planned}
        <div class="note info small">
          <strong>Will use</strong>
          <span class="mono">{describe(planned, want)}</span>
          {#if planned.accel === "software"}
            <span class="muted">A software encoder may not keep up at {W}x{H} and {fps} fps (CPU load, latency); the numbers while streaming show what it manages.</span>
          {/if}
        </div>
      {:else}
        <div class="note warn small" role="alert">
          <strong>Not confirmed by this browser</strong>
          <span>{refusal(want, probe.refused)}.</span>
          {#if hwRefused}
            <span>It may still have a hardware encoder it doesn't report for this setting{#if linux}; on Linux Chrome's is off by default (start Chrome with <code>--enable-features=AcceleratedVideoEncoder,VaapiVideoEncoder</code>; needs VA-API drivers; chrome://gpu shows "Video Encode: Hardware accelerated" when it works){:else}; chrome://gpu lists what it found (Video Acceleration Information){/if}.</span>
          {/if}
        </div>
      {/if}
      <div class="row">
        <button class="primary big" onclick={start} disabled={!planned || starting}>{starting ? "Starting…" : "Stream to the goggles"}</button>
        <span class="small muted">You pick the screen or window next.</span>
      </div>
    {/if}
  {:else}
    <section class="card flat" aria-label="Running stream">
      <div class="row">
        <button class="danger" onclick={stop}>Stop</button>
        <label class="switch small">
          <input type="checkbox" role="switch" id="pc-head-live" bind:checked={head} onchange={() => handle?.setHeadTracking(head)} />
          <span>Head tracking</span>
        </label>
        {#if head}<button class="ghost" onclick={() => handle?.recenter()}>Recenter</button>{/if}
      </div>
      {#if running}
        <p class="small"><span class="muted">Encoder</span> <span class="mono">{running.summary}</span><br />
          <span class="muted">Output</span> <span class="mono">{running.codecString}, {running.width}x{running.height}</span></p>
      {/if}
      {#if stats}
        <dl class="stats">
          <div><dt>Capture</dt><dd>{ms(stats.captureFps)} fps</dd>{#if stats.source}<dd class="sub">{stats.source}</dd>{/if}</div>
          <div><dt>Encoded</dt><dd>{ms(stats.fps)} fps</dd>{#if stats.trackFps}<dd class="sub">track {ms(stats.trackFps)}</dd>{/if}</div>
          <div><dt>Bitrate</dt><dd>{ms(stats.mbps, 1)} Mbit/s</dd></div>
          <div><dt>Send → shown</dt><dd>{ms(stats.sendToShownP50)} / {ms(stats.sendToShownP95)} ms</dd><dd class="sub">p50 / p95</dd></div>
          <div><dt>Encode</dt><dd>{ms(stats.encodeP50, 1)} ms</dd>{#if stats.encDropped}<dd class="sub">{stats.encDropped} skipped (busy)</dd>{/if}</div>
        </dl>
        {#if slowCapture}
          <div class="note warn small">
            <strong>The capture delivers {ms(stats.captureFps)} of {fps} fps.</strong>
            <span>The browser sends a frame only when the shared screen changes, at most at its refresh rate{#if refresh} (this page's display: about {refresh} Hz){/if}; a 60 Hz monitor gives 60 fps. For {fps} fps share a screen running at {fps} Hz or more, with moving content.</span>
          </div>
        {/if}
      {/if}
    </section>
  {/if}
  <canvas bind:this={canvas} width="160" height="120" class:hidden={!head || !handle} aria-label="Head pose"></canvas>
  {#if note}<div class="small muted" role="status">{note}</div>{/if}
</div>

<style>
  .grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(170px, 100%), 1fr)); }
  .field { display: grid; gap: 5px; font-weight: 560; align-content: start; min-width: 0; }
  select { width: 100%; min-width: 0; }
  h3 { font-size: 15px; }
  .hidden { display: none; }
  /* PoseView sizes the bitmap from the shown size: without a fixed one it grows at every redraw above 100 % scaling */
  canvas { width: 160px; height: 120px; border: 1px solid var(--line); border-radius: var(--r-sm); background: var(--surface-2); justify-self: start; }
  .stats { display: grid; gap: 10px; margin: 0; grid-template-columns: repeat(auto-fit, minmax(min(150px, 100%), 1fr)); }
  .stats > div { display: grid; gap: 2px; align-content: start; padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--r-sm); background: var(--surface-2); }
  dt { font-size: 12px; font-weight: 650; color: var(--muted); }
  dd { margin: 0; font: 650 16px/1.3 var(--f-mono); font-variant-numeric: tabular-nums; }
  dd.sub { font: 400 12px/1.3 var(--f-ui); color: var(--muted); }
</style>
