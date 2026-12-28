// The host bridge's TCP listener when the kernel refuses a socket: an LD_PRELOAD shim makes
// socket(AF_INET) fail, and the bridge must name that failure and fall back to the link stream only,
// or exit where the PC cannot use that (contract.json adb_port, the Goggles N3).
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type AddressInfo } from "node:net";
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

/** The Goggles N3's bridge: with the header `tg dev build` generates there, in place of the committed one. */
function n3Bridge(): string {
  const out = join(BIN, "n3"), bridge = join(out, "pcdisplay_bridge_host");
  if (existsSync(bridge)) return bridge;
  writeFileSync(join(BIN, "n3.h"), '#define TG_PCDISPLAY_CONTRACT_H\n#define TG_PCDISPLAY_ADB_PORT 42420\n#define TG_PCDISPLAY_USB_ADDR "192.168.60.2"\n');
  writeFileSync(join(BIN, "n3cc"), `#!/bin/sh\nexec "\${N3_CC:-gcc}" -include "${join(BIN, "n3.h")}" "$@"\n`, { mode: 0o755 });
  execFileSync(join(REPO, "mods/pcdisplay/bridge/build.sh"), [out], { stdio: "ignore", env: { ...process.env, N3_CC: process.env.HOST_CC ?? "", HOST_CC: join(BIN, "n3cc") } });
  return bridge;
}

test("where the PC needs TCP, a refused socket ends the bridge instead of leaving one that says it is ready", { timeout: 60_000 }, async () => {
  const run = tmpDir("pcd-listen-run-"), dir = join(run, "pcdisplay");
  mkdirSync(dir);
  const b = spawn(n3Bridge(), ["-V", "-l", "-"], {
    env: { ...process.env, LD_PRELOAD: SHIM, TG_RUN_ROOT: run, TG_RUN_DIR: dir },
    stdio: ["ignore", "ignore", "pipe"],
  });
  procs.push(b);
  let err = "";
  b.stderr!.on("data", (d: Buffer) => { err += d.toString(); });
  const code = await new Promise((r) => b.once("close", r));
  assert.equal(code, 1, err);
  assert.match(err, /over TCP only \(adb forward, USB network\); exiting/);
  assert.equal(existsSync(join(dir, "ready")), false);
  rmSync(run, { recursive: true, force: true });
});

/** A bridge that shows nothing, with a free port. Resolves once it says that it listens `lines` times. */
async function listening(args: string[], lines: number): Promise<{ b: ChildProcess; port: number; log: () => string }> {
  const run = tmpDir("pcd-listen-run-");
  mkdirSync(join(run, "pcdisplay"));
  const b = spawn(BRIDGE, ["-N", "-H", "-p", "0", "-l", "-", ...args], {
    env: { ...process.env, TG_RUN_ROOT: run, TG_RUN_DIR: join(run, "pcdisplay") },
    stdio: ["ignore", "ignore", "pipe"],
  });
  procs.push(b);
  let err = "";
  b.stderr!.on("data", (d: Buffer) => { err += d.toString(); });
  const end = Date.now() + 10_000;
  while ((err.match(/listening on/g) ?? []).length < lines && b.exitCode === null && Date.now() < end)
    await new Promise((r) => setTimeout(r, 25));
  const port = Number(/listening on 127\.0\.0\.1:(\d+)/.exec(err)?.[1]);
  assert.ok(port, err);
  return { b, port, log: () => err };
}

/** The bridge says its Info first: the size of what comes first, or the reason why there is no connection. */
function firstMessage(host: string, port: number): Promise<number | string> {
  return new Promise((done) => {
    const s = connect({ host, port });
    s.setTimeout(5000, () => { s.destroy(); done("silence"); });
    s.on("error", (e: NodeJS.ErrnoException) => done(e.code ?? e.message));
    s.once("data", (d: Buffer) => { s.destroy(); done(d.readUInt32BE(0)); });
  });
}

test("-u: a PC gets in through the USB network's address and through loopback", { timeout: 30_000 }, async () => {
  const { b, port, log } = await listening(["-u", "127.0.0.2"], 2);
  assert.match(log(), new RegExp(`listening on 127\\.0\\.0\\.2:${port}\\n`));
  for (const host of ["127.0.0.2", "127.0.0.1", "127.0.0.2"]) {
    const first = await firstMessage(host, port);
    assert.ok(typeof first === "number" && first > 0 && first < 100, `${host}: ${first}\n${log()}`);
  }
  b.kill("SIGTERM");
});

test("-u: the bridge starts without the cable, when no interface has the address yet", { timeout: 30_000 }, async () => {
  const { b, port, log } = await listening(["-u", "192.0.2.1"], 2);
  assert.match(log(), new RegExp(`listening on 192\\.0\\.2\\.1:${port}\\n`));
  assert.equal(typeof await firstMessage("127.0.0.1", port), "number", log());
  b.kill("SIGTERM");
});

test("without -u, the Goggles 3 build only listens on loopback", { timeout: 30_000 }, async () => {
  const { b, port, log } = await listening([], 1);
  assert.equal(await firstMessage("127.0.0.2", port), "ECONNREFUSED", log());
  assert.equal(typeof await firstMessage("127.0.0.1", port), "number", log());
  b.kill("SIGTERM");
});

test("where the PC needs TCP, the USB network alone is enough", { timeout: 60_000 }, async () => {
  const taken = createServer();   // has loopback's port: the bridge only gets the other address
  await new Promise<void>((r) => taken.listen(0, "127.0.0.1", r));
  taken.unref();                  // a failure below must not keep the test process alive
  const port = (taken.address() as AddressInfo).port;
  const run = tmpDir("pcd-listen-run-"), dir = join(run, "pcdisplay");
  mkdirSync(dir);
  const b = spawn(n3Bridge(), ["-N", "-H", "-p", String(port), "-u", "127.0.0.2", "-l", "-"], {
    env: { ...process.env, TG_RUN_ROOT: run, TG_RUN_DIR: dir },
    stdio: ["ignore", "ignore", "pipe"],
  });
  procs.push(b);
  let err = "";
  b.stderr!.on("data", (d: Buffer) => { err += d.toString(); });
  const end = Date.now() + 10_000;
  while (!/listening on 127\.0\.0\.2/.test(err) && b.exitCode === null && Date.now() < end)
    await new Promise((r) => setTimeout(r, 25));
  assert.match(err, /bind\/listen :\d+ failed: Address already in use/);
  assert.equal(typeof await firstMessage("127.0.0.2", port), "number", err);
  assert.equal(readFileSync(join(dir, "ready"), "utf8").trim(), String(b.pid));
  b.kill("SIGTERM");
});
