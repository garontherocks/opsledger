// Minimal Gemini API client for the LLM judge (lab only; docs/llm-judge.md). The key is read from the environment
// (GEMINI_API_KEY in the desktop .env) and sent only in the x-goog-api-key header, never logged or recorded.
import type { Generation, TextProvider } from '../../apps/api/src/local-model.ts';

const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';

/** Gemini's responseSchema takes an OpenAPI subset: upper-case types, no additionalProperties or string lengths. */
export function toGeminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(toGeminiSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (['additionalProperties', 'maxLength', 'minLength', '$schema'].includes(key)) continue;
    if (key === 'type' && typeof value === 'string') out.type = value.toUpperCase();
    else if (key === 'properties' && value && typeof value === 'object')
      out.properties = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toGeminiSchema(v)]));
    else out[key] = toGeminiSchema(value);
  }
  return out;
}

export class QuotaExhausted extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QuotaExhausted';
  }
}

export class GeminiProvider implements TextProvider {
  private model: string;
  private key: string;
  private maxOutputTokens: number;
  modelVersion = '';
  private retryBaseMs: number;
  constructor(model: string, key: string, maxOutputTokens = 4096, retryBaseMs = 15000) {
    this.retryBaseMs = retryBaseMs;
    if (!/^[a-z0-9.-]+$/.test(model))
      throw new Error('Gemini model ids are lower-case letters, digits, dots and dashes');
    if (!key) throw new Error('Set GEMINI_API_KEY in .env');
    this.model = model;
    this.key = key;
    this.maxOutputTokens = maxOutputTokens;
  }

  async generate(prompt: string, format?: Record<string, unknown>): Promise<Generation> {
    const started = performance.now();
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(`${ENDPOINT}/${this.model}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': this.key },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0,
            maxOutputTokens: this.maxOutputTokens,
            ...(format ? { responseMimeType: 'application/json', responseSchema: toGeminiSchema(format) } : {}),
          },
        }),
        signal: AbortSignal.timeout(120000),
      });
      const body = (await response.json().catch(() => ({}))) as {
        error?: { message?: string; details?: { '@type'?: string; retryDelay?: string }[] };
        candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
        modelVersion?: string;
      };
      if (response.status === 429) {
        const message = body.error?.message ?? 'rate limited';
        const delay = body.error?.details?.find(d => d.retryDelay)?.retryDelay;
        const seconds = delay ? Number.parseFloat(delay) : NaN;
        // A per-minute limit says how long to wait; a daily limit does not clear within minutes.
        if (attempt < 3 && Number.isFinite(seconds) && seconds <= 90 && !/per ?day/i.test(message)) {
          await new Promise(resolve => setTimeout(resolve, (seconds + 1) * 1000));
          continue;
        }
        throw new QuotaExhausted(message.slice(0, 300));
      }
      // 500 and 503 mean the service is overloaded or briefly unavailable: wait and retry, 15 s, 30 s, then 60 s.
      if ((response.status === 503 || response.status === 500) && attempt < 3) {
        await new Promise(resolve => setTimeout(resolve, this.retryBaseMs * 2 ** attempt));
        continue;
      }
      if (!response.ok) throw new Error(`gemini_${response.status}: ${(body.error?.message ?? '').slice(0, 300)}`);
      const candidate = body.candidates?.[0];
      const text = (candidate?.content?.parts ?? [])
        .filter(p => !p.thought)
        .map(p => p.text ?? '')
        .join('');
      if (!text) throw new Error(`gemini_empty: finishReason ${candidate?.finishReason ?? 'none'}`);
      this.modelVersion = body.modelVersion ?? this.model;
      return {
        text,
        model: this.model,
        digest: this.modelVersion,
        runtime: 'gemini-api-v1beta',
        promptTokens: body.usageMetadata?.promptTokenCount ?? null,
        outputTokens: body.usageMetadata?.candidatesTokenCount ?? null,
        latencyMs: performance.now() - started,
        truncated: candidate?.finishReason === 'MAX_TOKENS',
      };
    }
  }
}
