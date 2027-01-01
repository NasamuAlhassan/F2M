import { config } from '../../config';
import type { RubricDoc } from '../../domain/types';
import { extractJson } from './extractJson';
import { modelOutputSchema, type GradingProvider, type GradingRequest, type GradingResult } from './types';

const trimSlash = (url: string) => url.replace(/\/+$/, '');

/**
 * The most photos one grading request carries. Groq's vision model (qwen/qwen3.8-27b) takes at
 * most three images a request and answers a 400 to a fourth, so a fourth photo would silently turn
 * a real grade into the stand-in. The grading flow picks which three (gradingFlow.ts).
 */
export const GRADING_MAX_IMAGES = 3;

/** One OpenAI-compatible host and the vision model on it. */
export interface GradingEndpoint {
  baseUrl: string;
  model: string;
  token?: string;
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;
}

const isHuggingFace = (url: string) => {
  try {
    return new URL(url).hostname.endsWith('huggingface.co');
  } catch {
    return false;
  }
};

/** The grading key for the primary host; on the AI assist's host, the assist's key, so it is entered once. */
function primaryToken(): string | undefined {
  if (config.GRADING_API_KEY) return config.GRADING_API_KEY;
  const sameHost = trimSlash(config.GRADING_BASE_URL) === trimSlash(config.LLM_BASE_URL);
  return sameHost ? config.LLM_API_KEY : config.HF_TOKEN;
}

/**
 * The second real grader, tried once when the first fails: by default Hugging Face's router with
 * HF_TOKEN. None when it is switched off (GRADING_FALLBACK_MODEL=off), has no key, or is the same
 * host and model as the first. The Hugging Face token only ever goes to Hugging Face.
 */
export function configuredFallback(primary: GradingEndpoint): GradingEndpoint | null {
  const model = config.GRADING_FALLBACK_MODEL;
  if (!model || model === 'off') return null;
  const baseUrl = config.GRADING_FALLBACK_BASE_URL;
  const token = config.GRADING_FALLBACK_API_KEY ?? (isHuggingFace(baseUrl) ? config.HF_TOKEN : undefined);
  if (!token) return null;
  if (trimSlash(baseUrl) === trimSlash(primary.baseUrl) && model === primary.model) return null;
  return { baseUrl, model, token };
}

/**
 * The JSON Schema the host is asked to hold the reply to (strict structured outputs). Strict mode
 * wants every property required and no extra ones; the bands and criteria are the rubric's own, so
 * the model cannot name a grade the rubric does not have. Zod checks the reply again either way.
 */
export function gradingJsonSchema(rubric: RubricDoc) {
  return {
    type: 'object',
    properties: {
      gradeBand: { type: 'string', enum: rubric.gradeBands },
      confidence: { type: 'number', minimum: 0, maximum: 1 },
      reasons: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            criterion: { type: 'string', enum: rubric.criteria.map((c) => c.key) },
            observation: { type: 'string' },
            bandForCriterion: { type: 'string', enum: rubric.gradeBands },
          },
          required: ['criterion', 'observation', 'bandForCriterion'],
          additionalProperties: false,
        },
      },
    },
    required: ['gradeBand', 'confidence', 'reasons'],
    additionalProperties: false,
  };
}

/** A host that does not offer strict structured outputs says so in its 400. */
const NO_STRUCTURED_OUTPUT = /response_format|json_schema|structured output/i;

const isTimeout = (err: unknown) => err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');

/** A 429's wait, in ms: `retry-after-ms`, else `retry-after` in seconds. Null when it gives none (or a date). */
function retryAfterMs(res: Response): number | null {
  const number = (name: string): number | null => {
    const raw = res.headers?.get?.(name);
    if (raw === null || raw === undefined || raw.trim() === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const ms = number('retry-after-ms');
  if (ms !== null) return ms;
  const seconds = number('retry-after');
  return seconds === null ? null : seconds * 1000;
}

/** Less than this left and a request is not worth starting. */
const MIN_REQUEST_MS = 1000;

/**
 * Open vision models over an OpenAI-compatible API (D-006, D-059): Groq runs qwen/qwen3.8-27b,
 * which reads photos, on its free tier; Hugging Face's router is the default host and the second
 * grader. The name stays 'hf' because graded records already carry it; `model` says which answered.
 *
 * Pipeline, all inside one time budget (40 s; a serverless request stops at 60 s):
 * - at most three photos, the rubric verbatim in the prompt, and the host asked for strict
 *   JSON-schema output bound to the rubric, so a malformed reply should not happen. A host that
 *   lacks structured outputs is asked once more in plain JSON mode.
 * - a 429 is retried once, after the host's `retry-after`, only when that wait is short and fits;
 *   a 500/503 once after a short pause; a dropped connection once. A timeout is not retried.
 * - the reply is checked with Zod against the rubric. If it still fails, one repair asks the model
 *   to resend its own reply as JSON, as text only: the photos are not sent again (each costs about
 *   2,000 tokens against a per-minute cap).
 * - if the first host fails, the second real grader is tried once, if one is set and time is left.
 * Throws when nothing real answered; the grading flow then decides what happens (gradingFlow.ts).
 */
export class HfGradingProvider implements GradingProvider {
  readonly name = 'hf' as const;

  constructor(
    private readonly opts: {
      model?: string;
      token?: string;
      baseUrl?: string;
      /** The second real grader; `undefined` reads it from the settings, `null` means none. */
      fallback?: GradingEndpoint | null;
      retryDelayMs?: number;
      /** The longest `retry-after` worth waiting for before moving on. */
      maxRetryAfterMs?: number;
      requestTimeoutMs?: number;
      budgetMs?: number;
    } = {},
  ) {}

  /** The hosts to try, in order: the configured grader, then the second one. */
  endpoints(): GradingEndpoint[] {
    const primary: GradingEndpoint = {
      baseUrl: this.opts.baseUrl ?? config.GRADING_BASE_URL,
      model: this.opts.model ?? config.GRADING_MODEL,
      token: this.opts.token ?? primaryToken(),
    };
    const fallback = this.opts.fallback === undefined ? configuredFallback(primary) : this.opts.fallback;
    return fallback ? [primary, fallback] : [primary];
  }

  /**
   * One chat completion on one host. `deadline`: when the whole grading must have answered. The
   * buyer is waiting on one request; a host that hangs must lose to the next one well before the
   * serverless limit, not take the request down with it.
   */
  private async chat(endpoint: GradingEndpoint, messages: ChatMessage[], schema: object, deadline: number): Promise<string> {
    let structured = true;
    let retried = false;
    let lastError = '';
    for (;;) {
      const left = deadline - Date.now();
      if (left < MIN_REQUEST_MS) throw new Error(`ran out of time${lastError ? `: ${lastError}` : ''}`);
      let res: Response;
      try {
        res = await fetch(`${trimSlash(endpoint.baseUrl)}/chat/completions`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${endpoint.token ?? ''}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: endpoint.model,
            max_tokens: 800,
            temperature: 0.1,
            messages,
            ...(structured ? { response_format: { type: 'json_schema', json_schema: { name: 'produce_grade', strict: true, schema } } } : {}),
          }),
          signal: AbortSignal.timeout(Math.min(left, this.opts.requestTimeoutMs ?? 20_000)),
        });
      } catch (err) {
        lastError = String(err);
        // A timeout already spent this host's share of the budget: move on. A dropped connection gets one more try.
        if (isTimeout(err) || retried) break;
        retried = true;
        continue;
      }
      if (res.ok) {
        const body = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
        const content = body.choices?.[0]?.message?.content;
        if (!content) throw new Error('empty completion');
        return content;
      }
      const text = await res.text();
      lastError = `${res.status} ${text.slice(0, 300)}`;
      if (res.status === 400 && structured && NO_STRUCTURED_OUTPUT.test(text)) {
        structured = false; // this host has no strict structured outputs: the prompt and Zod still hold the shape
        continue;
      }
      if (retried) break;
      const wait = res.status === 429 ? (retryAfterMs(res) ?? this.opts.retryDelayMs ?? 1000) : res.status >= 500 ? (this.opts.retryDelayMs ?? 1000) : null;
      if (wait === null) break; // another 4xx: the same request will fail the same way
      if (wait > (this.opts.maxRetryAfterMs ?? 8000) || Date.now() + wait + MIN_REQUEST_MS > deadline) break;
      retried = true;
      await new Promise((r) => setTimeout(r, wait));
    }
    throw new Error(lastError || 'no answer');
  }

  private async gradeOn(endpoint: GradingEndpoint, req: GradingRequest, deadline: number): Promise<GradingResult> {
    const zodSchema = modelOutputSchema(req.rubric);
    const jsonSchema = gradingJsonSchema(req.rubric);
    const exampleReason = req.rubric.criteria[0]!;
    const systemPrompt = [
      `You are a produce quality grader for ${req.commodityCode} in a Ghanaian farm-to-market marketplace.`,
      `Grade STRICTLY against this rubric (JSON):`,
      JSON.stringify(req.rubric),
      ``,
      `Rules:`,
      `- Assess EVERY criterion you can see evidence for; use each criterion's visualCues and bandDescriptors.`,
      `- The overall gradeBand is the WORST criterion band (aggregation: worst_criterion).`,
      `- confidence is 0..1: how clearly the photos support your call.`,
      `- Each reason's observation describes what YOU SEE in the photo, concretely.`,
      ``,
      `Respond with ONLY a JSON object, no prose, exactly this shape:`,
      JSON.stringify({
        gradeBand: req.rubric.gradeBands[1] ?? 'B',
        confidence: 0.82,
        reasons: [
          {
            criterion: exampleReason.key,
            observation: 'example: surface mould visible on roughly 10% of kernels near the bag seam',
            bandForCriterion: req.rubric.gradeBands[2] ?? 'C',
          },
        ],
      }),
    ].join('\n');
    const ask = `Grade this ${req.commodityCode} against the rubric. Reply with ONLY the JSON object.`;

    const messages: ChatMessage[] = [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: [
          { type: 'text', text: ask },
          ...req.images.slice(0, GRADING_MAX_IMAGES).map((img) => ({
            type: 'image_url' as const,
            image_url: { url: `data:${img.mime};base64,${img.base64}` },
          })),
        ],
      },
    ];

    const first = await this.chat(endpoint, messages, jsonSchema, deadline);
    try {
      return { ...zodSchema.parse(extractJson(first)), provider: 'hf', model: endpoint.model, raw: first };
    } catch {
      // Strict output should make this unreachable; a host without it may still wrap or bend the
      // JSON. One repair, text only: the model reformats its own reply, so the photos stay home.
      const repaired = await this.chat(
        endpoint,
        [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: ask },
          { role: 'assistant', content: first },
          {
            role: 'user',
            content: 'Your last reply was not valid JSON for the required schema. Resend ONLY the JSON object — no prose, no code fences.',
          },
        ],
        jsonSchema,
        deadline,
      );
      return { ...zodSchema.parse(extractJson(repaired)), provider: 'hf', model: endpoint.model, raw: repaired };
    }
  }

  async grade(req: GradingRequest): Promise<GradingResult> {
    const deadline = Date.now() + (this.opts.budgetMs ?? 40_000);
    const failures: string[] = [];
    for (const [i, endpoint] of this.endpoints().entries()) {
      // The second grader only when there is time for a real answer.
      if (i > 0 && deadline - Date.now() < 5 * MIN_REQUEST_MS) {
        failures.push(`${endpoint.model}: not tried, out of time`);
        break;
      }
      try {
        return await this.gradeOn(endpoint, req, deadline);
      } catch (err) {
        failures.push(`${endpoint.model}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    throw new Error(`Grading model failed: ${failures.join(' | ')}`);
  }
}
