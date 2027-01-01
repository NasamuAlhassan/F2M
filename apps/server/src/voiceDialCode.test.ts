import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, dialLine, listRegions, PLACEHOLDER_USSD_SHORTCODE, queueVoiceCall, registerFarmer, resolveText } from '@ftm/core';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';

/**
 * Spoken lines that tell the caller to dial the USSD code (commit bd2b9a5 did the same for texts).
 * *384*7247# is a placeholder nobody can dial: with the simulator off and no real code set, a call
 * says a whole sentence of its own instead, without the code. Cutting the sentence out, as a text
 * does, would leave speech that no longer joins up.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENGLISH = JSON.parse(fs.readFileSync(path.resolve(HERE, '../../../packages/core/src/i18n/catalogs/en.json'), 'utf8')) as Record<string, string>;
const REAL_CODE = '*920*55#';

let app: FastifyInstance;
const original = { simulator: config.simulatorEnabled, code: config.USSD_SHORTCODE, token: config.CARRIER_WEBHOOK_TOKEN };
// With the simulator off, the gateway's calls carry the shared secret (D-047).
const TOKEN = 'dial-code-test-secret';

beforeAll(async () => {
  app = await buildServer({ logger: false });
});
afterAll(async () => {
  await app.close();
});
afterEach(() => {
  config.simulatorEnabled = original.simulator;
  config.USSD_SHORTCODE = original.code;
  config.CARRIER_WEBHOOK_TOKEN = original.token;
});

/** The three cases: the placeholder with the simulator off, the simulator on, a real code. */
const CASES = [
  { name: 'the placeholder with the simulator off', simulator: false, code: PLACEHOLDER_USSD_SHORTCODE, named: null },
  { name: 'the simulator on', simulator: true, code: PLACEHOLDER_USSD_SHORTCODE, named: PLACEHOLDER_USSD_SHORTCODE },
  { name: 'a real code', simulator: false, code: REAL_CODE, named: REAL_CODE },
] as const;

const setCase = (c: (typeof CASES)[number]) => {
  config.simulatorEnabled = c.simulator;
  config.USSD_SHORTCODE = c.code;
  config.CARRIER_WEBHOOK_TOKEN = TOKEN;
};

const said = (xml: string) => [...xml.matchAll(/<Say[^>]*>([^<]*)<\/Say>/g)].map((m) => m[1]).join(' ').replaceAll('&amp;', '&');

/** The voice keys that name the code, or send the caller to dial one. */
const DIAL_KEYS = Object.keys(ENGLISH).filter((key) => key.startsWith('voice.') && !key.endsWith('NoCode') && /\{code\}|\bdial\b/i.test(ENGLISH[key]!));

describe('the voice lines that name the dial code', () => {
  it('are the ones this file knows, each with a whole sentence of its own without the code', () => {
    expect(DIAL_KEYS.sort()).toEqual(
      ['voice.bid.combinedAgreed', 'voice.bridge.stub', 'voice.join.noName', 'voice.list.failed', 'voice.list.notRegistered', 'voice.listing.couldNot'].sort(),
    );
    for (const key of DIAL_KEYS) {
      const twin = ENGLISH[`${key}NoCode`];
      expect(twin, `${key}NoCode`).toBeTruthy();
      expect(twin).not.toMatch(/\{code\}|\bdial\b|short code/i);
      // A whole line: it ends as the line with the code does.
      expect(twin!.trim().slice(-1)).toBe(ENGLISH[key]!.trim().slice(-1));
    }
  });

  it.each(CASES)('dialLine picks the line for $name', (c) => {
    setCase(c);
    const line = dialLine('voice.list.failed');
    const text = resolveText('en', line);
    if (c.named === null) {
      expect(line.key).toBe('voice.list.failedNoCode');
      expect(text).toBe('Sorry, we could not understand your listing. Please call again and speak slowly. Goodbye.');
    } else {
      expect(line.key).toBe('voice.list.failed');
      expect(text).toContain(`dial ${c.named} to list step by step`);
    }
  });

  it('are always spoken through dialLine, never with the code filled in by hand', () => {
    const files = [
      ...fs.readdirSync(path.join(HERE, 'ivr/flows')).map((f) => path.join(HERE, 'ivr/flows', f)),
      path.join(HERE, 'routes/voice.ts'),
    ].filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    const byHand = files.flatMap((file) => {
      const source = fs.readFileSync(file, 'utf8');
      return DIAL_KEYS.filter((key) => new RegExp(`'${key.replaceAll('.', '\\.')}'\\s*,\\s*\\{\\s*code:|key:\\s*'${key.replaceAll('.', '\\.')}'\\s*,\\s*params:\\s*\\{\\s*code:`).test(source)).map((key) => `${path.basename(file)}: ${key}`);
    });
    expect(byHand).toEqual([]);
  });
});

describe('a caller whose number cannot hold an account', () => {
  it.each(CASES)('hears how to join, with $name', async (c) => {
    setCase(c);
    const res = await app.inject({
      method: 'POST',
      url: `/voice/answer?token=${TOKEN}`,
      payload: new URLSearchParams({ sessionId: `withheld-${c.simulator}-${c.code}`, callerNumber: 'anonymous', isActive: '1' }).toString(),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    expect(res.statusCode).toBe(200);
    const heard = said(res.body);
    expect(heard).toContain('This phone number is not registered with Farm to Market.');
    expect(heard).toMatch(/Goodbye\.$/);
    if (c.named === null) {
      expect(heard).not.toContain(PLACEHOLDER_USSD_SHORTCODE);
      expect(heard).not.toMatch(/\bdial\b/i);
      expect(heard).toContain('call this line again');
    } else {
      expect(heard).toContain(`Please dial ${c.named} to register first.`);
    }
  });
});

describe('a new caller whose name is not caught', () => {
  /** Join by voice and give no name three times. */
  async function noName(phone: string): Promise<string> {
    const sessionId = `noname-${phone}`;
    let xml = '';
    const post = async (url: string, fields: Record<string, string>) => {
      const u = new URL(url, 'http://localhost:3000');
      const res = await app.inject({
        method: 'POST',
        url: u.pathname + u.search,
        payload: new URLSearchParams({ sessionId, callerNumber: phone, isActive: '1', ...fields }).toString(),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
      });
      expect(res.statusCode).toBe(200);
      xml = res.body;
    };
    const callback = (kind: 'GetDigits' | 'Record') => {
      const tag = new RegExp(`<${kind}[^>]*callbackUrl="([^"]+)"`).exec(xml);
      if (!tag) throw new Error(`no ${kind} in: ${xml}`);
      return tag[1]!.replaceAll('&amp;', '&');
    };
    await post(`/voice/answer?token=${TOKEN}`, {});
    await post(callback('GetDigits'), { dtmfDigits: '1' }); // agree and join
    const index = listRegions().findIndex((r) => r.code === 'ASHANTI');
    await post(callback('GetDigits'), { dtmfDigits: String((index % 8) + 1) });
    for (let i = 0; i < 3; i += 1) await post(callback('Record'), { transcript: '' });
    return said(xml);
  }

  it.each(CASES.map((c, i) => ({ ...c, phone: `+23320781009${i}` })))('is told what to do next, with $name', async (c) => {
    setCase(c);
    const heard = await noName(c.phone);
    expect(heard).toContain('Sorry, we could not catch your name.');
    if (c.named === null) {
      expect(heard).not.toContain(PLACEHOLDER_USSD_SHORTCODE);
      expect(heard).not.toMatch(/\bdial\b/i);
      expect(heard).toContain('Please call again and say your name slowly. Goodbye.');
    } else {
      expect(heard).toContain(`Please dial ${c.named} to join by text.`);
    }
  });
});

describe('the call-bridge stub', () => {
  it.each(CASES.map((c, i) => ({ ...c, phone: `+23320781010${i}` })))('points where it can, with $name', async (c) => {
    setCase(c);
    await registerFarmer({ phone: c.phone, name: `Bridge ${c.phone.slice(-3)}`, regionCode: 'ASHANTI' });
    const call = await queueVoiceCall({ phone: c.phone, locale: 'en', flow: 'bridge' });
    const res = await app.inject({
      method: 'POST',
      url: `/voice/answer?callId=${call.id}&token=${TOKEN}`,
      payload: new URLSearchParams({ sessionId: `bridge-${c.phone}`, callerNumber: c.phone, isActive: '1' }).toString(),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    const heard = said(res.body);
    expect(heard).toContain('Call bridging with translation is coming soon.');
    if (c.named === null) expect(heard).not.toMatch(/\bdial\b|short code/i);
    else expect(heard).toContain('dial the short code');
  });
});
