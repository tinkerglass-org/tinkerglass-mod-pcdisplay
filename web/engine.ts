// eyepiece-pc, run by the desktop app for this panel (`eyepiece-pc --rpc`): its control protocol, length-prefixed protobuf,
// over stdin and stdout, as the socket the control room's client expects.
import type { HostProgram } from "#tg/panel";
import type { RpcSocket } from "../host/web/src/lib/rpc.ts";

const MAX_FRAME = 8 * 1024 * 1024;
const STOP_MS = 3000;

/** Cuts a byte stream into frames, each with its 4-byte length. */
export class Frames {
  private rest = new Uint8Array(0);

  push(chunk: Uint8Array): Uint8Array<ArrayBuffer>[] {
    const all = new Uint8Array(this.rest.length + chunk.length);
    all.set(this.rest);
    all.set(chunk, this.rest.length);
    const out: Uint8Array<ArrayBuffer>[] = [];
    let at = 0;
    while (all.length - at >= 4) {
      const size = new DataView(all.buffer, at).getUint32(0);
      if (!size || size > MAX_FRAME) throw new Error("eyepiece-pc sent something else than its protocol");
      if (all.length - at < 4 + size) break;
      out.push(all.slice(at, at += 4 + size));
    }
    this.rest = all.slice(at);
    return out;
  }
}

export class Engine implements RpcSocket {
  readyState = 1;     // WebSocket.OPEN
  /** resolves with why it ended; "" after stop() */
  readonly ended: Promise<string>;
  private readonly messages: ((event: { data: unknown }) => void)[] = [];
  private readonly closes: (() => void)[] = [];
  private readonly stdin: WritableStreamDefaultWriter<Uint8Array>;
  private readonly program: HostProgram;
  private stopping = false;
  private failure = "";
  private said = "";

  constructor(program: HostProgram) {
    this.program = program;
    this.stdin = program.stdin.getWriter();
    this.stdin.closed.catch(() => {});
    this.ended = this.run();
  }

  private async run(): Promise<string> {
    const errors = this.log().catch(() => {});
    try {
      const frames = new Frames(), out = this.program.stdout.getReader();
      for (let r = await out.read(); !r.done; r = await out.read())
        for (const f of frames.push(r.value)) for (const listener of this.messages) listener({ data: f.buffer });
    } catch (e) {
      this.failure ||= e instanceof Error ? e.message : String(e);
      await this.program.kill().catch(() => {});
    }
    this.readyState = 3;    // WebSocket.CLOSED
    const code = await this.program.exited.catch(() => null);
    await errors;
    for (const listener of this.closes) listener();
    if (this.stopping) return "";
    return this.failure || this.said.trim().split("\n").at(-1) || `eyepiece-pc ended${code === null ? "" : ` with code ${code}`}`;
  }

  private async log(): Promise<void> {
    const text = new TextDecoder(), err = this.program.stderr.getReader();
    for (let r = await err.read(); !r.done; r = await err.read()) {
      const s = text.decode(r.value, { stream: true });
      console.info(`eyepiece-pc: ${s.trimEnd()}`);
      this.said = (this.said + s).slice(-2000);
    }
  }

  send(frame: Uint8Array<ArrayBuffer>): void { this.stdin.write(frame).catch(() => {}); }

  /** The client gives up on it: something is wrong with what it sent. */
  close(_code?: number, reason?: string): void {
    if (reason) this.failure ||= reason;
    else this.stopping = true;
    void this.end();
  }

  /** The end of its input stops the stream and ends it. */
  async stop(): Promise<void> {
    this.stopping = true;
    await this.end();
  }

  private async end(): Promise<void> {
    void this.stdin.close().catch(() => {});
    const timer = setTimeout(() => void this.program.kill().catch(() => {}), STOP_MS);
    await this.ended;
    clearTimeout(timer);
  }

  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(type: "close", listener: () => void): void;
  addEventListener(type: "message" | "close", listener: ((event: { data: unknown }) => void) | (() => void)): void {
    if (type === "message") this.messages.push(listener as (event: { data: unknown }) => void);
    else this.closes.push(listener as () => void);
  }
}
