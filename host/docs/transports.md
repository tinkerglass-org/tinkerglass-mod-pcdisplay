# Transport

`pcdisplay` reaches the bridge through tinkerglass's control link on USB: it holds one connection on one of
the goggles' link interfaces and runs the [bridge protocol](protocol/bridge.md#transports-and-framing) over a
stream on that connection. The interfaces exist in tinkerglass's USB mode, which the goggles enter by themselves
after a boot start (or when the tinkerglass web app switches them); the bridge needs no option for it. There is
no `adb` path: the bridge listens on TCP only with `-p` (host tests, `--host`).

## Requirements

pcdisplay speaks exactly one control protocol, and the goggles must speak the same one: pcdisplay 0.5.0
needs tinkerglass with control protocol 2 (the release after 0.4.0) and PC Display 0.10.0 or newer. Older goggles
answer the Hello with their older protocol and pcdisplay says "update tinkerglass on the goggles" (the
tinkerglass web app installs the update over ADB); goggles with a newer protocol get "update pcdisplay".
PC Display before 0.6.0 does not offer the stream, and opening it fails with a message naming 0.10.0; 0.6.0 to 0.9.1
offer it with an older bridge protocol, which pcdisplay refuses.

## The link interfaces

The goggles have two identical link interfaces, found by USB id 2CA3:0020 and interface class/subclass/protocol
`ff/54/01`, never by number; each one's bulk OUT and bulk IN endpoint are found by direction. Each interface is one
connection, held by one program. The tinkerglass web app takes only the first, so pcdisplay claims the highest
free one (as `tg screencast` does) and leaves the first to the web app; with both held it says who usually holds
them. `--serial` selects the goggles when more than one is connected.

The goggles monitor (the panel's goggles tab) and the PC Display session share pcdisplay's one connection.

## A session

1. Hello with control protocol 2; the Welcome must name the same protocol.
2. `Launch` PC Display's entry with `-1` (and `--bridge-args`), `replace`, waiting until the bridge is ready; the
   answer carries its pid. `--no-launch` skips this and uses a bridge started from the goggles' menu (pid 0).
3. `StreamOpen "pcdisplay"` with that pid (only the launched instance may answer); the answer names the stream's
   channel.
4. The bridge protocol runs over the stream's frames: the bridge sends its `Info` at once.
5. At the end pcdisplay sends `Quit` (to a bridge it launched, or with `--stop-bridge`) and `StreamClose`.
   When the goggles end the stream (`StreamClosed`: the bridge exited or stopped reading) or the connection, the
   session ends with that reason; `--reconnect` starts again at step 2.

Frames follow tinkerglass's `contract/tinkerglass-control.proto`: `'T' | 1 | channel | 0 | u32le length`, one
frame per USB transfer (a zero-length packet after a multiple of 512 bytes), control messages on channel 0 (at
most 16 KiB), stream bytes on the stream's channel (at most 64 KiB per frame). One frame is in flight at a time;
waiting stream frames go before control frames, and a waiting control frame goes after at most 16 stream frames.
A stream whose unread bytes outgrow 4 MiB is closed.

The host uses the pure-Rust `nusb` library. Windows binds WinUSB by itself (the interfaces carry a Microsoft OS
descriptor), so no driver step is needed. Linux needs device-scoped USB permissions (a udev rule for 2CA3:0020).

### Troubleshooting

An intermittent USB disconnect (on macOS reported as `IOKit 0xe00002ed`) means the USB device stopped
responding, not that the decoder crashed. Check the cable and hub.

### Hardware regression test

The ignored hardware regression exercises pane movement, resizing, packed alpha, fullscreen/PiP transitions,
GUI/pane opacity acknowledgements, resumed frame reports and reconnect. It launches the bridge without head
tracking (`-1 -H`) on every connection. Run only with stationary goggles, never while flying:

```sh
EYEPIECE_TEST_CODEC=hevc \
  cargo test -p pcdisplay --lib session::tests::device_pane_reconfiguration -- --ignored --nocapture
# EYEPIECE_TEST_TRANSPORT=tcp EYEPIECE_TEST_BRIDGE=HOST:PORT uses a bridge started with -p instead.
```
