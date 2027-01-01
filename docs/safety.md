# PC Display on N3

PC Display 0.9.0 targets Goggles N3 firmware 01.00.1500. The bridge can hide
the UI while a stream is active. Keep the aircraft off.

## Local validation

From the SDK checkout with the mod under mods-external/pcdisplay, run

```sh
bash mods-external/pcdisplay/bridge/tests/run.sh
dir="$PWD/mods-external/pcdisplay"
(cd "$dir/host/web" && npx -y pnpm@10 install --frozen-lockfile)
pnpm tg dev check --dir="$dir" --target=n3 --strict
pnpm tg dev panel --dir="$dir"
pnpm tg dev pack --dir="$dir" --panel="$PWD/out/panels/pcdisplay" --platform=zv300
pnpm tg dev check --release=out/tinkerglass-mod-zv300.zip --target=n3 --strict
```

SDK 225afd69 accepted the source and archive with strict checks. The host
suite passed with a null decoder. Browser fixtures checked USB loss during
negotiation, closing the panel while selecting a screen and a failed stream
close during cancellation. They check capture release and error reporting.

## Hardware checks

Tested on a Goggles N3 with firmware 01.00.1500, with a browser tab shared
from Chromium on Linux and the software H.264 encoder. The cable was pulled
three times during a session, one of them about 3 s after it started. Each
time the bridge ended and the stock UI came back within about half a second,
and a new stream started after the goggles were connected again. Head
tracking and hardware decode on this firmware were tested separately (see the
README).

Still pending on hardware: a cable pulled before the bridge has answered the
panel (only the host tests cover it), and whether the browser's capture
indicator clears after a disconnect. Stop testing if the display stays blank
or controls fail.
