import assert from "node:assert/strict";
import { test } from "node:test";
import { programPhase, resolveMode } from "../web/mode.ts";

test("the program is the default where there is one, and a saved choice wins", () => {
  assert.equal(resolveMode(null, true), "program");
  assert.equal(resolveMode("browser", true), "browser");
  assert.equal(resolveMode("program", true), "program");
  assert.equal(resolveMode("nonsense", true), "program");
});

test("without the desktop app only the browser mode exists", () => {
  assert.equal(resolveMode(null, false), "browser");
  assert.equal(resolveMode("program", false), "browser");
});

test("the program's phases map to the panel's", () => {
  assert.equal(programPhase("running"), "streaming");
  assert.equal(programPhase("starting"), "starting");
  assert.equal(programPhase("stopping"), "starting");
  assert.equal(programPhase("idle"), "idle");
  assert.equal(programPhase("connecting"), "starting");
});
