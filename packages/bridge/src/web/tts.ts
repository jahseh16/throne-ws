import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
import type { ChatLine } from "@throne/shared";
import { latamVoiceId } from "../names.js";

/** Turns text into mp3 bytes. Throws on failure. Injected in tests. */
export type Synth = (text: string, voiceId: string, pitchSt: number, rate: number) => Promise<Buffer>;

const MAX_CHARS = 400;
const SYNTH_TIMEOUT_MS = 12_000;
const CACHE_MAX = 80;
const MAX_PARALLEL = 3;
/** After this many failures in a row the neural voice is paused, and the browser voice takes over. */
const FAIL_LIMIT = 3;
const PAUSE_MS = 60_000;

/** Neural voices (Microsoft Edge "read aloud" service) with a cache and a circuit breaker. Never throws. */
export class TtsService {
  private cache = new Map<number, Buffer>();
  private inflight = new Map<number, Promise<Buffer | null>>();
  private fails = 0;
  private pausedUntil = 0;
  private active = 0;

  constructor(
    private readonly synth: Synth,
    private readonly now: () => number = Date.now,
  ) {}

  /** False while the breaker is open: clients then use the browser voice without even asking. */
  get available(): boolean {
    return this.now() >= this.pausedUntil;
  }

  async forLine(line: ChatLine): Promise<Buffer | null> {
    if (line.kind !== "vassal" || !line.voice || !line.text.trim() || line.id === undefined) return null;
    const hit = this.cache.get(line.id);
    if (hit) return hit;
    if (!this.available || this.active >= MAX_PARALLEL) return null;
    const id = line.id;
    let p = this.inflight.get(id);
    if (!p) {
      p = this.run(line).finally(() => this.inflight.delete(id));
      this.inflight.set(id, p);
    }
    return p;
  }

  private async run(line: ChatLine): Promise<Buffer | null> {
    this.active++;
    try {
      const text = line.text.slice(0, MAX_CHARS);
      const v = line.voice!;
      const audio = await Promise.race([
        this.synth(text, latamVoiceId(v.voiceId, v.gender), v.pitchSt, v.rate),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("tts timeout")), SYNTH_TIMEOUT_MS).unref()),
      ]);
      if (audio.length < 200) throw new Error("tts empty");
      this.fails = 0;
      this.cache.set(line.id!, audio);
      if (this.cache.size > CACHE_MAX) this.cache.delete(this.cache.keys().next().value as number);
      return audio;
    } catch {
      if (++this.fails >= FAIL_LIMIT) {
        this.pausedUntil = this.now() + PAUSE_MS;
        this.fails = 0;
      }
      return null;
    } finally {
      this.active--;
    }
  }
}

const VOICE_ID = /^[a-z]{2}-[A-Z]{2}-[A-Za-z]+Neural$/;

/** Real synthesizer: one short-lived connection per line (simple and robust against stale sockets). */
export const edgeSynth: Synth = async (text, voiceId, pitchSt, rate) => {
  if (!VOICE_ID.test(voiceId)) throw new Error("bad voice id");
  const tts = new MsEdgeTTS({ connectionTimeoutMs: 8_000, synthesisTimeoutMs: 10_000 });
  try {
    await tts.setMetadata(voiceId, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    const pitch = `${pitchSt >= 0 ? "+" : ""}${Math.round(pitchSt * 10) / 10}st`;
    const { audioStream } = tts.toStream(text, { pitch, rate: Math.min(1.6, Math.max(0.6, rate)) });
    const chunks: Buffer[] = [];
    for await (const c of audioStream) chunks.push(c as Buffer);
    return Buffer.concat(chunks);
  } finally {
    tts.close();
  }
};
