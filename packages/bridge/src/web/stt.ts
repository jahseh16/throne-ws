export interface SttDeps {
  apiKey: string;
  model: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

/** Speech-to-text through Groq's Whisper endpoint (OpenAI-compatible). Throws on failure. */
export async function transcribe(audio: Buffer, mime: string, deps: SttDeps): Promise<string> {
  const fetchFn = deps.fetchFn ?? fetch;
  const ext = mime.includes("ogg") ? "ogg" : mime.includes("mp4") || mime.includes("aac") ? "m4a" : mime.includes("wav") ? "wav" : "webm";
  const form = new FormData();
  form.set("file", new Blob([new Uint8Array(audio)], { type: mime }), `ptt.${ext}`);
  form.set("model", deps.model);
  form.set("language", "es");
  form.set("response_format", "json");
  form.set("temperature", "0");

  const res = await fetchFn("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: { authorization: `Bearer ${deps.apiKey}` },
    body: form,
    signal: AbortSignal.timeout(deps.timeoutMs ?? 15_000),
  });
  if (!res.ok) throw new Error(`stt HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const json = (await res.json()) as { text?: string };
  return (json.text ?? "").trim();
}
