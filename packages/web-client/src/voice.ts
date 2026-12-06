import type { ChatLine, VoiceProfile, WebPlayer } from "@throne/shared";

/** Semitones -> speechSynthesis pitch multiplier (0..2, 1 = normal). */
export function pitchFromSemitones(st: number): number {
  return Math.min(2, Math.max(0.1, 2 ** (st / 12)));
}

export function clampRate(rate: number): number {
  return Math.min(1.6, Math.max(0.6, rate));
}

/** Volume by distance from the listening king: full inside `near`, silent past `far`. */
export function distanceVolume(listener: { x: number; y: number; z: number } | null, source: { x: number; y: number; z: number } | undefined, near = 6, far = 48): number {
  if (!listener || !source) return 1;
  const d = Math.hypot(listener.x - source.x, listener.y - source.y, listener.z - source.z);
  if (d <= near) return 1;
  if (d >= far) return 0.12; // never fully mute: you can still hear the village from afar
  return 1 - ((d - near) / (far - near)) * 0.88;
}

const FEMALE_HINT = /(female|mujer|helena|laura|sabina|paulina|monica|mónica|elvira|dalia|elena|salome|salomé|catalina|lucia|lucía|maria|maría|marisol|camila|paloma)/i;
const MALE_HINT = /(male|hombre|pablo|raul|raúl|jorge|alvaro|álvaro|tomas|tomás|gonzalo|lorenzo|diego|carlos|jorge|miguel|enrique)/i;

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * Picks a Spanish system voice for a vassal: same vassal -> same voice, preferring the right gender when the
 * voice names reveal it. Returns null if the browser has no Spanish voice at all.
 */
export function pickVoice(voices: { name: string; lang: string }[], vassalId: string, gender: VoiceProfile["gender"]): number | null {
  const all = voices.map((v, i) => ({ v, i })).filter(({ v }) => v.lang.toLowerCase().replace("_", "-").startsWith("es"));
  if (all.length === 0) return null;
  // Latin-American voices (es-MX, es-US, es-419, es-CO...) first; Spain's only if the browser has nothing else.
  const latam = all.filter(({ v }) => !/^es[-_]es$/i.test(v.lang));
  const es = latam.length > 0 ? latam : all;
  const hint = gender === "female" ? FEMALE_HINT : MALE_HINT;
  const other = gender === "female" ? MALE_HINT : FEMALE_HINT;
  const matching = es.filter(({ v }) => hint.test(v.name) && !(other.test(v.name) && !hint.test(v.name)));
  const pool = matching.length > 0 ? matching : es;
  return pool[hash(vassalId) % pool.length]!.i;
}

export interface SpeechPlan {
  text: string;
  pitch: number;
  rate: number;
  volume: number;
  voiceIndex: number | null;
}

export function planSpeech(line: ChatLine, voices: { name: string; lang: string }[], listener: WebPlayer | null, masterVolume: number, spatial: boolean): SpeechPlan | null {
  if (line.kind !== "vassal" || !line.text.trim()) return null;
  const profile = line.voice;
  const base = spatial ? distanceVolume(listener?.pos ?? null, line.pos) : 1;
  return {
    text: line.text,
    pitch: pitchFromSemitones(profile?.pitchSt ?? 0),
    rate: clampRate(profile?.rate ?? 1),
    volume: Math.min(1, Math.max(0, base * masterVolume)),
    voiceIndex: pickVoice(voices, line.vassalId ?? line.text, profile?.gender ?? "male"),
  };
}

/** Fetches the neural-voice mp3 for a chronicle line; null = "use the browser voice". */
export type AudioSource = (line: ChatLine) => Promise<Blob | null>;

/** Plays vassal lines one after another: neural voice from the bridge when available, else the browser's voice. */
export class Speaker {
  enabled = true;
  volume = 0.9;
  spatial = true;
  /** Set when the bridge offers neural voices. Any failure silently falls back to speechSynthesis. */
  audioSource: AudioSource | null = null;
  private queue: ChatLine[] = [];
  private busy = false;
  private generation = 0;
  private audio: HTMLAudioElement | null = null;
  listener: WebPlayer | null = null;
  /** Called with the vassal id while it talks (UI highlight); null when done. */
  onSpeaking: (vassalId: string | null) => void = () => undefined;

  get supported(): boolean {
    return typeof speechSynthesis !== "undefined" || (this.audioSource !== null && typeof Audio !== "undefined");
  }

  say(line: ChatLine): void {
    if (!this.enabled || !this.supported) return;
    this.queue.push(line);
    if (this.queue.length > 4) this.queue.splice(0, this.queue.length - 4); // never fall far behind real time
    this.pump();
  }

  /** Replay a line on demand (ignores the queue limit). */
  replay(line: ChatLine): void {
    if (!this.supported) return;
    this.queue.push(line);
    this.pump();
  }

  stop(): void {
    this.queue = [];
    this.busy = false;
    this.generation++;
    this.audio?.pause();
    this.audio = null;
    if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
    this.onSpeaking(null);
  }

  private pump(): void {
    if (this.busy) return;
    const line = this.queue.shift();
    if (!line) return;
    const voices = typeof speechSynthesis !== "undefined" ? speechSynthesis.getVoices() : [];
    const plan = planSpeech(line, voices, this.listener, this.volume, this.spatial);
    if (!plan) return this.pump();
    const gen = ++this.generation;
    this.busy = true;
    this.onSpeaking(line.vassalId ?? null);
    const done = (): void => {
      if (gen !== this.generation) return; // stopped meanwhile
      this.busy = false;
      this.onSpeaking(null);
      this.pump();
    };
    void this.play(line, plan, voices, gen, done);
  }

  private async play(line: ChatLine, plan: SpeechPlan, voices: { name: string; lang: string }[], gen: number, done: () => void): Promise<void> {
    if (this.audioSource && line.id !== undefined) {
      try {
        const blob = await this.audioSource(line);
        if (gen !== this.generation) return;
        if (blob && (await this.playBlob(blob, plan.volume, gen))) return done();
      } catch {
        /* fall through to the browser voice */
      }
      if (gen !== this.generation) return;
    }
    if (typeof speechSynthesis === "undefined") return done();
    const u = new SpeechSynthesisUtterance(plan.text);
    const v = plan.voiceIndex !== null ? (voices as SpeechSynthesisVoice[])[plan.voiceIndex] : undefined;
    if (v) {
      u.voice = v;
      u.lang = v.lang;
    } else {
      u.lang = "es-MX";
    }
    u.pitch = plan.pitch;
    u.rate = plan.rate;
    u.volume = plan.volume;
    u.onend = done;
    u.onerror = done;
    speechSynthesis.speak(u);
  }

  /** Resolves true when the clip played to the end, false if it could not play at all. */
  private playBlob(blob: Blob, volume: number, gen: number): Promise<boolean> {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(blob);
      const a = new Audio(url);
      a.volume = volume;
      this.audio = a;
      const finish = (ok: boolean): void => {
        URL.revokeObjectURL(url);
        if (this.audio === a) this.audio = null;
        resolve(ok && gen === this.generation);
      };
      a.onended = () => finish(true);
      a.onerror = () => finish(false);
      a.play().catch(() => finish(false));
    });
  }
}
