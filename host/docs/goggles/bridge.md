# Goggles side: the PC Display mod and bridge

The goggles half lives in [tinkerglass](https://github.com/tinkerglass-org/tinkerglass), the Goggles 3 mod
platform. Its **PC Display** mod adds *PC Display* to the goggles' More menu and ships
**`pcdisplay_bridge`**, a native binary that receives the video stream, decodes it in hardware, drives the
display and returns head tracking. This page documents it from the PC project's point of view. The wire format is
in the [bridge protocol](../protocol/bridge.md); how the display composes layers is in
[display composition](display-composition.md).

```
PC ──link stream (control link on USB, core.link)──► pcdisplay_bridge ──► VC8000D decode ──► VIDEO0 or GFX1 plane
PC ◄──── head pose / frame stats ──── pcdisplay_bridge ◄── MCU head attitude (100 Hz)
```

Everything here is experimental; **never use it while flying.**

The sections after [tinkerglass differences](#tinkerglass-differences) (display modes, options, internals) were
written for the natartos-era bridge (`eyepiece_bridge`, which put the stream on the display through a
hook in the DJI GUI). The protocol, the display planes and the stream behaviour are the same; the differences are
listed under tinkerglass differences and win where they disagree.

- [Requirements](#requirements)
- [Starting the bridge](#starting-the-bridge)
- [tinkerglass differences](#tinkerglass-differences)
- [Display modes](#display-modes)
- [Bridge options](#bridge-options)
- [Safety](#safety)
- [Internals](#internals)
- [Link stream](#link-stream)
- [Build and deploy](#build-and-deploy)
- [Known limits](#known-limits)

## Requirements

- tinkerglass with control protocol 2 installed on the goggles with the **PC Display** mod 0.6.0 or newer, its
  mods running and the goggles in tinkerglass's USB mode (install and start steps are in the tinkerglass
  documentation).
- The PC side, **pcdisplay** 0.5.0 or newer (this repository). No `adb`.

## Starting the bridge

1. **From the PC (default).** `pcdisplay` sends a `Launch` of PC Display's entry with `-1 <args>` over
   tinkerglass's control link (core.link turns it into the menu service's launch request), so the bridge starts as
   from the goggles' menu, and opens the bridge's stream with the pid from the answer. The bridge exits with the
   PC session (`-1`). A bridge already running from the menu hands over by itself. Nothing is pushed to the
   goggles; if the mod is not installed, or the tinkerglass mods are not running, `pcdisplay` stops with a
   message saying so. See the [CLI guide](../usage.md).
2. **From the goggles' menu.** **More → PC Display**, then `pcdisplay --no-launch`.
3. **By hand** from `adb shell`: `/vendor/tinkerglass/current/mods/pcdisplay/bin/pcdisplay_bridge -h` lists the
   options. A bridge started from the ADB shell runs in another SELinux domain than the menu's; prefer 1 or 2.

The log is `/data/vendor/tinkerglass/run/pcdisplay/bridge.log`.

## tinkerglass differences

- **Capabilities.** A bridge started by the PC (`-1`) advertises `STEREO`, `PANE_BGRA`, `PANE_OPAQUE_BGRA`,
  `PANE_ALPHA`, `RECONFIG` and `GUI_ALPHA`. One started from the goggles' menu has already opened its decoder
  for the waiting screen, so it offers mono panel video and `GUI_ALPHA` only.
  The Goggles N3 never offers `STEREO`: side by side needs a screen for each eye, and it has one.
- **Nothing outlives a connection.** A disconnect releases the stream, the pane and the GUI opacity.
- **Transport.** The [link stream](#link-stream) needs no bridge option; TCP only with `-p` (host tests).

## Display modes

The display has three layers the bridge can use. See
[display composition](display-composition.md) for the stack and evidence.

| Mode | Plane | When | Formats |
|---|---|---|---|
| Panel video | VIDEO0 (plane 4), below the GUI | `Configure` without a pane | NV12 from the decoder, scanned out directly; optional side-by-side stereo with 3D timing |
| Opaque pane | GFX1 (plane 6), between radio video and the GUI | `Configure` with pane format 2 | decoder NV12 scanned out on GFX1 with hardware global alpha; no colour conversion |
| Packed-alpha pane | GFX1 | pane format 1 | colour in the left half, grayscale alpha in the right half of one frame; reconstructed to ARGB on the goggles |

The goggles have **no display scaler**; the PC scales to the requested size.

### GFX1 panes

- Requires hardware decode on VOP0 and a bridge started with `-1`. The bridge
  advertises the pane capabilities only in that mode and acquires GFX1 without stopping its
  current owner; before using GFX1 it stops `dji_arhome` if that service is enabled and
  running, and restores it when the bridge exits. If the service was already disabled or stopped,
  its state is left unchanged. If the bridge is killed first, restore the service with
  `adb shell setprop dji.arhome_service 1` when it was enabled before the session.
  `dji_arhome` may provide AR markers and motion-controller functions.
- **Opaque panes** push decoder NV12 frames straight to GFX1 (`yuv420sp-8`, global alpha,
  blending offset). `EYEPIECE_PANE_RGB=1` selects the older RGB888-I32 conversion path.
- **Packed-alpha panes** use the encoded frame twice as wide as the pane: colour on the left
  (limited-range BT.709), straight grayscale alpha on the right (luma 16 transparent, 235
  opaque). The bridge reconstructs ARGB with NEON-optimised, multi-threaded staging and
  retains the last staged image so opacity changes need no new frame. Fullscreen transparency
  therefore means a 3840×1080 stream.
- Opaque H.264 panes up to 1280×720 default to 20 decoder buffers for small VideoToolbox
  streams with large reference counts; `-F` overrides this.
- When the decode queue backs up, the bridge skips some decoded GFX1 frames before conversion
  while still decoding reference frames. This reduces conversion load without forcing an IDR;
  sustained overload can still overflow the input queue, in which case lower the capture frame
  rate or the pane size. Display error `-1001` is a generic HAL rejection, not proof of a full
  queue. The bridge drops transient rejected frames and ends the session after 30 consecutive
  rejections; other display errors are fatal.
- Stereo GFX1 output is unavailable: VOP1 has no GFX1 plane.

### Live reconfiguration

A running GFX1 stream can be replaced by sending another `Configure` (see
[the protocol](../protocol/bridge.md#configure)).

- Moving a pane (only `x` or `y` differ) moves GFX1 without reopening the decoder.
- Any other change (size, format, codec, dropping the pane) drains in-flight frames, releases
  the decoder and opens a new one on the next keyframe.
- A VIDEO0 decoder, once open, is kept until the bridge exits; replacing it is rejected.
- Opacity is preserved across reconfiguration.

### GUI and pane opacity

- **GUI opacity** (`GuiAlpha`, the PC's `--gui-opacity`) is the opacity of the goggles' own UI, which lies above
  the video and the pane. tinkerglass's display service sets it on the GUI plane while the bridge holds its
  display lease. A connection starts at 0: the UI is hidden and gets no buttons. Above 0 the UI is shown and gets
  the buttons, except the ones the bridge uses while no UI menu is open: OK recenters head tracking, and Back
  ends a bridge started from the menu. The opacity ends with the connection.
- **Pane opacity** multiplies source and colour-key alpha. Alpha panes use pixel blending;
  opaque panes use hardware global alpha.

## Bridge options

The options are listed in tinkerglass's
[PC Display README](https://github.com/tinkerglass-org/tinkerglass/blob/main/mods/pcdisplay/README.md#bridge-options).
pcdisplay starts the bridge with `-1` through core.menu's launch request; GUI opacity and pane alpha are
configured through the protocol, not through options.

## Safety

- **Head tracking.** To get head tracking, the bridge starts the goggles' MCU attitude stream
  (bus command `0x15/0x31` to the MCU). It sends only two fixed payloads, start and stop, and
  stops the stream on every exit path: normal exit, the bridge dying (the helper process gets a
  parent-death signal) and the helper dying (the bridge runs a stopper). If the stream is ever
  left running, run `/vendor/tinkerglass/current/mods/pcdisplay/bin/pcdisplay_bridge -Z`; it sends only the stop
  and exits.
- **Files.** At runtime the bridge writes only under tinkerglass's run directory
  (`/data/vendor/tinkerglass/run`): its log and the display lease. It never writes `/system`, `/vendor` or any
  partition. The lease is a file lock, so the display service restores the UI when the bridge exits or crashes.
- **`dji_arhome`.** If the bridge is forcibly killed before cleanup, restore the service as
  described under [GFX1 panes](#gfx1-panes).
- **Installing is the only write to `/vendor`**, and it needs a deliberate remount; see
  [Build and deploy](#build-and-deploy).
- Never use it while flying; test with stationary goggles.

## Internals

- `pcdisplay_bridge.c` handles connections, requests and the decode queue. A single decoder
  thread owns the decoder: it applies `Configure`, pane opacity changes and disconnect drains,
  and decodes queued access units.
- `wire.c` validates and (de)serializes the generated protobuf `Envelope` messages, which the bridge
  uses directly with the generated enums. Video and ID bytes borrow the receive buffer.
- `hwdec.c` submits access units to the VC8000D through DJI's HAL (`/dev/vdec0`, `/dev/ion0`).
  VIDEO0 and opaque GFX1 panes receive the decoded NV12 frames directly; alpha panes use
  `yuv2bgra.c` to stage and convert packed colour and alpha to ARGB. Decoder frames are returned
  on a separate thread.
- `dispout.c` drives the display, tracks scan-out buffers across VOPs, and reclaims dropped frames. A
  buffer rejected by every VOP stays with its caller.
- `headtrack.c` gets the head attitude from tinkerglass's hub.

Ownership rules to keep when changing decoder, display or reconnect code:

- Pane reconfiguration drains decoder callbacks and returned frames **before** releasing display
  resources.
- On shutdown, HAL buffers are retained until process exit when their ownership cannot be released
  safely. A decoder that cannot be moved or released ends the bridge.
- If the shutdown watcher, decoder or requested Back-key thread cannot start, the bridge logs the
  failure and exits. If the head-tracking reader cannot start, its helper is terminated and reaped;
  video stays available.

## Link stream

The bridge offers a stream (tinkerglass's `tg_stream.h`, `run/pcdisplay/stream.sock`) and writes its `ready`
marker once it listens, so a `Launch` answer means the stream can be opened. A client opens it with
`StreamOpen "pcdisplay"` (with the launched pid) on its connection of tinkerglass's control link, and core.link
relays the bytes in frames of the stream's channel on that connection's USB link interface. The bridge serves one
client at a time; a session starts when the bridge accepts the stream (it sends its `Info` at once) and ends at
the client's `Quit`, when the stream ends, or after 5 s of silence. The host side is described in
[transports](../transports.md).

## Build and deploy

tinkerglass builds and installs the bridge with its PC Display mod (`mods/pcdisplay/bridge/` in the tinkerglass
repository; see its documentation for the toolchain and the install). The bridge needs the schema of this
repository, `contract/eyepiece-rpc.proto`, at build time. `build.sh host` there builds an x86-64
`pcdisplay_bridge_host` for protocol tests on the PC (see
[building](../development/building.md#bridge-interoperability-tests)). pcdisplay never pushes a bridge to the
goggles and never writes to `/vendor`.

## Known limits

- **GFX1 transparency at full panel** (a 3840×1080 packed stream) has not been tried on the goggles; the decoder
  and conversion capacity at that size is unknown. Packed-alpha conversion takes about 7 ms per 640×480 frame
  with four threads (see [display composition](display-composition.md#conversion-performance)).
- **Live reconfiguration** has been exercised with frame reports only (pane moves, resizes, opaque and packed
  changes, H.264 and HEVC, reconnect). Visual output and long-duration operation are unverified.
- **Air-unit video** with the backdrop hook installed has not been tested.
- **Stereo GFX1** is unavailable (VOP1 has no GFX1 plane).
- **Large size or format changes under load**, for example an 88 fps stream, can make the decoder stop time out.
  Position-only moves avoid the decoder restart; other changes drain frames first.
- Display error `-1001` is a generic HAL rejection and does not prove a full queue.
- SELinux enforcing, link stream soak tests and backpressure on the link stream are untested.

Typical numbers for a 552×300 opaque HEVC pane at 100 fps over TCP (an earlier transport): no drops, capture-to-submit about 6.5 ms p50
and 9.5 ms p95; per frame, about 2.2 ms conversion, 4 µs cache sync and 45 µs display push. The first frames of a
stream take tens of milliseconds (decoder start and backdrop acknowledgement); that backlog is skipped rather than
displayed.
