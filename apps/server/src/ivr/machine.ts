import {
  assistListingDraft,
  finishVoiceCall,
  getActiveCallForPhone,
  getAsrProvider,
  getCallState,
  getMtProvider,
  getVoiceCall,
  markCallInProgress,
  resolveText,
  setCallNode,
  setCallState,
  type I18nText,
  type ListingAssist,
  type VoiceCall,
  deleteSetting,
  getSetting,
  setSetting,
} from '@ftm/core';
import { waitUntil } from '@vercel/functions';
import { holdResponse, promptResponse, sayResponse, type IvrInput } from './xml';

/**
 * IVR node — the voice twin of UssdScreen (D-027). say() returns i18n
 * {key, params}; the XML serializer below is the only place t() runs (D-012).
 *
 * Phase 2 (docs/PHASE2.md): a node says how it listens (`input`), a call
 * keeps memory between answers (`ctx.state`, saved after every step), and the
 * same keys work everywhere — 9 hears it again (`*` on a number step), 0 goes
 * back where a node says where back is.
 */
export interface IvrCtx {
  call: VoiceCall;
  locale: string;
  /** The call's memory between answers. Change it freely; it is saved after each step. */
  state: Record<string, unknown>;
}

/** What the farmer said: the transcript in their language, in English for the parsers, and the recording. */
export interface Heard {
  transcript: string;
  english: string;
  audioRef: string | null;
  /** The language-model assist's reading of a listing sentence (D-056): validated gap-fillers only, absent when it is off. */
  assist?: ListingAssist | null;
}

export type IvrResult =
  // Prompt again with another node (or the same one). `retry`: the answer was one this step cannot take.
  | { next: string; retry?: boolean }
  | { end: I18nText[]; outcome?: Record<string, unknown> };

export interface IvrNode {
  key: string;
  /** How this step listens. Default: one key press. A function when it changes during a call. */
  input?: IvrInput | ((ctx: IvrCtx) => IvrInput);
  /** Where 0 goes. Without it, 0 reaches onDigits like any key. */
  back?: string;
  /** This step uses 9 itself (a long menu), so 9 is not "hear again" here. */
  ownsNine?: boolean;
  /** Another step to go to instead of this one, decided when the call arrives here (a flow with two ways in). */
  redirect?(ctx: IvrCtx): string | null | Promise<string | null>;
  /** Return lines to say-and-hang-up instead of prompting (flow is moot / terminal). */
  guard?(ctx: IvrCtx): I18nText[] | null | Promise<I18nText[] | null>;
  say(ctx: IvrCtx): I18nText[] | Promise<I18nText[]>;
  onDigits?(digits: string, ctx: IvrCtx): IvrResult | Promise<IvrResult>;
  /** A recording, already heard and translated; null when it could not be understood at all. */
  onSpeech?(heard: Heard | null, ctx: IvrCtx): IvrResult | Promise<IvrResult>;
}

export interface IvrFlow {
  entry: string;
  nodes: IvrNode[];
}

const inputOf = (node: IvrNode, ctx: IvrCtx): IvrInput | undefined => (typeof node.input === 'function' ? node.input(ctx) : node.input);

// One registry for every flow's nodes, so a call can move between them (the
// listing line's menu hands over to the listing and offer steps).
const nodes = new Map<string, IvrNode>();
const entries = new Map<string, string>();

export function registerFlow(flowName: string, flow: IvrFlow): void {
  for (const n of flow.nodes) {
    if (nodes.has(n.key) && nodes.get(n.key) !== n) throw new Error(`IVR node ${n.key} registered twice`);
    nodes.set(n.key, n);
  }
  entries.set(flowName, flow.entry);
}

export interface VoiceAnswerRequest {
  callId?: string; // from our callback URL query
  phone: string; // gateway's callerNumber/phoneNumber
  sessionId: string;
  dtmfDigits?: string;
  /** A recording's URL (real gateway) or the simulator's typed stand-in for one. */
  recordingUrl?: string;
  transcript?: string;
  /** Coming back from a "one moment" hold: replay the step, it is not a missed answer. */
  hold?: boolean;
  /** The gateway says the call is over: nobody is on the line to hear a reply or a "one moment". */
  final?: boolean;
  /** Where the gateway should POST the next answer, for this call. */
  callbackUrl: (callId: string, extra?: string) => string;
}

/** Silence this many times in a row and the call ends politely. */
const MAX_MISSES = 2;
/** Wrong answers in a row (a key the step does not offer, a number that is not one) before the call ends politely, rather than asking for ever. */
const MAX_WRONG = 3;
/** "One moment" at most this many times for one step before the gateway voice reads it. */
const MAX_HOLDS = 2;

/**
 * Hearing a recording (ASR, then MT, in the Space) took 15 s live — longer
 * than a voice gateway waits for an answer. So a recording is heard in the
 * background: the call waits a few seconds, and if the hearing is not done it
 * says "one moment" and comes back for it (D-052). One server holds the work,
 * so an in-memory map is enough; a hearing nobody comes back for is dropped.
 */
const HEARING_WAIT_MS = 4000;
const MAX_HEARING_HOLDS = 6;
/** How long a recording that came with the end of the call is listened to before it is given up on. */
const FINAL_HEARING_WAIT_MS = 30_000;
const hearings = new Map<string, { node: string; heard: Promise<Heard | null>; holds: number }>();

/** A hearing's progress in the database, for the instance the redirect reaches (docs/HOSTING.md). */
interface SavedHearing {
  node: string;
  done: boolean;
  heard?: Heard | null;
  at: number;
  holds: number;
}
const HEARING_POLL_MS = 500;
const HEARING_GIVE_UP_MS = 60_000;
const hearingKey = (callId: string) => `hearing:${callId}`;

async function loadHearing(callId: string): Promise<SavedHearing | null> {
  const raw = await getSetting(hearingKey(callId));
  return raw ? (JSON.parse(raw) as SavedHearing) : null;
}

async function within<T>(p: Promise<T>, ms: number): Promise<{ done: true; value: T } | { done: false }> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<{ done: false }>((resolve) => {
    timer = setTimeout(() => resolve({ done: false }), ms);
  });
  const result = await Promise.race([p.then((value) => ({ done: true as const, value })), timeout]);
  clearTimeout(timer);
  return result;
}

/** The one step where a farmer says the whole listing in a breath — the only answer the language-model assist reads (D-056). */
export const LISTING_INTRO_NODE = 'list_intro';

async function hear(call: VoiceCall, req: VoiceAnswerRequest, nodeKey: string): Promise<Heard | null> {
  try {
    const transcript = (
      await getAsrProvider().transcribe({ audioRef: req.recordingUrl ?? null, hint: req.transcript ?? null, locale: call.locale })
    ).trim();
    if (!transcript) return null;
    const english =
      call.locale === 'en' ? transcript : (await getMtProvider().translate({ text: transcript, from: call.locale, to: 'en' })).trim();
    // Only the first, whole-listing answer — whether the call is a callback ('listing') or came in
    // through the line's menu ('line') — and only while nothing has been understood yet. Every later
    // answer (crop, quantity, price, community) is short and goes to the rules alone. Done here in the
    // background, where the call is already waiting on the hearing.
    const assist =
      nodeKey === LISTING_INTRO_NODE && !getCallState<{ draft?: unknown }>(call).draft ? await assistListingDraft(english).catch(() => null) : null;
    return { transcript, english, audioRef: req.recordingUrl ?? null, assist };
  } catch {
    return null; // an unheard answer is asked again, never guessed
  }
}

/**
 * Handle one leg of a call, Africa's Talking Voice style: the first POST has
 * nothing (play the prompt), later POSTs carry dtmfDigits or a recording.
 */
export async function handleVoiceAnswer(req: VoiceAnswerRequest): Promise<string> {
  const call = (req.callId ? await getVoiceCall(req.callId) : undefined) ?? await getActiveCallForPhone(req.phone);
  if (!call || ['completed', 'failed', 'no_answer'].includes(call.status)) {
    // No live call → no locale to speak in; English is the only honest choice.
    return sayResponse(resolveText('en', { key: 'voice.common.goodbye' }), 'en');
  }
  const entry = entries.get(call.flow);
  if (!entry || !nodes.has(entry)) return sayResponse(resolveText(call.locale, { key: 'voice.common.goodbye' }), call.locale);

  const ctx: IvrCtx = { call, locale: call.locale, state: getCallState(call) };
  const save = () => setCallState(call.id, ctx.state);
  const speak = (lines: I18nText[]) => lines.map((l) => ({ key: l.key, text: resolveText(call.locale, l) }));

  const end = async (lines: I18nText[], outcome: Record<string, unknown>) => {
    await save();
    await finishVoiceCall(call.id, 'completed', outcome);
    return sayResponse(speak(lines), call.locale);
  };

  const prompt = async (node: IvrNode): Promise<string> => {
    const elsewhere = await node.redirect?.(ctx);
    const other = elsewhere && elsewhere !== node.key ? nodes.get(elsewhere) : undefined;
    if (other) {
      await setCallNode(call.id, other.key);
      return prompt(other);
    }
    const gate = await node.guard?.(ctx);
    if (gate) return end(gate, { result: 'gone' });
    const { xml, pending } = await promptResponse(speak(await node.say(ctx)), call.locale, req.callbackUrl(call.id), inputOf(node, ctx));
    const holds = (ctx.state._holds as number | undefined) ?? 0;
    if (pending && holds < MAX_HOLDS) {
      // The farmer's own voice for this step is still being made: a short
      // "one moment" and straight back, rather than a stranger's voice now.
      ctx.state._holds = holds + 1;
      await save();
      return holdResponse(speak([{ key: 'voice.common.moment' }]), call.locale, req.callbackUrl(call.id, 'hold=1'));
    }
    ctx.state._holds = 0;
    await save();
    return xml;
  };

  const go = async (result: IvrResult): Promise<string> => {
    if ('end' in result) return end(result.end, { ...(req.dtmfDigits ? { digits: req.dtmfDigits.trim() } : {}), ...(result.outcome ?? {}) });
    const wrong = result.retry ? ((ctx.state._wrong as number | undefined) ?? 0) + 1 : 0;
    ctx.state._wrong = wrong;
    if (wrong >= MAX_WRONG) return end([{ key: 'voice.common.tooManyTries' }], { result: 'wrong_answers' });
    const next = nodes.get(result.next);
    if (!next) throw new Error(`IVR node ${result.next} is not registered`);
    await setCallNode(call.id, next.key);
    return prompt(next);
  };

  // First leg: answered — mark in progress, play the entry prompt.
  if (call.status !== 'in_progress' || !call.currentNode) {
    await markCallInProgress(call.id, req.sessionId);
    await setCallNode(call.id, entry);
    return prompt(nodes.get(entry)!);
  }

  const node = nodes.get(call.currentNode) ?? nodes.get(entry)!;

  /** A recording has been heard (or given up on): hand it to the step it answers. */
  const answered = async (forNode: IvrNode, heard: Heard | null): Promise<string> => {
    hearings.delete(call.id);
    await deleteSetting(hearingKey(call.id));
    if (heard) {
      // Keep what was said with the call (vision §5.3): reviewable, and data to improve the models.
      const log = ((ctx.state._heard as Heard[] | undefined) ?? []).slice(-11);
      ctx.state._heard = [...log, { ...heard, node: forNode.key }];
    }
    return go(await forNode.onSpeech!(heard, ctx));
  };

  /** Wait a little for the hearing; if it is still going, "one moment" and come back. */
  const hold = () => holdResponse(speak([{ key: 'voice.common.moment' }]), call.locale, req.callbackUrl(call.id, 'hold=1'));

  const awaitHearing = async (): Promise<string> => {
    const pending = hearings.get(call.id);
    if (pending) {
      // This instance is hearing it: wait for it here.
      const forNode = nodes.get(pending.node)!;
      const result = await within(pending.heard, HEARING_WAIT_MS);
      if (result.done) return answered(forNode, result.value);
      if (pending.holds >= MAX_HEARING_HOLDS) return answered(forNode, null); // asked again, never guessed
      pending.holds += 1;
      return hold();
    }
    // Serverless: the redirect may land on another instance than the one hearing the
    // recording, so the hearing's progress is read from the database (docs/HOSTING.md).
    const saved = await loadHearing(call.id);
    if (!saved) return prompt(node);
    const forNode = nodes.get(saved.node)!;
    for (let waited = 0; !saved.done && waited < HEARING_WAIT_MS; waited += HEARING_POLL_MS) {
      await new Promise((r) => setTimeout(r, HEARING_POLL_MS));
      const now = await loadHearing(call.id);
      if (now?.done) return answered(forNode, now.heard ?? null);
    }
    if (saved.done) return answered(forNode, saved.heard ?? null);
    if (saved.holds >= MAX_HEARING_HOLDS || Date.now() - saved.at > HEARING_GIVE_UP_MS) return answered(forNode, null);
    await setSetting(hearingKey(call.id), JSON.stringify({ ...saved, holds: saved.holds + 1 }));
    return hold();
  };

  if (req.hold) return hearings.has(call.id) || (await loadHearing(call.id)) ? await awaitHearing() : await prompt(node);

  // A recording.
  if (req.recordingUrl || req.transcript !== undefined) {
    ctx.state._misses = 0;
    if (!node.onSpeech) return prompt(node);
    const started: SavedHearing = { node: node.key, done: false, at: Date.now(), holds: 0 };
    await setSetting(hearingKey(call.id), JSON.stringify(started));
    const heard = hear(call, req, node.key);
    // Saved when done, for whichever instance the redirect reaches; kept alive past
    // this response by waitUntil (a no-op off Vercel, where the process just carries on).
    waitUntil(
      heard
        .then(async (h) => {
          if (await loadHearing(call.id)) await setSetting(hearingKey(call.id), JSON.stringify({ ...started, done: true, heard: h }));
        })
        .catch(() => {}),
    );
    hearings.set(call.id, { node: node.key, heard, holds: 0 });
    if (req.final) {
      // The farmer spoke and hung up. There is no line to say "one moment" on and no
      // redirect to come back by, so the recording is heard out here, and what it
      // answers (a voice note kept with a listing) is saved before the call is closed.
      const result = await within(heard, FINAL_HEARING_WAIT_MS);
      return answered(node, result.done ? result.value : null);
    }
    return awaitHearing();
  }

  const digits = req.dtmfDigits?.trim() ?? '';
  if (!digits) {
    // The gateway asked again with nothing pressed (a timeout).
    const misses = ((ctx.state._misses as number | undefined) ?? 0) + 1;
    ctx.state._misses = misses;
    if (misses > MAX_MISSES) return end([{ key: 'voice.common.noAnswer' }], { result: 'silent' });
    return prompt(node);
  }
  ctx.state._misses = 0;

  const input = inputOf(node, ctx) ?? 'key';
  const isNumberStep = input === 'number' || input === 'numberOrSpeech';
  if (isNumberStep ? digits === '*' : digits === '9' && !node.ownsNine) return prompt(node);
  if (!isNumberStep && digits === '0' && node.back) return go({ next: node.back });
  if (!node.onDigits) return prompt(node);
  return go(await node.onDigits(digits, ctx));
}

/** Test hook: forget this instance's in-memory hearings, as if the next request reached another instance. */
export function forgetLocalHearings(): void {
  hearings.clear();
}
