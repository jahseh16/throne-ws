import { HttpError, type LlmProvider, type ProviderName } from "./types.js";

type FetchFn = typeof fetch;

async function postJson(
  fetchFn: FetchFn,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
): Promise<unknown> {
  const res = await fetchFn(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw new HttpError(res.status, `HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

/** Groq and OpenRouter both speak the OpenAI chat-completions dialect. */
export function openAiCompatible(opts: {
  name: ProviderName;
  baseUrl: string;
  apiKey: string;
  model: string;
  extraHeaders?: Record<string, string>;
  fetchFn?: FetchFn;
}): LlmProvider {
  const fetchFn = opts.fetchFn ?? fetch;
  return {
    name: opts.name,
    model: opts.model,
    async complete({ system, user, maxTokens }, signal) {
      const json = (await postJson(
        fetchFn,
        `${opts.baseUrl}/chat/completions`,
        { authorization: `Bearer ${opts.apiKey}`, ...opts.extraHeaders },
        {
          model: opts.model,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
          max_tokens: maxTokens,
          temperature: 0.9,
        },
        signal,
      )) as { choices?: { message?: { content?: string } }[] };
      return json.choices?.[0]?.message?.content ?? "";
    },
  };
}

/** Google AI Studio (Gemini generateContent). */
export function googleAi(opts: { apiKey: string; model: string; fetchFn?: FetchFn }): LlmProvider {
  const fetchFn = opts.fetchFn ?? fetch;
  return {
    name: "google",
    model: opts.model,
    async complete({ system, user, maxTokens }, signal) {
      const json = (await postJson(
        fetchFn,
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(opts.model)}:generateContent`,
        { "x-goog-api-key": opts.apiKey },
        {
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: "user", parts: [{ text: user }] }],
          generationConfig: { maxOutputTokens: maxTokens, temperature: 0.9, thinkingConfig: { thinkingBudget: 0 } },
        },
        signal,
      )) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
      return (json.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
    },
  };
}
