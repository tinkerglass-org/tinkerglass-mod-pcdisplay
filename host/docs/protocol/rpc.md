# RPC protocol (panel ↔ pcdisplay)

The RPC protocol lets a client read and change `pcdisplay` settings, control the
streaming session, and receive telemetry, head pose and an encoded preview. The PC Display
panel of the tinkerglass app is the main client; any program can use it through
stdin/stdout.

It uses the same `Envelope` and the same schema file as the [bridge protocol](bridge.md),
[`contract/eyepiece-rpc.proto`](../../contract/eyepiece-rpc.proto). Settings are defined
separately in [`contract/settings.json`](../../contract/settings.json).

- [Transports](#transports)
- [Framing and IDs](#framing-and-ids)
- [Commands and replies](#commands-and-replies)
- [State and settings](#state-and-settings)
- [Session phases and live updates](#session-phases-and-live-updates)
- [Telemetry](#telemetry)
- [Preview](#preview)
- [Security](#security)

## Transports

`pcdisplay --rpc` (no other option) speaks the protocol on stdin and stdout; it opens no port. Closing
stdin stops the stream and ends the program.

## Framing and IDs

A record is a four-byte big-endian length followed by one serialized `Envelope`, as in the
bridge protocol. Differences:

- The limit is **8 MiB** per envelope (the bridge limit is 4 MiB).
- A request needs a nonempty UTF-8 `Envelope.id` of at most 256 bytes. The reply copies
  it. Events that were not requested (log, pose, metrics, preview and state changes)
  omit the ID.
- A request without an ID is carried out as well, but its reply has no ID either.
- A malformed frame, a bad length or a non-RPC message ends the program without a reply.

## Commands and replies

Every command gets exactly one reply carrying the request ID: `State` on success, or
`Error` on failure, except where the table names a different reply.

| Command | Tag | Effect | Success reply |
|---|---:|---|---|
| `GetState` | 10 | Return the current settings and session state. | `State` |
| `SetProperties` | 11 | Apply a list of `Property` values atomically; invalid input changes nothing. | `State` |
| `SetCommandLine` | 18 | Replace the settings from command-line syntax, validated as one update. | `State` |
| `Start` | 12 | Start the streaming session. Fails if one is running. | `State` |
| `Stop` | 13 | Stop it. | `State` |
| `Restart` | 14 | Stop and start again with the saved settings. | `State` |
| `Recenter` | 15 | Recentre head tracking. Fails without a session. | `State` |
| `ForceIdr` | 16 | Request a keyframe. Fails without a session. | `State` |
| `SetPreview` | 17 | Subscribe to or leave the encoded preview. | `State` |
| `ListKmsOutputs` | 19 | List KMS output names (Linux). | `KmsOutputs` |
| `PickVideoFile` | 21 | Show the system's file dialog on the PC. Answered when it closes; fails while another is open. | `PickedFile`, without a path when cancelled |

Events pushed without a request:

| Event | Tag | Sent |
|---|---:|---|
| `State` | 30 | after any change, to every client |
| `Error` | 31 | for a failed asynchronous operation, e.g. a live update that was rejected |
| `Log` | 32 | session log lines |
| `Pose` | 33 | about 60 Hz while a session runs and tracking is on |
| `Metrics` | 34 | every `stats_interval` seconds |
| `Preview` | 35 | encoded video, only to subscribed clients |

Tag 36 (`acknowledged`) is reserved for a future bare acknowledgement and is not sent.

## State and settings

```proto
message State {
  string version = 1;
  string settings_schema_json = 2;   // schema for the current runtime
  repeated Property properties = 3;  // the saved settings
  string phase = 4;                  // idle | starting | running | stopping
  bool desired_running = 5;
  bool connected = 6;                // a bridge is connected
  string command_line = 7;           // equivalent CLI for the saved settings
  string running_command_line = 8;   // CLI of the active session
  repeated Property running_properties = 9;  // settings the session is using now
}
```

`properties` are the **saved** settings; `running_properties` are what the current session
uses. They differ until a live update succeeds or the session restarts, and the panel
marks the difference as "restart required".

Settings are typed values:

```proto
message Property { string name = 1; Value value = 2; }
message Value { oneof kind { bool boolean = 1; sint64 integer = 2; double number = 3;
                             string text = 4; StringList strings = 5; bool unset = 6; } }
```

`unset` represents a nullable setting. Names, types, ranges, defaults and choices come from
`settings_schema_json`, which is `contract/settings.json` adjusted at runtime:

- `choices` are filtered to what this machine supports (sources, encoders, codecs,
  transports);
- `visible: false` hides settings that do not apply to the current source, encoder or
  connection.

Settings are validated against that schema; the saved settings are persisted by
`pcdisplay` and a stream that was running is resumed when it starts again. The client
does not persist settings.

## Session phases and live updates

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> starting: Start, Restart, resume
    starting --> running: session thread up
    running --> stopping: Stop, Restart
    stopping --> idle: session finished
    stopping --> starting: Restart
```

While `running`, a settings change is applied live where possible and otherwise left
"pending" for a restart:

| Change | Live? |
|---|---|
| Head tracking on or off | yes |
| GUI opacity, pane opacity | yes, through the [bridge](bridge.md#opacity) |
| Test or file source, its input or filter graph | yes |
| Colour key, source alpha, key similarity and blend (packed transparency) | yes |
| Pane position, size, opaque ↔ packed transparency | yes, with a bridge that advertises `CAPABILITY_RECONFIG`; one [`Configure`](bridge.md#configure) per change |
| Codec, encoder, bitrate, FPS, transport, capture source other than test or file | needs a restart |
| Any capture update with VAAPI encoding | rejected |

A failed live update leaves the previous capture active, reports an `Error` and keeps the
setting marked as pending. Several quick changes are merged into one update.

## Telemetry

`Metrics` carries a rolling window of statistics: `interval_s` is the window and
`report_interval_s` the time since the previous report. Durations are milliseconds,
rates are frames per second, `mbps` is Mbit/s.

| Field group | Meaning |
|---|---|
| `sent_fps`, `captured_fps`, `shown_fps`, `mbps` | PC send rate, capture rate, goggles display rate, bitrate |
| `lat_*` | capture → shown on the goggles (p50, p95) |
| `cap_send_*`, `cap_enc_*`, `enc_*` | capture → send, capture → encoder input, encoder time |
| `dec_*`, `cvt_*`, `recv_*` | goggles decode, conversion, capture → received |
| `q_max`, `dropped`, `skipped`, `idr` | bridge queue depth, bridge drops, PC frames skipped, keyframes forced |
| `pose_hz`, `rtt_ms`, `sampled_at_ms` | pose rate, round trip, PC wall-clock sample time |

Percentiles and the RTT can be NaN when there were no observations. `Pose` has the same
fields and units as in the [bridge protocol](bridge.md#pose). The panel treats missing
reports as gaps.

## Preview

`SetPreview{enabled, supported_codecs, keyframes_only}` subscribes to encoded
video.

- `supported_codecs` lists what the client can decode (`h264`, `hevc`). If the stream's own
  codec is not in the list, pcdisplay decodes and re-encodes a separate preview with a
  software encoder; the goggles' stream is unaffected. An empty list means "the original
  codec".
- `keyframes_only` limits the preview to keyframes.
- Each `Preview` holds one Annex-B access unit with `key`, `codec`, a `timestamp_us` since
  the preview source was created, and `packed_alpha` when colour is on the left half and
  grayscale alpha on the right. A `discontinuity` requires the decoder to reset.
- A subscriber must wait for a keyframe after `discontinuity` or a gap. pcdisplay drops
  preview frames for slow subscribers instead of blocking the stream, and goes on with the
  stream's next keyframe. It does not ask for one.

## Security

The protocol has no authentication or network transport: whoever can write to the program's stdin controls
the stream, the saved settings and the file dialog.
