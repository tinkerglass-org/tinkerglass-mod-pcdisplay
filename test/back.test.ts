// A start from the goggles' menu hides their UI, warnings included, until the bridge ends. So it has to end when it has
// no picture to show, when it cannot read Back, and after Back even if DJI's decoder never returns.
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { connect } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { killAll, tmpDir } from "../../../host/leftovers.ts";
import { linuxC } from "../../../host/testing.ts";
import { CODEC, encode } from "../web/wire.ts";

const { after, before, test } = linuxC;
const MOD = resolve(import.meta.dirname, "..");
const TMP = tmpDir("pcd-back-");
const bridges: ChildProcess[] = [], buttons: number[] = [];

const library = (name: string, source: string) => {
  writeFileSync(join(TMP, `${name}.c`), source);
  execFileSync("cc", ["-shared", "-fPIC", "-o", join(TMP, `${name}.so`), join(TMP, `${name}.c`), "-ldl"]);
};
before(() => {
  execFileSync(join(MOD, "bridge/build.sh"), [TMP], { stdio: "ignore" });
  // -b reads the buttons in /dev/input. Here that is a folder of ours, never this computer's keyboard.
  library("keys", `#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#define OPEN(name) int name(const char *path, int flags, ...) { \\
    va_list a; va_start(a, flags); int mode = flags & O_CREAT ? va_arg(a, int) : 0; va_end(a); \\
    char own[512]; snprintf(own, sizeof own, "%s/%s", getenv("KEYS"), path + strlen("/dev/input/")); \\
    if (strncmp(path, "/dev/input/", strlen("/dev/input/"))) snprintf(own, sizeof own, "%s", path); \\
    return ((int (*)(const char *, int, ...))dlsym(RTLD_NEXT, #name))(own, flags, mode); }
OPEN(open) OPEN(open64)
`);
  // DJI's libraries as far as the bridge looks for them. The first call never returns.
  const calls = ["device_open", "device_start", "device_stop", "device_close", "mem_alloc", "mem_map", "mem_sync",
    "mem_free", "vdec_decstrm", "attach_vdec", "detach_vdec", "attach_ion_mem", "detach_ion_mem", "attach_disp",
    "detach_disp"].map((call) => `int duss_hal_${call}(void) { return 0; }\n`).join("");
  for (const name of ["libduml_hal", "libduml_vcodec"])
    library(name, `#include <unistd.h>\nint duss_hal_initialize(void *devices) { for (;;) pause(); }\n${calls}`);
});
after(async () => {
  await killAll(bridges);
  buttons.forEach(closeSync);
  rmSync(TMP, { recursive: true, force: true });
});

/** The bridge as the menu starts it (mod.json), with `more` options. `keys`: it finds its buttons. */
function start(name: string, { more = [] as string[], keys = true, env = {} } = {}) {
  const [{ args }] = (JSON.parse(readFileSync(join(MOD, "mod.json"), "utf8")) as { menu: { args: string[] }[] }).menu;
  const root = join(TMP, name), run = join(root, "pcdisplay"), input = join(root, "input");
  for (const dir of [run, input, join(root, "display")]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(root, "display/gui_hidden"), "alpha=0\n");      // core.display's answer: the UI is hidden
  let event0 = -1;
  if (keys) {
    execFileSync("mkfifo", [join(input, "event0")]);
    buttons.push(event0 = openSync(join(input, "event0"), "r+"));
  }
  const bridge = spawn(join(TMP, "pcdisplay_bridge_host"), [...args, ...more], {
    env: { ...process.env, LD_PRELOAD: join(TMP, "keys.so"), KEYS: input, TG_RUN_ROOT: root, TG_RUN_DIR: run, ...env },
    stdio: ["ignore", "ignore", "pipe"],
  });
  bridges.push(bridge);
  let log = "";
  bridge.stderr!.on("data", (d: Buffer) => { log += d; });
  const until = async (done: () => boolean, ms: number) => {
    for (const end = Date.now() + ms; !done() && Date.now() < end;) await sleep(20);
    return done();
  };
  return {
    lease: join(root, "display/gui_hide"), stream: join(run, "stream.sock"), log: () => log,
    says: (text: string) => until(() => log.includes(text), 5000),
    ends: (ms: number) => until(() => bridge.exitCode !== null || bridge.signalCode !== null, ms),
    back() {
      for (const down of [1, 0]) {
        const event = Buffer.alloc(24);                              // struct input_event: EV_KEY, KEY_BACK
        event.writeUInt16LE(1, 16);
        event.writeUInt16LE(158, 18);
        event.writeInt32LE(down, 20);
        writeSync(event0, event);
      }
    },
  };
}

test("without a picture the bridge ends and the UI comes back", { timeout: 60_000 }, async () => {
  const b = start("picture");                                        // DJI's decoder is not on this computer
  assert.ok(await b.says("GUI plane hidden") && await b.says("cannot open decoder"), b.log());
  assert.ok(await b.ends(3000), "it keeps the UI hidden");
  assert.equal(existsSync(b.lease), false);
});

test("without its buttons the bridge ends: Back could not end it", { timeout: 60_000 }, async () => {
  const b = start("buttons", { more: ["-N"], keys: false });
  assert.ok(await b.says("cannot open gpio_keys"), b.log());
  assert.ok(await b.ends(3000), "it stays without a way out");
});

test("Back ends the bridge", { timeout: 60_000 }, async () => {
  const b = start("back", { more: ["-N"] });
  assert.ok(await b.says("reading the buttons"), b.log());
  await sleep(2200);                                                 // nothing counts in the first 2 s
  b.back();
  assert.ok(await b.ends(3000), b.log());
});

test("Back brings the UI back although DJI's decoder never returns", { timeout: 60_000 }, async () => {
  const b = start("decoder", { env: { LD_LIBRARY_PATH: TMP } });
  assert.ok(await b.says("reading the buttons") && await b.says("GUI plane hidden"), b.log());
  const pc = connect(b.stream).on("error", () => {});
  pc.write(encode.configure("1", CODEC.H264));                       // waits for the decoder, busy with the waiting screen
  assert.ok(await b.says("client connected"), b.log());
  await sleep(2200);
  assert.ok(existsSync(b.lease), b.log());
  b.back();
  const ended = await b.ends(8000);
  pc.destroy();
  assert.ok(ended, "it still runs 8 s after Back");
  assert.equal(existsSync(b.lease), false, "the UI stays hidden");
});
