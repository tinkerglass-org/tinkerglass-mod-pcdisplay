# PC Display on N3

This local build is for bench evaluation on Goggles N3 firmware 01.00.0900
only. The public release manifest remains unchanged. The bridge can hide
the UI while a stream is active. Keep the aircraft off.

## Local validation

From the SDK checkout with the mod under mods-external/pcdisplay, run

```sh
bash mods-external/pcdisplay/bridge/tests/run.sh
node mods-external/pcdisplay/dev/n3-alpha.mjs
dir="$PWD/mods-external/pcdisplay/out/n3-alpha"
pnpm tg dev check --dir="$dir" --target=n3 --strict
pnpm tg dev panel --dir="$dir"
pnpm tg dev pack --dir="$dir" --panel="$PWD/out/panels/pcdisplay" --platform=zv300
pnpm tg dev check --release=out/tinkerglass-mod-zv300.zip --target=n3 --strict
```

SDK 63d0d18d accepted the source and archive with strict checks. The host
suite passed with a null decoder. Browser fixtures checked USB loss during
negotiation, closing the panel while selecting a screen and a failed stream
close during cancellation. They check capture release and error reporting.

## Hardware checks pending

No N3 video or head tracking was tested. Verify a static image, then motion,
then head tracking separately. Confirm the capture indicator clears, the
stock UI returns and buttons work after normal stop and after a cable
disconnect. Stop testing if the display stays blank or controls fail.
