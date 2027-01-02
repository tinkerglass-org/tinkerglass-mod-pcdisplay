# Controls (the panel)

The controls of the stream (TypeScript and Svelte, `host/web/src/lib`) are shown by the PC Display panel of the
tinkerglass app when its **Streaming mode** is *PC Display program* (the other mode, *This page*, streams from the
browser and has no program). They have live settings, statistics, the head pose and an encoded preview, in the app's
design tokens and in its light and dark scheme. The panel starts
`pcdisplay --rpc` and talks to the same engine as the command line through the [RPC protocol](protocol/rpc.md) over
the program's stdin and stdout: pcdisplay opens no port and serves no web page. The settings are kept as described in
[usage](usage.md#modes).

## Using it

The tabs are **Overview**, **Statistics**, **Compare**, **Settings** and **Log**. Basic stream controls
(start or stop, restart) and the capture, connection and video selectors stay above the tabs. The panel's
**Close PC Display** stops the stream and ends pcdisplay. With the
*File* capture, **Browse…** opens the system's file dialog on the PC (pcdisplay shows it; the panel only
gets the path back) and the path field accepts a typed or pasted path. There is no keyframe button: the
stream sends a keyframe every two seconds (`--gop`), on every connect and whenever the goggles or the
preview need one, and `i` + Enter in the terminal still forces one.

- **Overview** shows the stream preview and the head pose, plus the graphical picture-in-picture editor and the
  transparency tuning. Drag the pane or its corner to move or resize it; pixel fields allow precise keyboard
  control. Enabling transparency defaults to *Key Color* with a green key. GUI and pane opacity are always
  available here and in Settings.
- **Statistics** shows per-stage p50 and p95 latency, throughput and 120-second latency and rate charts.
  Statistics use at least a one-second rolling window; the reporting interval (default 0.1 s, 10 Hz, for new
  configurations; adjustable in Settings) only controls how often they update. Missing reports are gaps in the
  charts.
- **Compare** pins capture the running configuration and the mean telemetry over a chosen window.
- **Settings** are grouped by function. The equivalent command line updates as settings change and can be
  copied, or edited and applied; omitted options take their CLI defaults. *Reset to Defaults* (also
  *Reset Settings* beside the start button) asks for confirmation, restores the web defaults and
  can be undone for 20 seconds.
- **Log** shows session and bridge log lines.

Settings are owned and persisted by `pcdisplay`, not by the panel, and a stream that was running resumes
when pcdisplay starts again. The panel stores only view preferences. New
configurations enable cursor capture and head tracking by default; saved values and CLI defaults are unchanged.
The settings schema in each state carries the choices this machine supports and hides settings that do not
apply to the chosen source, encoder or connection.

## Live changes

While a stream runs:

- file and test sources can be switched between each other, or updated, without restarting;
- colour key and source alpha change live when the stream is already transparent with the same geometry;
- with a bridge that supports reconfiguration, pane geometry and the opaque or transparent format change
  without restarting the bridge;
- GUI and pane opacity and head tracking apply immediately.

A change that cannot be applied live, including any live capture change with VAAPI encoding, leaves the
previous capture active and the setting marked as pending; a **Restart** button appears beside the stream
controls. See the [RPC protocol](protocol/rpc.md#session-phases-and-live-updates) for the full list.

## Preview

The preview needs a browser with WebCodecs and H.264 support. On subscribing the panel reports which codecs
it can decode. pcdisplay forwards the original codec when supported; otherwise a separate bounded worker
decodes and re-encodes the preview with a compatible software encoder, and the goggles' stream is unchanged.
Packed-alpha streams are previewed by rebuilding transparency from the right-hand
grayscale mask and drawing the result over a checkerboard at the pane's aspect ratio.

Preview backpressure is bounded: the stream is never blocked by transcoding or browser decoding. The UI reports
unavailable WebCodecs, unsupported codecs and decoder errors. The colour-key editor has its own small live
preview, independent of the Overview toggle; it uses continuous frames even when Overview is set to keyframes
only, and needs a running stream.

## Building and developing

Needs Node.js 24 or newer and pnpm. The panel of the mod imports these sources; to check and test them:

```sh
cd web
pnpm install --allow-build=esbuild --allow-build=protobufjs
pnpm rpc:generate        # TypeScript bindings from ../contract/eyepiece-rpc.proto
pnpm check
pnpm test
pnpm exec playwright install chromium
pnpm test:browser        # Chromium, a mock RPC worker and the development server: no device, no settings changed
```

The Rust bindings are generated at build time from the same contract, and
[`contract/settings.json`](../contract/settings.json) is the single settings schema.
