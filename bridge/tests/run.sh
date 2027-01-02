#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Host tests of the bridge (x86-64 Linux, gcc): unit tests that include the sources they test,
# and protocol tests against the host bridge with the null decoder. No goggles needed.
#
#   tests/run.sh [OUTDIR]       (default: a temp dir)
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="$HERE/.."
ROOT="$SRC/../../.."
OUT="${1:-$(mktemp -d)}"
mkdir -p "$OUT"
export TG_RUN_ROOT="$(cd "$OUT" && pwd)/run"
export TG_RUN_DIR="$TG_RUN_ROOT/pcdisplay"
mkdir -p "$TG_RUN_DIR"
CC="${HOST_CC:-gcc}"
INC="-I$SRC -I$SRC/gen -I$ROOT/device/lib/nanopb -I$ROOT/device/sdk"
CF="-std=gnu11 -Wall -Wextra -Wno-unused-parameter -pthread -g"
PB="$SRC/gen/eyepiece-rpc.pb.c $ROOT/device/lib/nanopb/pb_common.c $ROOT/device/lib/nanopb/pb_encode.c $ROOT/device/lib/nanopb/pb_decode.c"

# unit tests: each includes the source under test
for t in overlay_pool dispout_argb dispout_ownership; do
  $CC $CF $INC "$HERE/${t}_test.c" $PB -ldl -lm -o "$OUT/$t-test"
  "$OUT/$t-test"
done
$CC $CF $INC "$HERE/packed_alpha_test.c" "$SRC/yuv2bgra.c" $PB -o "$OUT/color-test"
"$OUT/color-test"

# protocol tests against the host bridge
bash "$SRC/build.sh" "$OUT" >/dev/null
$CC $CF $INC "$HERE/reconfig_protocol_test.c" $PB -o "$OUT/reconfig-test"
$CC $CF $INC "$HERE/stream_protocol_test.c" $PB -o "$OUT/stream-test"
for test in reconnect link reconfig before-configure wrong-codec; do
  args=(-N)
  if [ "$test" != reconnect ]; then
    args+=(-1)
    if [ "$test" != link ]; then args+=(-p 0); fi
  fi
  "$OUT/pcdisplay_bridge_host" "${args[@]}" >"$OUT/bridge.log" 2>&1 &
  pid=$!
  trap 'kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true' EXIT
  for _ in $(seq 100); do
    [ "$(cat "$TG_RUN_DIR/ready" 2>/dev/null)" = "$pid" ] && break
    kill -0 "$pid" || { cat "$OUT/bridge.log"; exit 1; }
    sleep 0.1
  done
  [ "$(cat "$TG_RUN_DIR/ready" 2>/dev/null)" = "$pid" ] || { cat "$OUT/bridge.log"; exit 1; }
  if [ "$test" = reconnect ]; then
    "$OUT/reconfig-test" reconnect
  elif [ "$test" = link ]; then
    "$OUT/reconfig-test"
  else
    port="$(sed -n 's/.*listening on [0-9.]*:\([0-9]*\).*/\1/p' "$OUT/bridge.log")"
    [ -n "$port" ] || { cat "$OUT/bridge.log"; exit 1; }
    if [ "$test" = reconfig ]; then "$OUT/reconfig-test" "$port"; else "$OUT/stream-test" "$port" "$test"; fi
  fi
  wait "$pid"
  [ ! -e "$TG_RUN_DIR/ready" ] || { echo "ready marker left after exit" >&2; exit 1; }
  trap - EXIT
done

# options of removed experiments stay rejected (a typo must not start a bridge)
for option in -E -D -P -a -T -t -f -B -R -M -Q -U -H -Z; do
  if "$OUT/pcdisplay_bridge_host" "$option" >/dev/null 2>&1; then
    echo "removed bridge option accepted: $option" >&2
    exit 1
  fi
done
echo "bridge tests passed"
