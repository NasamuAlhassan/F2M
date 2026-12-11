import fs from 'node:fs';
import path from 'node:path';
import {
  carrierCallbackUrl,
  carrierRequestAllowed,
  config,
  DomainError,
  endCallFromGateway,
  findOutboundCall,
  getLiveCallForSession,
  finishVoiceCall,
  getFarmerByPhone,
  getInboundCallForSession,
  getVoiceCall,
  normalizePhone,
  queueSms,
  startInboundCall,
  t,
  getMediaStore,
  mediaUrlAbsolute,
} from '@ftm/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { handleVoiceAnswer } from '../ivr/index';
import { sayResponse } from '../ivr/xml';

// Africa's Talking Voice wire format: form-encoded POSTs, XML replies.
const answerSchema = z.object({
  sessionId: z.string().default(''),
  isActive: z.string().optional(),
  callerNumber: z.string().optional(),
  phoneNumber: z.string().optional(),
  dtmfDigits: z.string().optional(),
  recordingUrl: z.string().optional(),
  // Mock-mode stand-in for the recording (the IVR tester types the speech).
  transcript: z.string().optional(),
  // What a real gateway also sends: which way the call goes, and the number it was made to.
  direction: z.string().optional(),
  destinationNumber: z.string().optional(),
});

const eventSchema = z.object({
  sessionId: z.string().optional(),
  isActive: z.string().optional(),
  clientRequestId: z.string().optional(),
});

/**
 * While the simulator is on, anyone may post here as any phone (D-047), and the server fetches
 * the recording it is handed. So only a recording the practice phone uploaded (/voice/upload-recording)
 * is heard: never an address inside the host's network, or a file too big to hold.
 */
function practiceRecording(url: string): boolean {
  const prefix = mediaUrlAbsolute('recordings/');
  return url.startsWith(prefix) && /^[0-9a-f-]{36}\.(wav|webm)$/i.test(url.slice(prefix.length));
}

/** Nothing to say: the answer to a notice, where any spoken reply would go unheard. */
const EMPTY_RESPONSE = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';

/** A gateway's number in the form the database keeps, or null when it is not a phone number we know how to read. */
function e164(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    return normalizePhone(raw);
  } catch {
    return null;
  }
}

export async function voiceRoutes(app: FastifyInstance): Promise<void> {
  // Only the carrier (or, while it is on, the simulator) may drive calls (D-047).
  app.addHook('onRequest', async (req, reply) => {
    if (!carrierRequestAllowed((req.query as { token?: unknown }).token)) {
      await reply.code(403).send({ error: { code: 'FORBIDDEN', message: 'Unknown caller' } });
    }
  });

  // The web handset simulator's stand-in for a carrier's recorded-call upload
  // (D-038 real audio path): the browser records the farmer's mic with
  // MediaRecorder, POSTs the blob here, and gets back a URL it hands to
  // /voice/answer as recordingUrl — the same field a real Africa's Talking
  // callback would carry. No DB row: unlike lot photos, a recording is
  // input to the ASR step, not a marketplace asset worth keeping after.
  // Simulator-only: a real carrier hosts its own recordings.
  if (config.simulatorEnabled) app.post('/voice/upload-recording', async (req, reply) => {
    const file = await req.file();
    if (!file) throw new DomainError('Attach an audio file', 'NO_FILE', 400);
    // Keep the container the client actually sent: the simulator now uploads
    // WAV (the language Space can't read WebM), older clients still send WebM.
    const isWav = file.mimetype.includes('wav') || file.filename.toLowerCase().endsWith('.wav');
    const fileName = `${crypto.randomUUID()}.${isWav ? 'wav' : 'webm'}`;
    const key = `recordings/${fileName}`;
    await getMediaStore().put(key, await file.toBuffer(), isWav ? 'audio/wav' : 'audio/webm');
    return reply.code(201).send({ recordingUrl: mediaUrlAbsolute(key) });
  });

  app.post('/voice/answer', async (req, reply) => {
    const body = answerSchema.parse(req.body ?? {});
    if (config.simulatorEnabled && body.recordingUrl && !practiceRecording(body.recordingUrl)) body.recordingUrl = undefined;
    const query = req.query as { callId?: string; hold?: string };
    const hold = query.hold;
    let placedId: string | undefined;
    let phone = body.callerNumber ?? body.phoneNumber ?? '';

    // The gateway's "this call is over" notice (isActive=0). It comes to this same URL, not
    // only to /voice/events, and it is not an answer: nothing is prompted, the call is closed.
    // One carrying a recording is still heard below (the answer to a step of a call, said as she hung up).
    if (body.isActive === '0' && !body.recordingUrl && body.transcript === undefined) {
      const ended = (query.callId ? await getVoiceCall(query.callId) : undefined) ?? (await getLiveCallForSession(body.sessionId));
      if (ended) await endCallFromGateway(ended);
      return reply.type('application/xml').send(EMPTY_RESPONSE);
    }

    // A call F2M placed: a real gateway's first POST comes to the one callback URL set on its
    // dashboard, without our call id. Found by the gateway's session id, or (when the gateway
    // says the call is outbound) by the number it is ringing. Otherwise it would be taken for
    // a farmer calling the listing line and answered with the wrong menu.
    if (!query.callId) {
      const placed = await findOutboundCall({
        sessionId: body.sessionId,
        phones: /^outbound$/i.test(body.direction ?? '') ? [e164(body.callerNumber), e164(body.destinationNumber), e164(body.phoneNumber)] : [],
      });
      if (placed) {
        placedId = placed.id;
        phone = placed.phone;
      }
    }
    const callId = query.callId ?? placedId;
    const callbackUrl = (id: string, extra?: string) => carrierCallbackUrl(`/voice/answer?callId=${id}${extra ? `&${extra}` : ''}`);
    const answer = (id: string) =>
      handleVoiceAnswer({
        callId: id,
        phone,
        sessionId: body.sessionId,
        dtmfDigits: body.dtmfDigits,
        recordingUrl: body.recordingUrl,
        transcript: body.transcript,
        hold: hold === '1',
        final: body.isActive === '0',
        callbackUrl,
      });

    // A voice gateway can only parse XML. Without this the global error
    // handler answers a DomainError with JSON — the caller hears dead air and
    // the leg hangs. /ussd has had the same guard from the start; this is the
    // twin surface catching up, degrading to a spoken apology like it does.
    try {
      const answered = await answerCall();
      // A recording that came with the end of the call has now been heard and put where it
      // belongs; the call itself is over, so it is closed rather than left to time out.
      if (body.isActive === '0') {
        const over = callId ? await getVoiceCall(callId) : await getLiveCallForSession(body.sessionId);
        if (over) await endCallFromGateway(over);
      }
      return answered;
    } catch (err) {
      req.log.error(err, 'voice answer handler failed');
      const locale = (await getFarmerByPhone(phone))?.locale ?? 'en';
      return reply
        .type('application/xml')
        .send(await sayResponse(t(locale, 'voice.list.failed', { code: config.USSD_SHORTCODE }), locale));
    }

    async function answerCall() {
    // No callId = an INBOUND call to the listing line. Phase 2: the farmer gets
    // a call row and the line's menu (sell, my listings, offers waiting), and
    // every later answer carries that call's id. Outbound flows keep theirs.
    if (!callId) {
      const farmer = await getFarmerByPhone(phone);
      const locale = farmer?.locale ?? 'en';
      const live = await getInboundCallForSession(body.sessionId);
      if (live) return reply.type('application/xml').send(await answer(live.id));
      // Words with no call around them are never a listing: nothing is published that has not
      // been read back and agreed to. Someone still on the line starts the call from the top
      // (the words are not used); someone gone is told by text that nothing was listed.
      if (body.isActive === '0') {
        if (farmer) await queueSms({ phone: farmer.phone, locale, templateKey: 'sms.listingFailed', params: { code: config.USSD_SHORTCODE } });
        return reply.type('application/xml').send(EMPTY_RESPONSE);
      }
      const number = e164(phone);
      // A withheld or foreign number cannot hold an account, so there is nobody to register.
      if (!number) {
        return reply
          .type('application/xml')
          .send(await sayResponse(t(locale, 'voice.list.notRegistered', { code: config.USSD_SHORTCODE }), locale));
      }
      const call = await startInboundCall({ phone: number, locale, sessionRef: body.sessionId });
      return reply.type('application/xml').send(await answer(call.id));
    }

    return reply.type('application/xml').send(await answer(callId));
    }
  });

  // Final call status events (hangup, no-answer). Payloads are advisory only —
  // a call we already completed stays completed.
  app.post('/voice/events', async (req, reply) => {
    const { callId } = req.query as { callId?: string };
    if (callId) {
      const call = await getVoiceCall(callId);
      if (call && ['placing', 'in_progress'].includes(call.status)) {
        await finishVoiceCall(callId, 'no_answer');
      }
      return reply.code(200).send({ ok: true });
    }
    // A real gateway posts to the events URL set on its dashboard, with its own session id
    // (and our id as clientRequestId when it echoes it), and only a finished call matters here.
    const body = eventSchema.parse(req.body ?? {});
    if (body.isActive !== '1') {
      const call =
        (body.clientRequestId ? await getVoiceCall(body.clientRequestId) : undefined) ?? (body.sessionId ? await getLiveCallForSession(body.sessionId) : undefined);
      if (call) await endCallFromGateway(call);
    }
    return reply.code(200).send({ ok: true });
  });
}
