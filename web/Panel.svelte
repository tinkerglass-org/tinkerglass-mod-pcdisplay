<script lang="ts">
  // PC Display panel: in the desktop app the controls of the program for the PC, which starts with the panel.
  // In a browser, or without the program: stream this computer's screen to the goggles (the app captures it; WebCodecs
  // H.264/H.265 → the bridge over a link stream, started through the control link),
  // optional head tracking.
  import { onDestroy, onMount } from "svelte";
  import type { PanelClient } from "#tg/panel";
  import { describe, refusal, type AccelPref, type CodecPref, type Selection } from "./encoder.ts";
  import { PoseView } from "./posegfx.ts";
  import { H, W, measureRefresh, probeEncoders, startStream, type ActualEncoder, type StreamHandle, type StreamStats } from "./stream.ts";
  import ControlRoom from "../host/web/src/lib/ControlRoom.svelte";
  import { RpcClient } from "../host/web/src/lib/rpc.ts";
  import { Engine } from "./engine.ts";
  import { controlRoomStorage, FPS, loadChoices, MBPS, saveChoices } from "./preferences.ts";
  let { client }: { client: PanelClient } = $props();

  // the program, in the desktop app
  let engine = $state.raw<{ socket: Engine; storage: Pick<Storage, "getItem" | "setItem"> } | null>(null);
  let launching = $state(false);
  let engineNote = $state("");
  let closed = false;

  async function startEngine() {
    engineNote = ""; launching = true;
    try {
      const storage = await controlRoomStorage(client);
      const socket = new Engine(await client.launchHost!(["--rpc"]));
      if (closed) { void socket.stop(); return; }
      engine = { socket, storage };
      void socket.ended.then((why) => { engine = null; engineNote = why; });
    } catch (e) {
      engineNote = e instanceof Error ? e.message : String(e);
    } finally {
      launching = false;
    }
  }

  onMount(() => { if (client.launchHost) void startEngine(); });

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
  onDestroy(() => { closed = true; lifetime.abort(); void handle?.stop("page left"); });

  // the capture delivers clearly less than asked for: say where the limit usually is
  const slowCapture = $derived(!!stats && stats.captureFps > 0 && stats.captureFps < fps * 0.9);
</script>

{#if engine}
  {@const { socket, storage } = engine}
  <div class="room">
    <div><button onclick={() => void socket.stop()}>Close PC Display</button></div>
    <ControlRoom createClient={(onEvent, onStatus) => new RpcClient(onEvent, onStatus, socket)} {storage} {copy} />
  </div>
{:else if launching}
  <p class="small muted" role="status">Starting PC Display…</p>
{:else}
<div class="stack tight">
  {#if client.launchHost}
    {#if engineNote}<div class="note warn small" role="alert"><strong>PC Display is not running.</strong><span>{engineNote}</span></div>{/if}
    <div><button class="primary" onclick={startEngine} disabled={starting || !!handle}>Start PC Display</button></div>
    <p class="small muted">Or stream a screen or window from this page, without the program:</p>
  {:else}
    <p class="small muted">A quick way to try it: streams a screen or window of this computer to the goggles. For daily use (lower latency, any GPU, opentrack output) open this panel in the tinkerglass desktop app, or run <code>tg run pcdisplay</code>. Only one of them can stream at a time.</p>
  {/if}
  {#if !capture && !handle}
    <div class="note warn small">
      <strong>Streaming needs a computer.</strong>
      <span>This browser can't share a screen with a web page (phones can't). Open this page on a computer.</span>
    </div>
  {:else if !webcodecs && !handle}
    <div class="note warn small">
      <strong>This browser has no WebCodecs video encoder.</strong>
      <span>Use Chrome or Edge, or the tinkerglass desktop app.</span>
    </div>
  {:else if !handle}
    <div class="row small">
      <label>fps <select id="pc-fps" bind:value={fps} onchange={remember} disabled={starting || !restored}>{#each FPS as n (n)}<option value={n}>{n}</option>{/each}</select></label>
      <label>Mbit/s <select id="pc-mbps" bind:value={mbps} onchange={remember} disabled={starting || !restored}>{#each MBPS as n (n)}<option value={n}>{n}</option>{/each}</select></label>
      <label>codec <select id="pc-codec" bind:value={codec} onchange={remember} disabled={starting || !restored}><option value="auto">Auto (H.265, else H.264)</option><option value="h264">H.264</option><option value="hevc">H.265</option></select></label>
      <label>encoder <select id="pc-accel" bind:value={accel} onchange={remember} disabled={starting || !restored}><option value="auto">Auto (hardware, else software)</option><option value="hardware">Hardware</option><option value="software">Software</option></select></label>
      <label class="check"><input type="checkbox" id="pc-head" bind:checked={head} disabled={starting} /> head tracking</label>
    </div>
    {#if probe === undefined}
      <p class="small muted">Asking the browser which encoders it can use…</p>
    {:else if planned}
      <p class="small"><span class="muted">Will use:</span> <span class="mono">{describe(planned, want)}</span></p>
      {#if planned.accel === "software"}
        <p class="small muted">A software encoder may not keep up at {W}x{H} and {fps} fps (CPU load, latency); the numbers while streaming show what it manages.</p>
      {/if}
    {:else}
      <div class="note warn small">
        <strong>Not confirmed by this browser.</strong>
        <span>{refusal(want, probe.refused)}.</span>
        {#if hwRefused}
          <span>It may still have a hardware encoder it doesn't report for this setting{#if linux}; on Linux Chrome's is off by default (start Chrome with <code>--enable-features=AcceleratedVideoEncoder,VaapiVideoEncoder</code>; needs VA-API drivers; chrome://gpu shows "Video Encode: Hardware accelerated" when it works){:else}; chrome://gpu lists what it found (Video Acceleration Information){/if}.</span>
        {/if}
      </div>
    {/if}
    <div><button class="primary" onclick={start} disabled={!planned || starting}>{starting ? "Starting…" : "Stream to the goggles"}</button></div>
  {:else}
    <div class="row">
      <button onclick={stop}>Stop</button>
      <label class="check small"><input type="checkbox" id="pc-head-live" bind:checked={head} onchange={() => handle?.setHeadTracking(head)} /> head tracking</label>
      {#if head}<button class="link" onclick={() => handle?.recenter()}>Recenter</button>{/if}
    </div>
    {#if running}
      <p class="small"><span class="muted">Encoder:</span> <span class="mono">{running.summary}</span><br />
        <span class="muted">Its output:</span> <span class="mono">{running.codecString}, {running.width}x{running.height}</span></p>
    {/if}
    {#if stats}
      <p class="small mono">capture {stats.captureFps.toFixed(0)} fps{#if stats.source} of {stats.source}{/if}{#if stats.trackFps} (track {stats.trackFps.toFixed(0)}){/if}
        · encoded {stats.fps.toFixed(0)} fps · {stats.mbps.toFixed(1)} Mbit/s{#if stats.encDropped} · {stats.encDropped} skipped (encoder busy){/if}
        · send→shown {stats.sendToShownP50.toFixed(0)}/{stats.sendToShownP95.toFixed(0)} ms · encode {stats.encodeP50.toFixed(1)} ms</p>
      {#if slowCapture}
        <p class="small muted">The capture delivers {stats.captureFps.toFixed(0)} of {fps} fps. The browser sends a frame only when the shared screen changes, at most at its refresh rate{#if refresh} (this page's display: about {refresh} Hz){/if}; a 60 Hz monitor gives 60 fps. For {fps} fps share a screen running at {fps} Hz or more, with moving content.</p>
      {/if}
    {/if}
  {/if}
  <canvas bind:this={canvas} width="160" height="120" class:hidden={!head || !handle} aria-label="Head pose"></canvas>
  {#if note}<div class="small muted">{note}</div>{/if}
</div>
{/if}

<style>
  .room { display: grid; gap: 12px; }
  .room > :global(.eyepiece) { min-width: 0; padding: 0 16px 16px; border-radius: 12px; background: #0c1012; }
  .tight { gap: 8px; }
  label { display: inline-flex; gap: 6px; align-items: center; }
  /* PoseView sizes the bitmap from the shown size: without a fixed one it grows at every redraw above 100 % scaling */
  canvas { width: 160px; height: 120px; }
  .hidden { display: none; }
</style>
