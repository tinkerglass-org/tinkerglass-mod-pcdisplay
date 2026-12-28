# PC Display (`pcdisplay`)

Use the DJI Goggles 3 or Goggles N3 as a PC monitor over the USB cable, with head tracking
sent back to the PC (Goggles 3 only so far). No drone and no Wi-Fi needed.

```
PC ──link stream (core.link)──► pcdisplay_bridge ──► VC8000D decode ──► VIDEO0 / GFX1
PC ◄──────── head pose / frame stats ──── pcdisplay_bridge ◄── hub (core.hub) ◄── MCU head attitude (100 Hz)
```

The mod adds a **PC Display** page to the tinkerglass console's Mods (More → tinkerglass → Mods); OK
on its first row starts `pcdisplay_bridge -b`. Home only shows its status; it starts nothing.
The bridge receives H.264/HEVC from the PC, decodes it in hardware, scans it
out on the VIDEO0 plane below the UI, and streams the head orientation back on
the same connection; it gets that from tinkerglass's hub (`core.hub`), which owns the
MCU's attitude stream. While it runs it holds the GUI lease of `core.display`:
the UI is hidden, or shown at the PC's GUI opacity over the picture; if the
bridge dies, the lease goes with it and the UI is back. The mod hooks nothing in
`dji_glasses`.

Buttons: while the UI is hidden it gets none. OK recenters head tracking while
the PC has it on, and Back ends a bridge started from the menu. While the UI is
shown, it gets every button except those two, and those too while its menu, a
panel or a dialog is open.

PC side: [eyepiece-pc](https://github.com/tinkerglass-org/eyepiece-pc) (desktop capture,
encoding, opentrack output) or the PC Display panel of the tinkerglass web app.

Status: tested on firmware 01.00.1600 (menu launch, Back exit, hardware decode,
head tracking), and on the Goggles N3 with firmware 01.00.0900 (menu launch, Back exit, hardware
decode at 60 and 120 fps, `eyepiece-pc` on Linux over ADB; no head tracking, see
[Goggles N3](#goggles-n3)).

## Usage

1. On the goggles: **More → tinkerglass → Mods → PC Display** opens its page; OK on its first row
   (**PC Display**) starts the bridge, which shows a waiting screen until a PC connects. Do this before
   connecting from the PC.
2. On the PC: the web app's PC Display panel, or `eyepiece-pc` with "Use running bridge"
   (`--no-launch`). Without it, both start a session bridge of their own (below).
3. **Back** exits the bridge and returns to the goggles UI.

A PC disconnect does not end a menu-launched session: the waiting screen comes
back and another client can connect. Log: `run/pcdisplay/bridge.log` (shown in
the web app's Logs tab).

PC sessions: the web app's panel and eyepiece-pc start a bridge of their own with `-1` through
the control link (a `Launch`, which core.link turns into core.menu's launch request, so the
bridge runs as from the menu) and open its stream once core.link answers that it is ready.
That bridge ends with the session: at the client's `Quit`, when the stream breaks, or when no
client came within 20 s.

The web app's panel encodes with WebCodecs. Codec (H.264, H.265) and encoder (hardware,
software) are used as chosen or refused with the reason; only **Auto** falls back (H.265 before
H.264, hardware before software) and the panel names what it picked. Before a stream it asks the
browser (`isConfigSupported`) for the chosen pair with several profiles, levels, CBR/VBR and
frame-rate hints (stream rate, 60, 30): Chromium refuses a hardware configuration above the
frame rate the platform encoder advertises (VA-API: 30, Media Foundation without a driver-reported
rate: 30), whatever the encoder manages; frames still go at the capture rate then, and the
measured bit rate shows how the rate control copes with the low hint (not yet tried on such a PC).
While streaming it shows the encoder that runs and the measured capture and encode rates. The
browser sends a captured frame only when the screen changed, at most at its refresh rate, so a
60 Hz monitor gives 60 fps in the 100 fps mode. Logic and tests: [web/encoder.ts](web/encoder.ts),
[test/encoder.test.ts](test/encoder.test.ts).

## Goggles N3

SELinux stays enforcing on the Goggles N3, and core.link (`su`) may not connect to the bridge's stream
socket there. The bridge listens on TCP port 42420 instead, on two of the goggles' own addresses:
192.168.60.2 on their USB network, and 127.0.0.1 for `adb forward`. Start PC Display on the goggles, as
above, then either

- **over the USB network, without ADB:** give the PC's side of it (a network adapter that appears with the
  goggles) the address 192.168.60.1, mask 255.255.255.252. On Windows once is enough. On Linux, after every
  replug or restart, with the adapter's name:
  `sudo ip addr replace 192.168.60.1/30 dev <adapter> && sudo ip link set <adapter> up`
  (keep NetworkManager off that adapter: its DHCP attempt fails and takes the link down). Then
  `eyepiece-pc --host 192.168.60.2:42420 --no-launch --codec h264`
- **over ADB:** after every restart of the goggles (it turns ADB off) `tg adb`. After that or a replugged
  cable `adb forward tcp:42420 tcp:42420`. Then
  `eyepiece-pc --host 127.0.0.1:42420 --no-launch --codec h264`

The port has no password: while PC Display is open, any program on the PC can use it.

This needs an eyepiece-pc with [its PR 19](https://github.com/tinkerglass-org/eyepiece-pc/pull/19): 0.5.0
refuses a bridge started from the menu. The web app's panel, sessions started by the PC (so also GFX1
panes) and head tracking do not work there yet.

## Transport

- **Link stream**: the bridge offers a stream (`device/sdk/tg_stream.h`,
  `run/pcdisplay/stream.sock`); a client opens it with `StreamOpen "pcdisplay"` on its connection
  to the goggles (core.link relays the bytes; the web app opens it on its one connection, USB or
  ADB). The bridge serves one client at a time. A session starts when the bridge accepts the stream
  (it sends its `Info` at once) and ends at the client's `Quit`, when the stream ends, or when it
  is silent for 5 s. The bridge writes its `ready` marker once it listens, so a launch's answer means the stream
  can be opened.
- **TCP** on the Goggles N3: on 127.0.0.1 for `adb forward` and on the goggles' address on their USB network
  (`adb_port` and `usb_addr` in [contract.json](contract.json)). Elsewhere only with `-p <port>` (the host tests).

## Bridge protocol

eyepiece-pc's: protobuf `Envelope` messages behind a 4-byte big-endian length (version 4).
The schema [eyepiece-rpc.proto](eyepiece-rpc.proto) is a copy of eyepiece-pc's
`contract/eyepiece-rpc.proto`, which defines it (documentation there: `docs/protocol/bridge.md`);
`./tg dev proto --from=<eyepiece-pc checkout>` takes a new version and regenerates the nanopb code
in [bridge/gen](bridge/gen), which is committed (`./tg dev build` only needs the NDK; it refuses a
stale copy). The panel's [web/wire.ts](web/wire.ts) codes the few messages it uses by hand.

A client configures the stream first (`Configure`: codec, layout, optional pane) and sends
video after the acknowledgement. What this bridge offers (`Info.flags`): stereo (side by side),
and, when started with `-1` (PC sessions), GFX1 panes (packed alpha, opaque) with live
reconfiguration and pane opacity; and GUI alpha (`GuiAlpha`: the UI's opacity over the picture,
through `core.display`'s lease) whenever it holds the lease. Nothing outlives a connection: a
disconnect releases the stream, the pane and the GUI opacity.

## Head tracking

The bridge is a client of the hub (`device/sdk/tg_hub.h`): it subscribes to the
IMU topic while the PC asks for head tracking (`Control` head tracking on) and
unsubscribes when the PC turns it off or disconnects. The hub starts the MCU
stream for its first subscriber and stops it when the last one is gone, also
when a client dies (its socket closes). The bridge has no code of DJI's bus
any more: it can't start the stream, so it can't leave it running either.

Without a hub there is no head tracking (the bridge logs why and tries again
once a second while the PC wants it, so a hub that starts later is picked up).
That is the case without a session. A bridge started from the ADB shell
(`eyepiece-pc` deploy) reaches the hub like one started from the menu (sessions
run permissive). We chose this over keeping the bridge's own bus path as a
fallback: two owners of the MCU switch are what the hub is there to prevent
(one's stop ends the other's stream), and `eyepiece-pc` needs a running tinkerglass session anyway (for the GUI-hide lease).

`pcdisplay_bridge -Z` runs the hub's stopper (`tinkerglass_hub -Z`): it sends the
MCU attitude stop, unless a hub is running, which owns the stream and stops it
itself (`tinkerglass_hub -Z -f` sends it anyway). Its output line contains
`MCU attitude`, as eyepiece-pc's safety stop expects.

## Safety

- The bridge never talks to the MCU; the hub sends the two fixed payloads
  (start, stop) and stops the stream on every exit path (see `core.hub`).
- It writes only its run dir (`$TG_RUN_DIR`, default `/data/tinkerglass/run/pcdisplay`)
  and the lease file of `core.display`; without `core.display`'s answer there is no video.
  It never writes `/system`, `/vendor` or a partition.

## Bridge options

```
-p PORT      also listen on TCP 127.0.0.1:PORT (0: a free port, -1: the link stream only; default 42420 on the
             Goggles N3, -1 elsewhere)
-A           listen on all interfaces instead of loopback
-u ADDR      listen on ADDR too, on the same port ('': no; default 192.168.60.2 on the Goggles N3, none elsewhere)
-s WxH       panel size the bridge reports (default 1920x1080)
-c N         colour-convert threads for alpha panes (default 4)
-V           no video (head tracking only)
-H           no head tracking
-Z           run the hub's MCU head-attitude stopper, then exit (recovery)
-b           exit on Back key (menu launches)
-1           exit after the first client disconnects (PC sessions; needed for GFX1 panes)
-F N         decoder frame buffers (default 12)
-S DIR       cache sync direction before reading frames
-O plane[:M] scan-out on the VIDEO0 plane of VOP mask M (default plane:1; VOP0 drives both eyes)
-L R,F,V     decoder start-config knobs
-N           null decoder (protocol/latency test)
-l FILE      log file (default $TG_RUN_DIR/bridge.log)
```

## Build

Part of `./tg dev build`. The standalone script builds the binary alone, or an
x86-64 version for protocol tests on the PC:

```sh
mods/pcdisplay/bridge/build.sh [OUTDIR]
mods/pcdisplay/bridge/build.sh host [OUTDIR]
```
