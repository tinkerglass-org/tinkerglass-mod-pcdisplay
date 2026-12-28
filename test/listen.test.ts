// The host bridge's TCP listener when the kernel refuses a socket: an LD_PRELOAD shim makes
// socket(AF_INET) fail, and the bridge must name that failure and fall back to the link stream only,
// or exit where the PC cannot use that (contract.json adb_port, the Goggles N3).
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { linuxC } from "../../../host/testing.ts";
import { killAll, tmpDir } from "../../../host/leftovers.ts";

const { after, before, test } = linuxC;

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const BIN = tmpDir("pcd-listen-");
const BRIDGE = join(BIN, "pcdisplay_bridge_host");
const SHIM = join(BIN, "nosocket.so");
const procs: ChildProcess[] = [];

before(() => {
  execFileSync(join(REPO, "mods/pcdisplay/bridge/build.sh"), [BIN], { stdio: "ignore" });
  writeFileSync(join(BIN, "nosocket.c"), `#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <sys/socket.h>
int socket(int domain, int type, int protocol) {
    if (domain == AF_INET) { errno = EMFILE; return -1; }
    int (*real)(int, int, int) = (int (*)(int, int, int))dlsym(RTLD_NEXT, "socket");
    return real(domain, type, protocol);
}
`);
  execFileSync("cc", ["-shared", "-fPIC", "-o", SHIM, join(BIN, "nosocket.c"), "-ldl"]);
});
after(async () => {
  await killAll(procs);
  rmSync(BIN, { recursive: true, force: true });
});

test("a refused socket is reported as such and the bridge stays up for the link stream", { timeout: 30_000 }, async () => {
  const run = tmpDir("pcd-listen-run-");
  mkdirSync(join(run, "pcdisplay"));
  const b = spawn(BRIDGE, ["-V", "-p", "0", "-l", "-"], {
    env: { ...process.env, LD_PRELOAD: SHIM, TG_RUN_ROOT: run, TG_RUN_DIR: join(run, "pcdisplay") },
    stdio: ["ignore", "ignore", "pipe"],
  });
  procs.push(b);
  let err = "";
  b.stderr!.on("data", (d: Buffer) => { err += d.toString(); });
  const end = Date.now() + 10_000;
  while (!/link stream only/.test(err) && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
  assert.equal(b.exitCode, null, err);
  b.kill("SIGTERM");
  rmSync(run, { recursive: true, force: true });
  assert.match(err, /socket: Too many open files \(link stream only\)/);
  assert.doesNotMatch(err, /bind\/listen/);
});

test("where the PC needs TCP, a refused socket ends the bridge instead of leaving one that says it is ready", { timeout: 60_000 }, async () => {
  const run = tmpDir("pcd-listen-run-"), out = join(BIN, "n3"), dir = join(run, "pcdisplay");
  mkdirSync(dir);
  // the header `tg dev build` generates for a platform with an adb_port, in place of the committed one
  writeFileSync(join(BIN, "n3.h"), "#define TG_PCDISPLAY_CONTRACT_H\n#define TG_PCDISPLAY_ADB_PORT 42420\n");
  writeFileSync(join(BIN, "n3cc"), `#!/bin/sh\nexec "\${N3_CC:-gcc}" -include "${join(BIN, "n3.h")}" "$@"\n`, { mode: 0o755 });
  execFileSync(join(REPO, "mods/pcdisplay/bridge/build.sh"), [out], { stdio: "ignore", env: { ...process.env, N3_CC: process.env.HOST_CC ?? "", HOST_CC: join(BIN, "n3cc") } });
  const b = spawn(join(out, "pcdisplay_bridge_host"), ["-V", "-l", "-"], {
    env: { ...process.env, LD_PRELOAD: SHIM, TG_RUN_ROOT: run, TG_RUN_DIR: dir },
    stdio: ["ignore", "ignore", "pipe"],
  });
  procs.push(b);
  let err = "";
  b.stderr!.on("data", (d: Buffer) => { err += d.toString(); });
  const code = await new Promise((r) => b.once("close", r));
  assert.equal(code, 1, err);
  assert.match(err, /over TCP only \(adb forward\); exiting/);
  assert.equal(existsSync(join(dir, "ready")), false);
  rmSync(run, { recursive: true, force: true });
});
