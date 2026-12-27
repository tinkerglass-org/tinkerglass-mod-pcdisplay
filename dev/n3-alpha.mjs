// SPDX-License-Identifier: AGPL-3.0-or-later
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const dir = resolve(root, "out/n3-alpha");
const manifest = JSON.parse(readFileSync(resolve(root, "mod.json"), "utf8"));
manifest.platforms = { zv300: "1.0.900" };
manifest.version += "-n3.alpha.1";
manifest.maturity = "alpha";
manifest.default = false;
// The release screenshots show the Goggles 3 and are not staged below.
delete manifest.images;
manifest.name = "PC Display (N3 alpha)";
manifest.summary = "USB monitor bench test for Goggles N3 firmware 01.00.0900.";
manifest.description = "Experimental. The bridge can hide the goggles UI while streaming. Keep the aircraft off. Hardware decoding, head tracking and UI recovery remain unverified.";
mkdirSync(dir, { recursive: true });
for (const file of ["bridge", "web", "eyepiece-rpc.proto", ...manifest.assets])
  cpSync(resolve(root, file), resolve(dir, file), { recursive: true });
writeFileSync(resolve(dir, "mod.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(dir);
