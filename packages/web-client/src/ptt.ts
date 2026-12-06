/** Push-to-talk recorder: hold to record, release to get the audio blob. */

const MIN_MS = 450;
const MAX_MS = 30_000;

export type PttResult = { blob: Blob } | { tooShort: true } | { error: string };

function pickMime(): string | undefined {
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  return candidates.find((m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m));
}

export class Recorder {
  private stream: MediaStream | null = null;
  private rec: MediaRecorder | null = null;
  private chunks: BlobPart[] = [];
  private startedAt = 0;
  private cutoff: number | undefined;
  recording = false;

  static get supported(): boolean {
    return typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";
  }

  async start(onAutoStop: () => void): Promise<string | null> {
    if (this.recording) return null;
    try {
      this.stream ??= await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch {
      return "No tengo permiso para usar el micrófono.";
    }
    const mime = pickMime();
    this.rec = new MediaRecorder(this.stream, mime ? { mimeType: mime } : undefined);
    this.chunks = [];
    this.rec.ondataavailable = (e) => e.data.size > 0 && this.chunks.push(e.data);
    this.rec.start();
    this.startedAt = performance.now();
    this.recording = true;
    this.cutoff = window.setTimeout(onAutoStop, MAX_MS);
    return null;
  }

  stop(): Promise<PttResult> {
    return new Promise((resolve) => {
      const rec = this.rec;
      if (!rec || !this.recording) return resolve({ error: "not recording" });
      window.clearTimeout(this.cutoff);
      this.recording = false;
      const elapsed = performance.now() - this.startedAt;
      rec.onstop = () => {
        if (elapsed < MIN_MS) return resolve({ tooShort: true });
        resolve({ blob: new Blob(this.chunks, { type: rec.mimeType || "audio/webm" }) });
      };
      rec.stop();
    });
  }

  /** Release the microphone (the browser's recording indicator goes off). */
  release(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }
}
