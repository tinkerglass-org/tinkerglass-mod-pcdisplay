// How the panel streams: the PC program (`pcdisplay --rpc`, the desktop app only) or this page (the app captures
// the screen, WebCodecs encodes it).
export type Mode = "program" | "browser";

export const MODE_KEY = "stream-mode";

const isMode = (value: string | null): value is Mode => value === "program" || value === "browser";

/** The saved choice, else the program where there is one (lower latency, any GPU, opentrack). */
export function resolveMode(saved: string | null, hasProgram: boolean): Mode {
  if (!hasProgram) return "browser";
  return isMode(saved) ? saved : "program";
}

/** What the header pill shows. */
export type Phase = "idle" | "starting" | "streaming";

/** The program's session phase (see rpc.md) as the panel's. */
export function programPhase(phase: string): Phase {
  if (phase === "running") return "streaming";
  // "connecting": the program runs but has not said yet whether it streams
  return phase === "connecting" || phase === "starting" || phase === "stopping" ? "starting" : "idle";
}
