import { afterEach, describe, expect, it, vi } from 'vitest';
import { rubricDocSchema } from '../../domain/types';
import { config } from '../../config';
import { configuredFallback, HfGradingProvider } from './hfProvider';

const rubric = rubricDocSchema.parse({
  gradeBands: ['A', 'B', 'C', 'REJECT'],
  aggregation: 'worst_criterion',
  criteria: [
    {
      key: 'mould',
      labelKey: 'rubric.maize.mould',
      visualCues: 'fuzz, caking',
      bandDescriptors: { A: 'none', B: 'specks', C: 'patches', REJECT: 'widespread' },
    },
  ],
});

const IMAGES = [{ mime: 'image/jpeg', base64: 'aGVsbG8=' }];

function chatResponse(content: string) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { content } }] }),
    text: async () => '',
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('HF grading provider', () => {
  it('repairs malformed JSON with one round-trip', async () => {
    const goodJson = JSON.stringify({
      gradeBand: 'C',
      confidence: 0.7,
      reasons: [{ criterion: 'mould', observation: 'patches near seam', bandForCriterion: 'C' }],
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(chatResponse('The maize looks mouldy, grade C I think.')) // no JSON at all
      .mockResolvedValueOnce(chatResponse('```json\n' + goodJson + '\n```'));
    vi.stubGlobal('fetch', fetchMock);

    const provider = new HfGradingProvider({ token: 'test', model: 'test/model', retryDelayMs: 0 });
    const result = await provider.grade({ commodityCode: 'MAIZE', rubric, images: IMAGES });

    expect(result.gradeBand).toBe('C');
    expect(result.provider).toBe('hf');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // The repair request includes the model's bad reply plus the demand for JSON only.
    const secondBody = JSON.parse(fetchMock.mock.calls[1]![1].body as string);
    expect(secondBody.messages.at(-1).content).toMatch(/not valid JSON/);
  });

  it('backs off through 503s and rejects bands outside the rubric', async () => {
    const badBand = JSON.stringify({ gradeBand: 'PREMIUM', confidence: 0.9, reasons: [] });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}), text: async () => 'loading' })
      .mockResolvedValueOnce(chatResponse(badBand)) // schema-invalid → triggers repair
      .mockResolvedValueOnce(chatResponse(badBand)); // repair also invalid → throw
    vi.stubGlobal('fetch', fetchMock);

    const provider = new HfGradingProvider({ token: 'test', model: 'test/model', retryDelayMs: 0 });
    await expect(provider.grade({ commodityCode: 'MAIZE', rubric, images: IMAGES })).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(3); // 503 retry + first + repair
  });
});

const GOOD = JSON.stringify({
  gradeBand: 'B',
  confidence: 0.8,
  reasons: [{ criterion: 'mould', observation: 'a few specks near the seam', bandForCriterion: 'B' }],
});

function failure(status: number, text: string, headers: Record<string, string> = {}) {
  return { ok: false, status, headers: new Headers(headers), json: async () => ({}), text: async () => text };
}

const bodyOf = (fetchMock: ReturnType<typeof vi.fn>, call: number) => JSON.parse(fetchMock.mock.calls[call]![1].body as string);
const imagesIn = (body: { messages: Array<{ content: unknown }> }) =>
  body.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((p: { type: string }) => p.type === 'image_url');

describe('HF grading provider: structured output, limits and the second grader', () => {
  it('asks for strict JSON-schema output bound to the rubric, and one request is enough', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(chatResponse(GOOD));
    vi.stubGlobal('fetch', fetchMock);

    const result = await new HfGradingProvider({ token: 'test', model: 'test/model', fallback: null }).grade({ commodityCode: 'MAIZE', rubric, images: IMAGES });

    expect(result).toMatchObject({ gradeBand: 'B', provider: 'hf', model: 'test/model' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const format = bodyOf(fetchMock, 0).response_format;
    expect(format.type).toBe('json_schema');
    expect(format.json_schema.strict).toBe(true);
    const schema = format.json_schema.schema;
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(['gradeBand', 'confidence', 'reasons']);
    expect(schema.properties.gradeBand.enum).toEqual(['A', 'B', 'C', 'REJECT']);
    expect(schema.properties.reasons.items.properties.criterion.enum).toEqual(['mould']);
    expect(schema.properties.reasons.items.additionalProperties).toBe(false);
  });

  it('never sends more than three photos in one request', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(chatResponse(GOOD));
    vi.stubGlobal('fetch', fetchMock);
    const five = [1, 2, 3, 4, 5].map((n) => ({ mime: 'image/jpeg', base64: Buffer.from(`photo ${n}`).toString('base64') }));

    await new HfGradingProvider({ token: 'test', model: 'test/model', fallback: null }).grade({ commodityCode: 'MAIZE', rubric, images: five });

    expect(imagesIn(bodyOf(fetchMock, 0))).toHaveLength(3);
  });

  it('asks once more in plain JSON mode when the host has no structured outputs', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(failure(400, '{"error":{"message":"response_format json_schema is not supported for this model"}}'))
      .mockResolvedValueOnce(chatResponse(GOOD));
    vi.stubGlobal('fetch', fetchMock);

    const result = await new HfGradingProvider({ token: 'test', model: 'test/model', fallback: null }).grade({ commodityCode: 'MAIZE', rubric, images: IMAGES });

    expect(result.gradeBand).toBe('B');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(bodyOf(fetchMock, 1).response_format).toBeUndefined();
  });

  it('repairs a bent reply as text only: the photos are not sent again', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(chatResponse('Grade B, I think.')).mockResolvedValueOnce(chatResponse(GOOD));
    vi.stubGlobal('fetch', fetchMock);

    await new HfGradingProvider({ token: 'test', model: 'test/model', fallback: null }).grade({ commodityCode: 'MAIZE', rubric, images: IMAGES });

    expect(imagesIn(bodyOf(fetchMock, 0))).toHaveLength(1);
    expect(imagesIn(bodyOf(fetchMock, 1))).toHaveLength(0);
  });

  it("waits out a 429's retry-after once when it is short, and moves on when it is long", async () => {
    const waited = vi
      .fn()
      .mockResolvedValueOnce(failure(429, 'rate limited', { 'retry-after': '0' }))
      .mockResolvedValueOnce(chatResponse(GOOD));
    vi.stubGlobal('fetch', waited);
    const provider = new HfGradingProvider({ token: 'test', model: 'test/model', fallback: null, retryDelayMs: 0 });
    expect((await provider.grade({ commodityCode: 'MAIZE', rubric, images: IMAGES })).gradeBand).toBe('B');
    expect(waited).toHaveBeenCalledTimes(2);

    // Only one retry: a second 429 ends this host's turn.
    const twice = vi
      .fn()
      .mockResolvedValueOnce(failure(429, 'rate limited', { 'retry-after': '0' }))
      .mockResolvedValueOnce(failure(429, 'rate limited', { 'retry-after': '0' }))
      .mockResolvedValue(chatResponse(GOOD));
    vi.stubGlobal('fetch', twice);
    await expect(provider.grade({ commodityCode: 'MAIZE', rubric, images: IMAGES })).rejects.toThrow(/429/);
    expect(twice).toHaveBeenCalledTimes(2);

    // A wait longer than is worth it, or longer than the time left, is not waited at all.
    const long = vi.fn().mockResolvedValueOnce(failure(429, 'rate limited', { 'retry-after': '30' })).mockResolvedValue(chatResponse(GOOD));
    vi.stubGlobal('fetch', long);
    await expect(provider.grade({ commodityCode: 'MAIZE', rubric, images: IMAGES })).rejects.toThrow(/429/);
    expect(long).toHaveBeenCalledTimes(1);
  });

  it('tries the second real grader once when the first fails, and says which model answered', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(failure(400, 'too many images in request'))
      .mockResolvedValueOnce(chatResponse(GOOD));
    vi.stubGlobal('fetch', fetchMock);

    const provider = new HfGradingProvider({
      baseUrl: 'https://primary.test/v1',
      token: 'primary-key',
      model: 'primary/vision',
      fallback: { baseUrl: 'https://secondary.test/v1/', model: 'secondary/vision', token: 'secondary-key' },
    });
    const result = await provider.grade({ commodityCode: 'MAIZE', rubric, images: IMAGES });

    expect(result).toMatchObject({ gradeBand: 'B', provider: 'hf', model: 'secondary/vision' });
    expect(fetchMock.mock.calls[0]![0]).toBe('https://primary.test/v1/chat/completions');
    expect(fetchMock.mock.calls[1]![0]).toBe('https://secondary.test/v1/chat/completions');
    expect(bodyOf(fetchMock, 1).model).toBe('secondary/vision');
    expect(fetchMock.mock.calls[1]![1].headers.Authorization).toBe('Bearer secondary-key');

    // Both failing is an error naming both, so the flow can decide; nothing real answered.
    const bothDown = vi.fn().mockResolvedValue(failure(402, 'credit spent'));
    vi.stubGlobal('fetch', bothDown);
    await expect(provider.grade({ commodityCode: 'MAIZE', rubric, images: IMAGES })).rejects.toThrow(/primary\/vision.*secondary\/vision/);
    expect(bothDown).toHaveBeenCalledTimes(2);
  });

  it('skips the second grader when there is no time left for a real answer', async () => {
    const timeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    const fetchMock = vi.fn().mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r, 60));
      throw timeout;
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new HfGradingProvider({
      token: 'test',
      model: 'primary/vision',
      budgetMs: 1100,
      fallback: { baseUrl: 'https://secondary.test/v1', model: 'secondary/vision', token: 'k' },
    });
    await expect(provider.grade({ commodityCode: 'MAIZE', rubric, images: IMAGES })).rejects.toThrow(/secondary\/vision: not tried/);
    expect(fetchMock).toHaveBeenCalledTimes(1); // the timed-out host is not asked twice either
  });

  it('reads the second grader from the settings: Hugging Face with HF_TOKEN, never the same model twice', () => {
    const before = {
      model: config.GRADING_FALLBACK_MODEL,
      base: config.GRADING_FALLBACK_BASE_URL,
      key: config.GRADING_FALLBACK_API_KEY,
      hf: config.HF_TOKEN,
    };
    const primary = { baseUrl: 'https://api.groq.com/openai/v1', model: 'qwen/qwen3.8-27b', token: 'g' };
    try {
      Object.assign(config, { GRADING_FALLBACK_MODEL: 'Qwen/Qwen3-VL-30B-A3B-Instruct', GRADING_FALLBACK_BASE_URL: 'https://router.huggingface.co/v1', GRADING_FALLBACK_API_KEY: undefined, HF_TOKEN: undefined });
      expect(configuredFallback(primary)).toBeNull(); // no key, no second grader

      config.HF_TOKEN = 'hf_test';
      expect(configuredFallback(primary)).toEqual({ baseUrl: 'https://router.huggingface.co/v1', model: 'Qwen/Qwen3-VL-30B-A3B-Instruct', token: 'hf_test' });
      expect(configuredFallback({ baseUrl: 'https://router.huggingface.co/v1/', model: 'Qwen/Qwen3-VL-30B-A3B-Instruct' })).toBeNull();

      // The Hugging Face token never goes to another host.
      config.GRADING_FALLBACK_BASE_URL = 'https://other.test/v1';
      expect(configuredFallback(primary)).toBeNull();
      config.GRADING_FALLBACK_API_KEY = 'other-key';
      expect(configuredFallback(primary)?.token).toBe('other-key');

      config.GRADING_FALLBACK_MODEL = 'off';
      expect(configuredFallback(primary)).toBeNull();
    } finally {
      Object.assign(config, { GRADING_FALLBACK_MODEL: before.model, GRADING_FALLBACK_BASE_URL: before.base, GRADING_FALLBACK_API_KEY: before.key, HF_TOKEN: before.hf });
    }
  });
});
