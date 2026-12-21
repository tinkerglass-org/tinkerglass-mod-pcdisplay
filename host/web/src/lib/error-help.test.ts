import { describe, expect, it } from "vitest";
import { errorHelp } from "./error-help";

describe("error help", () => {
  it("says what to do when other programs hold both link interfaces", () => {
    for (const message of [
      "cannot connect to the bridge over USB: both link interfaces of the goggles are in use by other programs",
      "both link interfaces of the goggles are in use by other programs (another eyepiece-pc)",
    ]) {
      const steps = errorHelp(message)?.steps.join(" ");
      expect(steps).toMatch(/second eyepiece-pc/);
      expect(steps).toMatch(/replug the goggles/);
    }
  });

  it("adds nothing to other errors", () => {
    expect(errorHelp("goggles not found in tinkerglass USB mode")).toBeNull();
    expect(errorHelp("")).toBeNull();
  });
});
