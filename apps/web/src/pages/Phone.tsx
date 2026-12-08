import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Handset, WaveBars, type SoftKey } from '../components/handset';
import { Glyph } from '../components/engrave';
import { intlLocale } from '../api';
import { blobToWav } from '../lib/wav';
import { beep, listen, playClip, sayAloud, stopSound, unlockSound, type Listening } from '../lib/handsetAudio';
import { useT, type Translate } from '../lib/i18n';
import { formatMsisdn, normalizeGh, phoneProblem } from '../lib/phone';
import { SkipLink } from '../components/SkipLink';
import { LangSwitch } from '../components/LangSwitch';
import { OfflineBar } from '../components/OfflineBar';
import { usePublicConfig } from '../components/publicConfig';
import { AlertMark, backLinkCls, btnCls, btnGhostCls, btnTintedCls, EmptyState, FieldError, inputCls, pillCls, textLinkCls } from '../components/ui';
import { pillItemCls, SegmentedControl } from '../components/SlidingPill';
import { useScrolled } from '../lib/useScrolled';

/**
 * The handset simulator — one device that does USSD, voice and SMS, because
 * that is what one phone does.
 *
 * It speaks the real Africa's Talking wire formats against the real server:
 * form-encoded POST /ussd with the cumulative `text=a*b*c` history, and
 * POST /voice/answer returning call XML. Only the carrier is simulated; every
 * screen below is rendered by the same state machine a live shortcode would hit.
 *
 * Open it once per persona — /phone?as=farmer beside /phone?as=driver — and the
 * two handsets work the same trade from opposite ends.
 */

type Persona = 'farmer' | 'driver';
type Mode = 'idle' | 'ussd' | 'ringing' | 'incall';

/** Each browser gets its own sandbox SIM per persona: these prefixes plus four
 *  random digits. A shared default number would let any visitor read another
 *  visitor's messages and act as their farmer. */
const SIM_PREFIX: Record<Persona, string> = {
  farmer: '+23320000',
  driver: '+23354000',
};
/** Where the number lives when the browser will not keep it (private mode). */
const memorySims: Partial<Record<Persona, string>> = {};

function randomDigits(n: number): string {
  try {
    const a = new Uint32Array(n);
    crypto.getRandomValues(a);
    return [...a].map((x) => String(x % 10)).join('');
  } catch {
    return Array.from({ length: n }, () => String(Math.floor(Math.random() * 10))).join('');
  }
}

/** This browser's number for a persona: read back, or made once and kept. */
function sandboxNumber(persona: Persona): string {
  const key = `f2m_sim_${persona}`;
  const ok = (v: string | null | undefined): v is string => Boolean(v && v.startsWith(SIM_PREFIX[persona]) && /^\+233\d{9}$/.test(v));
  try {
    const saved = localStorage.getItem(key);
    if (ok(saved)) return saved;
  } catch {
    // Storage blocked: the in-memory number below still holds for this visit.
  }
  const remembered = memorySims[persona];
  if (ok(remembered)) return remembered;
  const made = `${SIM_PREFIX[persona]}${randomDigits(4)}`;
  memorySims[persona] = made;
  try {
    localStorage.setItem(key, made);
  } catch {
    // As above.
  }
  return made;
}

/** Numbers this browser has seen finish a registration, so the guide can stop
 *  telling the presenter to register. A hint only: the server stays the truth. */
const memoryRegistered = new Set<string>();
function wasRegistered(msisdn: string): boolean {
  if (memoryRegistered.has(msisdn)) return true;
  try {
    return localStorage.getItem(`f2m_sim_registered_${msisdn}`) === '1';
  } catch {
    return false;
  }
}
function rememberRegistered(msisdn: string): void {
  memoryRegistered.add(msisdn);
  try {
    localStorage.setItem(`f2m_sim_registered_${msisdn}`, '1');
  } catch {
    // Storage blocked: the in-memory set holds for this visit.
  }
}

/** A finished USSD session that typed a name and confirmed with 1 was a
 *  registration (or "already registered"): price look-ups never take letters,
 *  and selling is only open to a number that already registered. */
function looksLikeRegistration(history: string[]): boolean {
  return history.length >= 4 && history[history.length - 1] === '1' && history.some((h) => /[a-z]/i.test(h));
}

const SHORTCODE = '*384*7247#';

/** A call's purpose in words, never the server's flow code. */
function flowWords(flow: string | undefined, t: Translate): string {
  switch (flow) {
    case 'grade':
      return t('web.phone.flowGrade', 'Your grade is ready');
    case 'bridge':
      return t('web.phone.flowBridge', 'Connecting you to the buyer');
    case 'bid':
      return t('web.phone.flowBid', 'A buyer made an offer');
    case 'listing':
      return t('web.phone.flowListing', 'About your listing');
    case 'claim':
      return t('web.phone.flowClaim', 'A buyer reported a problem');
    case 'offer':
      return t('web.phone.flowOffer', 'A buyer has an offer for you');
    default:
      // Never claim an offer the call may not carry.
      return t('web.phone.flowCall', 'Farm to Market is calling');
  }
}

/** An SMS row's delivery state in words. */
function smsStatusWords(status: string, t: Translate): string {
  switch (status) {
    case 'delivered':
      return t('web.phone.smsDelivered', 'Delivered');
    case 'sent':
      return t('web.phone.smsSent', 'Sent');
    case 'failed':
      return t('web.phone.smsFailed', 'Not sent');
    default:
      return t('web.phone.smsSending', 'Sending');
  }
}

/** Multi-tap letter cycles per key, the way a real feature-phone keypad reads
 *  (`*` switches case/mode instead of contributing a character; `#` types
 *  itself literally). A USSD or DTMF reply is free text on the wire either
 *  way, so this is what makes typing a name — not just a menu digit —
 *  possible at all. */
const TAP_CYCLE: Record<string, string[]> = {
  '1': ['1'],
  '2': ['a', 'b', 'c', '2'],
  '3': ['d', 'e', 'f', '3'],
  '4': ['g', 'h', 'i', '4'],
  '5': ['j', 'k', 'l', '5'],
  '6': ['m', 'n', 'o', '6'],
  '7': ['p', 'q', 'r', 's', '7'],
  '8': ['t', 'u', 'v', '8'],
  '9': ['w', 'x', 'y', 'z', '9'],
  '0': [' ', '0', '+'],
};
type InputMode = 'abc' | 'ABC' | '123';
const NEXT_MODE: Record<InputMode, InputMode> = { abc: 'ABC', ABC: '123', '123': 'abc' };
/** A pause this long commits the pending letter, so the next tap of the same
 *  key starts a fresh character instead of continuing the cycle — "hello"
 *  needs the two Ls to land as two taps of 5, not one held cycle. */
const TAP_TIMEOUT_MS = 650;

interface VoiceCall {
  id: string;
  flow: string;
  status: string;
  createdAt: number;
}
interface SmsRow {
  message: string;
  status: string;
  createdAt: number;
}

/* ── The ringtone ──────────────────────────────────────────────
   Synthesized rather than shipped: no asset to load, nothing to
   404 on stage. Two square-wave chirps on a 1.4s cycle, matched to
   the shell's shiver so the phone looks and sounds like one object. */
function useRingtone(active: boolean, muted: boolean) {
  const ctxRef = useRef<AudioContext | null>(null);

  useEffect(() => {
    if (!active || muted) return;
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    ctxRef.current ??= new Ctor();
    const ctx = ctxRef.current;
    // Autoplay policy: this resolves once the presenter has touched anything.
    void ctx.resume().catch(() => undefined);

    const chirp = (freq: number, at: number, dur: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(freq, at);
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.14, at + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(at);
      osc.stop(at + dur + 0.03);
    };

    const ring = () => {
      if (ctx.state !== 'running') return;
      const t = ctx.currentTime;
      chirp(1318, t, 0.16);
      chirp(1046, t + 0.2, 0.16);
    };

    ring();
    const id = window.setInterval(ring, 1400);
    return () => window.clearInterval(id);
  }, [active, muted]);
}

/** One thing a call says: a recording to play, or text for a voice to read. */
type Line = { url: string } | { text: string };

/** What a call is waiting for after its last response, and where each kind of
 *  answer goes. A response can ask for one key, a number ended with #, speech,
 *  or a number or speech (PHASE2.md, "What a call can do"). */
interface CallStep {
  digits: 'none' | 'key' | 'number';
  record: boolean;
  digitsUrl: string | null;
  recordUrl: string | null;
}
const NO_STEP: CallStep = { digits: 'none', record: false, digitsUrl: null, recordUrl: null };

/** The server writes absolute callback URLs from its public base, which in a
 *  demo is a tunnel. The simulator posts to the same path and query on its own
 *  origin, so the dev proxy carries it and the token rides along. */
function toPath(url: string): string {
  const u = new URL(url, window.location.origin);
  return `${u.pathname}${u.search}`;
}

function newSessionId(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

/** The record button: a 50px capsule, filled tint to start and red while recording (white text: 5.06 / 6.25). */
function recordBtnCls(on: boolean): string {
  return `flex min-h-[50px] w-full items-center justify-center gap-2 rounded-full px-6 text-headline transition-[background-color,scale] motion-safe:not-disabled:active:scale-[0.97] disabled:opacity-40 ${
    on
      ? 'bg-[var(--red-fill)] text-white not-disabled:hover:bg-[var(--red-pressed)] not-disabled:active:bg-[var(--red-pressed)]'
      : 'bg-[var(--tint-fill)] text-[var(--on-tint)] not-disabled:hover:bg-[var(--tint-fill-hover)] not-disabled:active:bg-[var(--tint-pressed)]'
  }`;
}

/** An inline problem notice: the red wash with --label text and a red mark (red paragraphs are hard to read in sun). */
function Problem({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return (
    <p role="alert" className={`flex items-start gap-3 rounded-notice bg-[var(--red-wash)] px-4 py-3 text-subhead text-[var(--label)] ${className}`}>
      <AlertMark className="mt-px h-5 w-5 shrink-0 text-[var(--red)]" />
      <span className="min-w-0 flex-1">{children}</span>
    </p>
  );
}

/** A side card's heading: Title 2, as a Card header. */
const cardTitleCls = 'text-title2 text-[var(--label)]';
/** A disclosure row inside a card: the row press highlight and a chevron. */
const disclosureCls =
  '-mx-2 flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-field px-2 text-body text-[var(--label)] transition-colors duration-[var(--dur-highlight)] hover:bg-[var(--fill)] active:bg-[var(--highlight)] active:duration-0 [&::-webkit-details-marker]:hidden';
/** A hint under the handset: Footnote, --label-secondary (4.69 on the grey page). */
const handsetHintCls = 'mt-3 w-full max-w-[330px] text-center text-footnote text-[var(--label-secondary)]';

export function PhonePage() {
  const i18n = useT();
  const { t, code } = i18n;
  useEffect(() => {
    document.title = `${t('web.phone.tab', 'Handset simulator')} · Farm to Market`;
  }, [t]);
  const [params, setParams] = useSearchParams();
  const persona: Persona = params.get('as') === 'driver' ? 'driver' : 'farmer';
  const publicConfig = usePublicConfig();
  const scrolled = useScrolled();

  // This browser's own SIM, unless the presenter chose another test number.
  const sandbox = useMemo(() => sandboxNumber(persona), [persona]);
  const [override, setOverride] = useState<string | null>(null);
  const msisdn = override ?? sandbox;
  const [otherDraft, setOtherDraft] = useState('');
  const [otherError, setOtherError] = useState<string | null>(null);
  const otherErrorId = useId();
  // Has this browser seen this number register? Picks which guide to show.
  const [regSeen, setRegSeen] = useState<string | null>(null);
  const registered = regSeen === msisdn || wasRegistered(msisdn);
  const screenRef = useRef<HTMLDivElement | null>(null);

  const [mode, setMode] = useState<Mode>('idle');
  const [screen, setScreen] = useState<string>('');
  const [muted, setMuted] = useState(false);
  const [clock, setClock] = useState(() => new Date());
  const [busy, setBusy] = useState(false);
  const [wireError, setWireError] = useState<string | null>(null);

  // USSD session
  const sessionRef = useRef<string | null>(null);
  const historyRef = useRef<string[]>([]);

  // Voice call
  const callRef = useRef<VoiceCall | null>(null);
  const callSessionRef = useRef<string>('');
  const [speaking, setSpeaking] = useState(false);
  // What the call is waiting for right now, and where each answer goes.
  const [step, setStepState] = useState<CallStep>(NO_STEP);
  const stepRef = useRef<CallStep>(NO_STEP);
  const setStep = (s: CallStep) => {
    stepRef.current = s;
    setStepState(s);
  };
  const msisdnRef = useRef(msisdn);
  useEffect(() => {
    msisdnRef.current = msisdn;
  }, [msisdn]);
  const playTokenRef = useRef(0);
  // What the call said last, to say it again if the browser wanted a tap first.
  const linesRef = useRef<{ lines: Line[]; then: () => void } | null>(null);
  const [needsTap, setNeedsTap] = useState(false);
  const redirectsRef = useRef(0);
  const [spoken, setSpoken] = useState('');
  const [transcript, setTranscript] = useState('');
  const [recording, setRecording] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);
  const listeningRef = useRef<Listening | null>(null);

  // Composed reply — the line being typed for the current USSD prompt or DTMF
  // gather, built up over one or more keypad taps and sent as a whole on OK
  // (a menu digit is just a one-character line; a name is a longer one).
  const [compose, setCompose] = useState('');
  // Most prompts are numbered menus, so default to plain digits each screen —
  // switching to letters (for a name, say) is one tap of `*` away.
  const [inputMode, setInputMode] = useState<InputMode>('123');
  const tapRef = useRef<{ key: string; cycleIndex: number } | null>(null);
  const tapTimerRef = useRef<number | null>(null);

  // Swapping persona swaps SIM: a different number, and any live session dies.
  useEffect(() => {
    setOverride(null);
    setOtherDraft('');
    setOtherError(null);
    sessionRef.current = null;
    historyRef.current = [];
    callRef.current = null;
    callSessionRef.current = '';
    cancelListening();
    stopVoice();
    setStep(NO_STEP);
    setMode('idle');
    setScreen('');
    setCompose('');
    tapRef.current = null;
  }, [persona]);

  // Leaving the page hangs up: no voice or microphone carries on behind it.
  useEffect(
    () => () => {
      callSessionRef.current = '';
      listeningRef.current?.cancel();
      listeningRef.current = null;
      stopSound();
    },
    [],
  );

  // A session just opened (dial, answer, the listing line): put focus on the
  // screen so a keyboard or screen reader user lands where the words are.
  const prevModeRef = useRef<Mode>('idle');
  useEffect(() => {
    const prev = prevModeRef.current;
    prevModeRef.current = mode;
    if ((mode === 'ussd' || mode === 'incall') && (prev === 'idle' || prev === 'ringing')) {
      screenRef.current?.focus({ preventScroll: true });
    }
  }, [mode]);

  useEffect(() => {
    const id = window.setInterval(() => setClock(new Date()), 10_000);
    return () => window.clearInterval(id);
  }, []);

  const idle = mode === 'idle';

  /* ── Incoming calls ──
     Polled in the background too: the whole point is that the phone rings
     while you are looking at the buyer's tab. React Query pauses intervals in
     hidden tabs by default, which would defeat that entirely. */
  // The site said the simulator is off: no polling at all.
  const configOff = publicConfig?.simulator === false;
  const callsQuery = useQuery({
    queryKey: ['handset-calls', msisdn],
    queryFn: () => fetchJson<{ calls: VoiceCall[] }>(`/api/dev/voice-calls?phone=${encodeURIComponent(msisdn)}`),
    refetchInterval: 2000,
    refetchIntervalInBackground: true,
    enabled: !configOff && msisdn.length > 6 && (mode === 'idle' || mode === 'ringing'),
    retry: false,
  });

  const smsQuery = useQuery({
    queryKey: ['handset-sms', msisdn],
    queryFn: () => fetchJson<{ messages: SmsRow[] }>(`/api/dev/sms?phone=${encodeURIComponent(msisdn)}`),
    refetchInterval: 3000,
    refetchIntervalInBackground: true,
    enabled: !configOff && msisdn.length > 6,
    retry: false,
  });

  // The /api/dev routes exist only while the simulator is on, so a 404 from
  // them says the same thing as the config flag.
  const devGone = [callsQuery.error, smsQuery.error].some((e) => e instanceof HttpError && e.status === 404);
  const simOff = configOff || devGone;

  // A dead server must never look like a quiet one — that is the worst failure
  // mode on stage, so the wire's health is stated outright.
  const offline = !simOff && (callsQuery.isError || smsQuery.isError);
  // A server that is up but failing is a different fix from one that is off.
  const fault = callsQuery.error ?? smsQuery.error;
  const serverFault = fault instanceof HttpError && fault.fromServer ? fault : null;

  const pending = useMemo(
    // The listing line is a call this phone made, never one that rings it.
    () =>
      callsQuery.data?.calls.find((c) => c.flow !== 'line' && (c.status === 'placing' || c.status === 'in_progress')) ??
      null,
    [callsQuery.data],
  );

  useEffect(() => {
    if (mode === 'idle' && pending) {
      callRef.current = pending;
      setMode('ringing');
      setScreen('');
    }
    if (mode === 'ringing' && !pending) {
      // Cancelled at the far end before it was answered.
      callRef.current = null;
      setMode('idle');
    }
  }, [pending, mode]);

  useRingtone(mode === 'ringing', muted);

  /* ── USSD ── */
  const dial = useCallback(async () => {
    sessionRef.current = `sim-${Math.random().toString(36).slice(2, 10)}`;
    historyRef.current = [];
    setMode('ussd');
    setBusy(true);
    setWireError(null);
    try {
      const text = await postForm('/ussd', {
        sessionId: sessionRef.current,
        serviceCode: SHORTCODE,
        phoneNumber: msisdn,
        text: '',
      });
      applyUssd(text);
    } catch (err) {
      failWire(err);
    } finally {
      setBusy(false);
    }
  }, [msisdn]);

  const applyUssd = (text: string) => {
    // A fresh prompt starts a fresh reply — the line just sent, and whatever
    // key was mid-cycle, belong to the screen that's gone now.
    setCompose('');
    setInputMode('123');
    tapRef.current = null;
    if (text.startsWith('CON ')) {
      setScreen(text.slice(4));
    } else if (text.startsWith('END ')) {
      if (looksLikeRegistration(historyRef.current)) {
        rememberRegistered(msisdnRef.current);
        setRegSeen(msisdnRef.current);
      }
      setScreen(`${text.slice(4)}\n\n── ${t('web.phone.callEnded', 'Call ended')} ──`);
      sessionRef.current = null;
      historyRef.current = [];
      setMode('idle');
    } else {
      setScreen(text);
    }
  };

  const sendUssd = useCallback(
    async (input: string) => {
      if (!sessionRef.current) return;
      historyRef.current = [...historyRef.current, input];
      setBusy(true);
      try {
        const text = await postForm('/ussd', {
          sessionId: sessionRef.current,
          serviceCode: SHORTCODE,
          phoneNumber: msisdn,
          text: historyRef.current.join('*'),
        });
        applyUssd(text);
      } catch (err) {
        failWire(err);
      } finally {
        setBusy(false);
      }
    },
    [msisdn],
  );

  /** Hanging up tells the server. Africa's Talking would post this to the events
   *  URL; without it the session row lingers until TTL and a re-dial mid-flow
   *  resumes a menu the caller thought they had left. */
  const hangUp = useCallback(async () => {
    const id = sessionRef.current;
    sessionRef.current = null;
    historyRef.current = [];
    cancelListening();
    endCall(false);
    setScreen('');
    setCompose('');
    tapRef.current = null;
    if (id) {
      try {
        await fetch('/api/dev/ussd-end', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId: id }),
        });
      } catch {
        // Best effort — the session expires on its own soon enough.
      }
    }
  }, []);

  /* ── Voice ── */
  const failWire = (err: unknown) => {
    setWireError(
      err instanceof LineError
        ? t('web.phone.lineFailed', 'The line failed ({status}). Try again.', { status: err.status })
        : err instanceof WireMessage
          ? err.message
          : t('web.phone.dropped', 'The network dropped the call. Try again.'),
    );
  };

  /** Says a response's lines in order, as the gateway does: its recordings, and its text in
   *  the browser's voice. `then` runs once they have all been said. */
  const speakLines = async (lines: Line[], then: () => void) => {
    const token = ++playTokenRef.current;
    linesRef.current = { lines, then };
    setNeedsTap(false);
    setSpeaking(true);
    for (const line of lines) {
      const how = 'url' in line ? await playClip(line.url) : await sayAloud(line.text);
      if (token !== playTokenRef.current) return;
      if (how === 'refused') {
        setSpeaking(false);
        setNeedsTap(true);
        return;
      }
    }
    setSpeaking(false);
    then();
  };

  /** Cuts the voice off: the caller answered over it, or hung up. */
  const stopVoice = () => {
    playTokenRef.current += 1;
    setSpeaking(false);
    setNeedsTap(false);
    stopSound();
  };

  const hearAgain = () => {
    unlockSound();
    const last = linesRef.current;
    if (last) void speakLines(last.lines, last.then);
  };

  const endCall = (showEnded: boolean) => {
    cancelListening();
    stopVoice();
    setStep(NO_STEP);
    setSpoken('');
    callRef.current = null;
    callSessionRef.current = '';
    redirectsRef.current = 0;
    if (showEnded) setScreen((sc) => `${sc}\n\n── ${t('web.phone.callEnded', 'Call ended')} ──`);
    setMode('idle');
  };

  /** One leg of a call: post the answer, then act on the XML that comes back.
   *  Resolves true when the server answered. */
  const exchange = async (path: string, answerFields: Record<string, string>): Promise<boolean> => {
    cancelListening();
    stopVoice();
    setStep(NO_STEP);
    setBusy(true);
    setWireError(null);
    try {
      const xml = await postForm(path, {
        sessionId: callSessionRef.current,
        isActive: '1',
        callerNumber: msisdnRef.current,
        ...answerFields,
      });
      speakXml(xml);
      return true;
    } catch (err) {
      failWire(err);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const speakXml = (xml: string) => {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const lines = [...doc.querySelectorAll('Say, Play')].flatMap((n): Line[] => {
      if (n.tagName === 'Play') {
        // As given: on the hosted site recordings live on the file store's own address.
        const url = n.getAttribute('url');
        return url ? [{ url }] : [];
      }
      const text = n.textContent?.trim();
      return text ? [{ text }] : [];
    });
    const said = lines.flatMap((l) => ('text' in l ? [l.text] : []));
    const gather = doc.querySelector('GetDigits');
    const record = doc.querySelector('Record');
    const redirect = doc.querySelector('Redirect')?.textContent?.trim() || null;

    // A recorded voice sends audio rather than text (D-040): the screen then says whose turn it is.
    setScreen(said.length ? said.join('\n\n') : redirect ? t('web.phone.oneMoment', 'One moment please…') : lines.length ? '' : '…');
    setStep({
      // No numDigits means a number ended with #; numDigits="1" is one key.
      digits: !gather ? 'none' : gather.getAttribute('numDigits') === '1' ? 'key' : 'number',
      record: Boolean(record),
      digitsUrl: gather?.getAttribute('callbackUrl') || null,
      recordUrl: record?.getAttribute('callbackUrl') || null,
    });
    setCompose('');
    setInputMode('123');
    tapRef.current = null;
    if (!redirect) redirectsRef.current = 0;

    const session = callSessionRef.current;
    void speakLines(lines, () => {
      if (callSessionRef.current !== session) return;
      if (redirect) {
        // "One moment" while the voice is prepared, then the gateway fetches
        // the same step again. A loop that never settles stops here.
        redirectsRef.current += 1;
        if (redirectsRef.current > 4) {
          failWire(new WireMessage(t('web.phone.redirectLoop', 'The call kept saying "one moment". Hang up and try again.')));
          return;
        }
        void exchange(toPath(redirect), {});
      } else if (record) {
        // The question has been asked: beep, and listen without being told to.
        if (record.getAttribute('playBeep') !== 'false') beep();
        window.setTimeout(() => {
          if (callSessionRef.current === session && stepRef.current.record) void listenForAnswer();
        }, 300);
      } else if (!gather) {
        window.setTimeout(() => {
          if (callSessionRef.current === session) endCall(true);
        }, 900);
      }
    });
  };

  /** Picks up a ringing call (no digits), or sends keys to wherever the last
   *  GetDigits asked for them. */
  const answer = useCallback(async (digits?: string) => {
    const call = callRef.current;
    const url = digits !== undefined ? stepRef.current.digitsUrl : null;
    const path = url ? toPath(url) : call ? `/voice/answer?callId=${encodeURIComponent(call.id)}` : null;
    if (!path) return;
    unlockSound();
    callSessionRef.current ||= newSessionId('ivr');
    setMode('incall');
    await exchange(path, digits === undefined ? {} : { dtmfDigits: digits });
  }, []);

  const reject = useCallback(async () => {
    const call = callRef.current;
    callRef.current = null;
    setMode('idle');
    setScreen('');
    if (call) {
      try {
        await postForm(`/voice/events?callId=${encodeURIComponent(call.id)}`, { status: 'NoAnswer' });
      } catch {
        // The sweep expires unanswered calls regardless.
      }
    }
  }, []);

  /** Where speech goes. In a call, to the Record step's callbackUrl (it
   *  carries the callId). With no call up, to the open listing line (D-038),
   *  whose first leg has no callId yet. */
  const sendSpeech = async (fields: { transcript: string } | { recordingUrl: string }): Promise<boolean> => {
    const st = stepRef.current;
    if (st.record) {
      const url = st.recordUrl ?? st.digitsUrl;
      if (!url) {
        failWire(new WireMessage(t('web.phone.noAnswerUrl', 'The call did not say where to send the answer.')));
        return false;
      }
      return exchange(toPath(url), fields);
    }
    return openListingLine(fields);
  };

  /** Rings the open listing line. With nothing said yet it answers with its
   *  menu, and the call carries its own id from then on; with a transcript or
   *  recording it is the one-breath listing. */
  const openListingLine = (fields: Record<string, string>): Promise<boolean> => {
    unlockSound();
    callSessionRef.current = newSessionId('ivr');
    redirectsRef.current = 0;
    setMode('incall');
    setScreen(`… ${t('web.phone.callingLine', 'Calling the listing line')}`);
    return exchange('/voice/answer', fields);
  };

  /** Typed text stands in for the recording that ASR would transcribe, for
   *  when the mic isn't available. */
  const speakListing = useCallback(async () => {
    if (!transcript.trim()) return;
    if (await sendSpeech({ transcript: transcript.trim() })) setTranscript('');
  }, [transcript]);

  const sendSpoken = useCallback(async () => {
    if (!spoken.trim()) return;
    if (await sendSpeech({ transcript: spoken.trim() })) setSpoken('');
  }, [spoken]);

  /** Real audio: record the mic, upload the clip, and let the ASR model
   *  transcribe it. Starts by itself when a call asks a question, or from the
   *  button; stops by itself when the speaker does. */
  const listenForAnswer = async () => {
    if (listeningRef.current) return;
    setMicError(null);
    // A listing is a whole sentence: allow a longer breath in the middle of it.
    const session = listen(stepRef.current.record ? {} : { quietMs: 2200 });
    listeningRef.current = session;
    setRecording(true);
    let blob: Blob | null;
    try {
      blob = await session.done;
    } catch (err) {
      if (listeningRef.current !== session) return;
      listeningRef.current = null;
      setRecording(false);
      setMicError(
        err instanceof DOMException && err.name === 'NotAllowedError'
          ? t('web.phone.micDenied', 'The browser did not allow the microphone. Allow it, or type what you would say.')
          : t('web.phone.micFailed', 'Could not reach the microphone. You can type what you would say instead.'),
      );
      return;
    }
    if (listeningRef.current !== session) return; // answered another way, or hung up
    listeningRef.current = null;
    setRecording(false);
    if (blob) await uploadAndSend(blob);
    else setMicError(t('web.phone.heardNothing', 'Nothing was heard. Tap to try again, or type what you would say.'));
  };

  const cancelListening = () => {
    const session = listeningRef.current;
    listeningRef.current = null;
    session?.cancel();
    setRecording(false);
  };

  const startRecording = () => {
    unlockSound();
    stopVoice();
    return listenForAnswer();
  };

  const stopRecordingAndSpeak = () => listeningRef.current?.finish();

  const uploadAndSend = async (blob: Blob) => {
    if (!stepRef.current.record) {
      setMode('incall');
      setScreen(`… ${t('web.phone.callingLine', 'Calling the listing line')}`);
    }
    setBusy(true);
    setWireError(null);
    let recordingUrl: string;
    try {
      // WAV, not the recorder's WebM: the language Space (and every other
      // speech provider) reads it; if the browser can't convert, WebM goes up
      // as before and only the ffmpeg-backed local service will take it.
      const wav = await blobToWav(blob);
      const form = new FormData();
      form.append('audio', wav.blob, wav.converted ? 'recording.wav' : 'recording');
      const uploadRes = await fetch('/voice/upload-recording', { method: 'POST', body: form });
      if (!uploadRes.ok) throw new LineError(uploadRes.status);
      ({ recordingUrl } = (await uploadRes.json()) as { recordingUrl: string });
    } catch (err) {
      failWire(err);
      setBusy(false);
      return;
    }
    await sendSpeech({ recordingUrl });
  };

  /* ── Key routing: one keypad, three jobs ──
     Every tap composes onto the current line rather than sending straight
     away — the only way a name, not just a menu digit, can ever get typed.
     OK/Send submits the composed line as this step's whole reply, same as a
     real handset. A tap cycles that key's letters (again within the timeout
     to advance, or after it to start a fresh character); a press-and-hold
     skips the cycle and drops in the digit directly — the two-speed input a
     real keypad gives you, not just single presses. */
  const composing = mode === 'ussd' || (mode === 'incall' && step.digits !== 'none');
  const numberEntry = mode === 'incall' && step.digits === 'number';
  const oneKey = mode === 'incall' && step.digits === 'key';
  const keysLive = composing || (mode === 'incall' && recording);

  const onKey = useCallback(
    (k: string, held: boolean) => {
      if (listeningRef.current && mode === 'incall') {
        // "Then press hash": ends the spoken answer. Any other key means they are typing it.
        if (k === '#' && !compose) {
          listeningRef.current.finish();
          return;
        }
        cancelListening();
      }
      if (!composing) return;
      if (oneKey) {
        void answer(k);
        return;
      }
      if (numberEntry) {
        // A number answer: digits and * build the line ("*" alone means
        // "say that again"), and # sends it without the #.
        if (tapTimerRef.current !== null) window.clearTimeout(tapTimerRef.current);
        tapRef.current = null;
        if (k === '#') {
          if (compose) {
            setCompose('');
            void answer(compose);
          }
          return;
        }
        setCompose((c) => c + k);
        return;
      }
      if (k === '*') {
        if (!held) setInputMode((m) => NEXT_MODE[m]);
        tapRef.current = null;
        return;
      }
      if (tapTimerRef.current !== null) window.clearTimeout(tapTimerRef.current);

      if (held || inputMode === '123' || k === '#') {
        setCompose((c) => c + k);
        tapRef.current = null;
        return;
      }

      const cycle = TAP_CYCLE[k] ?? [k];
      const cased = (ch: string) => (inputMode === 'ABC' ? ch.toUpperCase() : ch);
      if (tapRef.current && tapRef.current.key === k) {
        const cycleIndex = (tapRef.current.cycleIndex + 1) % cycle.length;
        setCompose((c) => c.slice(0, -1) + cased(cycle[cycleIndex] ?? k));
        tapRef.current = { key: k, cycleIndex };
      } else {
        setCompose((c) => c + cased(cycle[0] ?? k));
        tapRef.current = { key: k, cycleIndex: 0 };
      }
      tapTimerRef.current = window.setTimeout(() => {
        tapRef.current = null;
      }, TAP_TIMEOUT_MS);
    },
    [mode, composing, oneKey, numberEntry, compose, answer, inputMode],
  );

  const backspace = useCallback(() => {
    tapRef.current = null;
    setCompose((c) => c.slice(0, -1));
  }, []);

  const sendCompose = useCallback(() => {
    tapRef.current = null;
    const line = compose;
    setCompose('');
    if (mode === 'ussd') void sendUssd(line);
    else if (mode === 'incall' && step.digits !== 'none') void answer(line);
  }, [mode, step.digits, compose, sendUssd, answer]);

  // Idle, the green key below is the one Dial (as on a real handset): a second
  // "Dial" on the soft key doubled the button and a screen reader read it twice.
  const softLeft: SoftKey | undefined = undefined;

  const call: SoftKey | undefined =
    mode === 'ringing'
      ? { label: t('web.phone.answer', 'Answer'), onClick: () => void answer(), disabled: busy }
      : mode === 'idle'
        ? { label: t('web.phone.dial', 'Dial'), onClick: () => void dial(), disabled: busy || offline }
        : undefined;

  const end: SoftKey | undefined =
    mode === 'ringing'
      ? { label: t('web.phone.reject', 'Reject'), onClick: () => void reject() }
      : mode === 'ussd' || mode === 'incall'
        ? { label: t('web.phone.end', 'End'), onClick: () => void hangUp() }
        : undefined;

  const softRight: SoftKey | undefined = composing && !oneKey
    ? { label: t('web.phone.clear', 'Clear'), onClick: backspace, disabled: busy || compose.length === 0 }
    : undefined;

  const ok: SoftKey | undefined = composing && !oneKey
    ? { label: t('web.phone.send', 'Send'), onClick: sendCompose, disabled: busy || compose.length === 0 }
    : undefined;

  /* ── Physical keyboard ──
     With focus anywhere outside a text field, the computer's keys drive the
     handset: 0–9 * # are the keypad (Alt for the held digit), Enter is the
     green key (OK while composing), Escape is End/Reject, Backspace is Clear.
     The latest actions sit in a ref so the listener binds once. */
  const keyboardRef = useRef({ composing, keysLive, busy, onKey, ok, call, end, softRight });
  useEffect(() => {
    keyboardRef.current = { composing, keysLive, busy, onKey, ok, call, end, softRight };
  });
  useEffect(() => {
    const press = (soft?: SoftKey) => {
      if (!soft || soft.disabled || !soft.onClick) return false;
      soft.onClick();
      return true;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')) return;
      const h = keyboardRef.current;

      if (/^[0-9*#]$/.test(e.key)) {
        if (!h.keysLive || h.busy) return;
        e.preventDefault();
        h.onKey(e.key, e.altKey);
        return;
      }
      if (e.altKey || e.repeat) return;
      // Enter on a focused control already activates that control.
      if (e.key === 'Enter') {
        if (target?.closest('button, a[href], summary, [role="button"]')) return;
        if (press(h.composing ? h.ok : h.call)) e.preventDefault();
      } else if (e.key === 'Escape') {
        if (press(h.end)) e.preventDefault();
      } else if (e.key === 'Backspace') {
        if (press(h.softRight)) e.preventDefault();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const promptBody =
    mode === 'ringing' ? (
      <span className="ember font-semibold">
        ☎ {t('web.phone.incoming', 'Incoming call')}
        {'\n'}Farm to Market{'\n'}
        <span className="text-[11px]">{flowWords(callRef.current?.flow, t)}</span>
      </span>
    ) : mode === 'incall' ? (
      <>
        {speaking && (
          <>
            <WaveBars />{' '}
          </>
        )}
        {screen || (speaking ? `♪ ${t('web.phone.voicePlaying', 'The voice is speaking…')}` : '')}
        {recording ? (
          <span className="mt-2 block font-bold">● {t('web.phone.speakNow', 'Speak now')}</span>
        ) : (
          !speaking &&
          !busy &&
          step.digits !== 'none' && (
            <span className="mt-2 block font-bold">
              {step.digits === 'key'
                ? t('web.phone.turnKey', 'Your turn: press a number')
                : t('web.phone.turnNumber', 'Your turn: type the number, then #')}
            </span>
          )
        )}
      </>
    ) : screen ? (
      screen
    ) : (
      <span>
        {formatMsisdn(msisdn)}
        {'\n\n'}
        {t('web.phone.idleScreen', 'Press Dial to open')}
        {'\n'}
        {SHORTCODE}
      </span>
    );

  // The line being typed, live — a real handset always shows what you have
  // typed so far, plus which of abc/ABC/123 the `*` key would switch to.
  const screenBody = composing && !oneKey ? (
    <>
      {promptBody}
      <div className="mt-2 flex items-baseline justify-between gap-2 border-t border-[#1a2005]/25 pt-1.5">
        <span className="font-bold">
          {compose}
          <span aria-hidden="true">▏</span>
        </span>
        <span className="text-[11px] tracking-wide">{inputMode}</span>
      </div>
    </>
  ) : (
    promptBody
  );

  const applyOtherNumber = () => {
    const problem = phoneProblem(otherDraft, i18n);
    const normalized = problem ? null : normalizeGh(otherDraft);
    if (!normalized) {
      setOtherError(problem ?? t('web.phone.otherInvalid', 'Enter a Ghana mobile number.'));
      return;
    }
    setOverride(normalized);
    setOtherDraft('');
    setOtherError(null);
  };

  const ringerBtn = (
    <button
      type="button"
      onClick={() => setMuted((m) => !m)}
      aria-pressed={!muted}
      // On: a tinted capsule (--tint-strong on the wash, 5.48); off: a gray one. The glyph changes too.
      className={
        muted
          ? pillCls
          : `${pillCls} bg-[var(--tint-wash)] text-[var(--tint-strong)] not-disabled:hover:bg-[var(--tint-wash-pressed)] not-disabled:active:bg-[var(--tint-wash-pressed)]`
      }
    >
      <Glyph name={muted ? 'pause' : 'bell'} className="h-4 w-4" />
      {t('web.phone.ringer', 'Ringer')}
    </button>
  );

  const portalLink = (
    <Link to="/login" className={pillCls}>
      {t('web.phone.portal', 'Web portal')}
    </Link>
  );

  const header = (
    // The page's bar (D-060): clear at the top, .bar-material once scrolled.
    // It stays put on phones (the handset comes first) and sticks from lg.
    <header
      className={`bar-material bar-clear relative z-20 pt-[env(safe-area-inset-top)] lg:sticky lg:top-0 ${scrolled ? 'is-scrolled' : ''}`}
    >
      <div className="mx-auto flex min-h-12 max-w-[1100px] items-center gap-3 px-gutter py-1 sm:flex-wrap sm:gap-x-4 lg:min-h-[52px]">
        <Link
          to="/"
          // Green text on a bar is --tint-strong (6.10 opaque, 5.10 under glass).
          className={`${backLinkCls} mb-0! shrink-0 text-[var(--tint-strong)]!`}
          aria-label={t('web.landing.home', 'Farm to Market, home')}
        >
          <Glyph name="chevronLeft" strokeWidth={2} className="h-[22px] w-[22px]" />
          <span className="max-sm:sr-only">{t('web.phone.homeShort', 'Home')}</span>
        </Link>
        <div className="mr-auto min-w-0 max-sm:sr-only">
          <h1 className="text-headline text-[var(--label)]">{t('web.phone.title', 'Handset simulator')}</h1>
          <p className="text-footnote text-[var(--label-secondary-strong)]">
            {persona === 'farmer'
              ? t('web.phone.subFarmer', 'A basic phone, as a farmer sees it')
              : t('web.phone.subDriver', 'A basic phone, as a driver sees it')}
          </p>
        </div>
        {!simOff && (
          <SegmentedControl
            watch={persona}
            className="shrink-0 max-sm:ml-auto"
            role="group"
            aria-label={t('web.phone.who', 'Who is holding the phone')}
          >
            {(['farmer', 'driver'] as const).map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={persona === p}
                onClick={() => setParams({ as: p }, { replace: true })}
                className={pillItemCls(persona === p)}
              >
                {p === 'farmer' ? t('web.phone.farmer', 'Farmer') : t('web.phone.driver', 'Driver')}
              </button>
            ))}
          </SegmentedControl>
        )}
        <div className="hidden items-center gap-2 sm:flex">
          <LangSwitch compact />
          {!simOff && ringerBtn}
          {portalLink}
        </div>
        {/* Below sm the header is one row: the rest sits behind this. */}
        <details
          className={`relative shrink-0 sm:hidden ${simOff ? 'ml-auto' : ''}`}
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || !e.currentTarget.open) return;
            e.preventDefault();
            e.currentTarget.open = false;
            e.currentTarget.querySelector('summary')?.focus();
          }}
        >
          <summary
            aria-label={t('web.phone.more', 'More')}
            className="flex h-11 w-11 cursor-pointer list-none items-center justify-center rounded-full bg-[var(--fill)] text-[var(--label)] transition-colors hover:bg-[var(--fill-strong)] active:bg-[var(--fill-strong)] [&::-webkit-details-marker]:hidden"
          >
            <Glyph name="ellipsis" strokeWidth={2} className="h-5 w-5" />
          </summary>
          <div className="absolute right-0 top-full z-30 mt-2 flex w-64 max-w-[calc(100vw-2rem)] flex-col items-stretch gap-2 rounded-popover bg-[var(--bg-elevated)] p-3 shadow-[var(--shadow-raised)]">
            <LangSwitch />
            {!simOff && ringerBtn}
            {portalLink}
          </div>
        </details>
      </div>
    </header>
  );

  if (simOff) {
    return (
      <div className="min-h-dvh bg-[var(--bg-grouped)]">
        <SkipLink />
        {header}
        <main id="main" tabIndex={-1} className="mx-auto max-w-[640px] px-gutter py-10 outline-none">
          <EmptyState
            icon={<Glyph name="phone" />}
            title={t('web.phone.off', 'The demo phone is switched off on this site.')}
            body={
              import.meta.env.DEV
                ? t('web.phone.offDev', 'Set SIMULATOR_ENABLED=true in .env and restart the server to switch it on.')
                : undefined
            }
            action={
              <Link to="/" className={`${btnTintedCls} inline-flex items-center justify-center`}>
                {t('web.phone.offHome', 'Go to the home page')}
              </Link>
            }
          />
        </main>
      </div>
    );
  }

  // A fresh SIM is a stranger to the service: it meets the language and
  // register screens first, so the guide starts there until this browser has
  // seen the number register.
  const trySteps =
    persona === 'driver'
      ? [
          t('web.phone.tryDrv1', 'Press Dial. If it asks for a language, press its number, then OK.'),
          t('web.phone.tryDrv2', 'Press 2, then OK, to register as a driver.'),
          t('web.phone.tryDrv3', 'Type a name (press * for letters), pick a region and a vehicle, and choose a 4-digit PIN.'),
          t('web.phone.tryDrv4', 'Press 1 to confirm. A text arrives on this phone when a delivery job is nearby.'),
        ]
      : registered
        ? [
            t('web.phone.try1', 'Press Dial. The menu opens on the screen.'),
            t('web.phone.try2', 'Press 1, then OK, to sell produce.'),
            t('web.phone.try3', 'Pick maize, then a unit.'),
            t('web.phone.try4', 'Enter 10, then follow the screens to the end.'),
          ]
        : [
            t('web.phone.tryNew1', 'Press Dial. If it asks for a language, press its number, then OK.'),
            t('web.phone.tryNew2', 'Press 1 to register as a farmer. Type a name (press * for letters), pick a region, press 0 to skip the district, then 1 to confirm.'),
            t('web.phone.tryNew3', 'Press Dial again, then 1 to sell produce. Pick maize, then a unit.'),
            t('web.phone.tryNew4', 'Enter 10, then follow the screens to the end.'),
          ];
  const guideNote =
    persona === 'farmer' && !registered
      ? t('web.phone.tryNewNote', 'This number is new, so the phone asks it to register first.')
      : null;
  const newTabLinkCls = `${textLinkCls} inline-flex min-h-11 items-center text-body text-[var(--tint)]`;

  return (
    <div className="min-h-dvh bg-[var(--bg-grouped)]">
      <SkipLink />
      {header}
      <OfflineBar className="top-2 lg:top-[60px]" />

      <main id="main" tabIndex={-1} className="mx-auto flex max-w-[1100px] flex-wrap items-start gap-6 px-gutter py-4 outline-none sm:gap-8 sm:py-8">
        <div className="flex w-full flex-col items-center sm:w-[330px] sm:shrink-0">
          {/* --label-secondary-strong, not --label-secondary: this sits on a fill. */}
          <p className="mb-3 inline-flex max-w-full items-center gap-2 whitespace-nowrap rounded-full bg-[var(--fill)] px-3 py-1.5 text-subhead text-[var(--label)] sm:hidden">
            <span className="font-semibold text-[var(--label-secondary-strong)]">{t('web.phone.simChip', 'SIM')}</span>
            <span className="serial">{formatMsisdn(msisdn)}</span>
          </p>
          {/* Above the handset: below the keypad is off the bottom of a real phone's screen. */}
          {needsTap && (
            <button type="button" onClick={hearAgain} className={`mb-3 w-full max-w-[330px] ${btnCls}`}>
              {t('web.phone.tapToHear', 'Tap to hear the voice')}
            </button>
          )}
          {idle && (
            <>
              <button
                type="button"
                onClick={() => void openListingLine({})}
                disabled={busy || recording || offline}
                className={`w-full max-w-[330px] ${btnCls}`}
              >
                {t('web.phone.callVoice', 'Call the voice line')}
              </button>
              <p className="mb-3 mt-2 w-full max-w-[330px] text-center text-footnote text-[var(--label-secondary)]">
                {t('web.phone.dialSilent', 'The call speaks and listens. Dial opens the text menu, which is silent on any phone.')}
              </p>
            </>
          )}
          {mode === 'ussd' && (
            <button
              type="button"
              onClick={() => {
                // Both inside this tap: the sound has to be unlocked by it.
                void hangUp();
                void openListingLine({});
              }}
              disabled={offline}
              className={`mb-3 w-full max-w-[330px] ${btnCls}`}
            >
              {t('web.phone.ussdSilent', 'No sound in this menu. Call to hear it')}
            </button>
          )}
          <Handset
            statusRight={clock.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
            ringing={mode === 'ringing'}
            powered={mode !== 'idle' || Boolean(screen)}
            softLeft={softLeft}
            softRight={softRight}
            onKey={onKey}
            keysDisabled={busy || !keysLive}
            call={call}
            end={end}
            ok={ok}
            screenRef={screenRef}
          >
            {screenBody}
          </Handset>
          {oneKey ? null : numberEntry ? (
            <p className={handsetHintCls}>
              {t('web.phone.numberHint', 'Type the number, then press # to send it. * on its own hears the question again.')}
            </p>
          ) : (
            composing && (
              <p className={handsetHintCls}>
                {t('web.phone.keysHint', 'Tap a key to cycle its letters, hold to type the digit instead. * switches abc / ABC / 123.')}
              </p>
            )
          )}
          <p className={`${handsetHintCls} hidden [@media(pointer:fine)]:block`}>
            {t('web.phone.kbHint', 'Type on your keyboard: digits, Enter to send, Esc to end.')}
          </p>
        </div>

        <div className="flex min-w-0 flex-1 basis-[300px] flex-col gap-5">
          {offline && (
            <Problem>
              {serverFault ? (
                <>
                  {t('web.phone.serverFault', 'The server hit an error ({status}), so calls and messages may not arrive.', {
                    status: serverFault.status,
                  })}
                  {import.meta.env.DEV && ` ${t('web.phone.serverFaultDev', 'Its log says why.')}`}
                </>
              ) : (
                <>
                  {t('web.phone.serverGone', 'No answer from the server. Calls and messages will not arrive until it is back.')}
                  {import.meta.env.DEV && (
                    <>
                      {' '}
                      {t('web.phone.serverGoneDev', 'Start it with')} <span className="serial">npm run dev</span>.
                    </>
                  )}
                </>
              )}
            </Problem>
          )}
          {wireError && <Problem>{wireError}</Problem>}

          {mode === 'incall' && step.record && (
            <section aria-labelledby="listening-label" className="certificate p-4 sm:p-5">
              <h2 id="listening-label" className={`${cardTitleCls} flex items-center gap-2.5`}>
                <span aria-hidden="true" className="ember inline-block h-2.5 w-2.5 rounded-full bg-[var(--red)]" />
                {t('web.phone.listening', 'The call is listening')}
              </h2>
              <p className="mt-1 text-subhead leading-relaxed text-[var(--label-secondary)]">
                {t('web.phone.stopsItself', 'It starts after the beep and stops when you stop speaking.')}{' '}
                {step.digits === 'number'
                  ? t('web.phone.listeningOr', 'Type the number on the keypad and press #, or say it.')
                  : t('web.phone.listeningSay', 'Say your answer, or type what you would say.')}
              </p>
              <button
                type="button"
                onClick={() => void (recording ? stopRecordingAndSpeak() : startRecording())}
                disabled={busy}
                aria-pressed={recording}
                className={`mt-3 ${recordBtnCls(recording)}`}
              >
                {recording ? (
                  <>
                    <span aria-hidden="true" className="ember inline-block h-2.5 w-2.5 rounded-full bg-white" />
                    {t('web.phone.recording', 'Recording. Tap to stop and send.')}
                  </>
                ) : (
                  <>
                    <Glyph name="speak" strokeWidth={2} className="h-5 w-5" />
                    {t('web.phone.recordAnswer', 'Speak your answer')}
                  </>
                )}
              </button>
              <form
                className="mt-3 flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void sendSpoken();
                }}
              >
                <input
                  className={inputCls}
                  aria-label={t('web.phone.typeAnswer', 'Type what you would say')}
                  placeholder={t('web.phone.typeAnswer', 'Type what you would say')}
                  value={spoken}
                  onChange={(e) => setSpoken(e.target.value)}
                  disabled={busy || recording}
                />
                <button type="submit" className={`${btnGhostCls} shrink-0`} disabled={busy || recording || !spoken.trim()}>
                  {t('web.phone.sendAnswer', 'Send')}
                </button>
              </form>
            </section>
          )}

          <section aria-labelledby="try-label" className="certificate p-4 sm:p-5">
              <h2 id="try-label" className={`${cardTitleCls} mb-3`}>
                {t('web.phone.tryTitle', 'Try this')}
              </h2>
              {guideNote && <p className="-mt-1 mb-3 text-subhead leading-relaxed text-[var(--label-secondary)]">{guideNote}</p>}
              <ol className="space-y-3">
                {trySteps.map((s, i) => (
                  <li key={i} className="grid grid-cols-[1.75rem_1fr] gap-3 text-body leading-relaxed text-[var(--label)]">
                    <span
                      aria-hidden="true"
                      className="serial mt-px flex h-7 w-7 items-center justify-center rounded-full bg-[var(--fill)] text-subhead text-[var(--label)]"
                    >
                      {i + 1}
                    </span>
                    <span>
                      <span className="sr-only">{i + 1}. </span>
                      {s}
                    </span>
                  </li>
                ))}
              </ol>
              {persona === 'farmer' ? (
                <>
                  <p className="mt-3 text-subhead leading-relaxed text-[var(--label-secondary)]">
                    {t('web.phone.tryThen', 'Then watch the same lot from the other side:')}
                  </p>
                  <div className="flex flex-wrap gap-x-5">
                    <span className="inline-flex flex-wrap items-baseline gap-x-1.5">
                      <a href="/market" target="_blank" rel="noopener" className={newTabLinkCls}>
                        {t('web.phone.openBuyer', 'Open the buyer view')}
                        <span className="sr-only"> {t('web.phone.newTab', '(opens in a new tab)')}</span>
                      </a>
                      <span className="text-footnote text-[var(--label-secondary)]">{t('web.phone.buyerSignIn', '(needs a buyer sign-in)')}</span>
                    </span>
                    <a href="/phone?as=driver" target="_blank" rel="noopener" className={newTabLinkCls}>
                      {t('web.phone.openDriver', 'Open the driver phone')}
                      <span className="sr-only"> {t('web.phone.newTab', '(opens in a new tab)')}</span>
                    </a>
                  </div>
                </>
              ) : (
                <p className="mt-3">
                  <a href="/phone?as=farmer" target="_blank" rel="noopener" className={newTabLinkCls}>
                    {t('web.phone.openFarmer', 'Open the farmer phone')}
                    <span className="sr-only"> {t('web.phone.newTab', '(opens in a new tab)')}</span>
                  </a>
                </p>
              )}
          </section>

          <section aria-labelledby="sim-label" className="certificate p-4 sm:p-5">
            <h2 id="sim-label" className={`${cardTitleCls} mb-3`}>
              {t('web.phone.sim', 'The SIM')}
            </h2>
            <p className="text-footnote font-semibold text-[var(--label-secondary)]">{t('web.phone.number', 'Number')}</p>
            <p className="serial mt-0.5 text-title3 text-[var(--label)]">{formatMsisdn(msisdn)}</p>
            <p className="mt-2 text-subhead leading-relaxed text-[var(--label-secondary)]">
              {override
                ? t('web.phone.simOther', 'This phone is using another test number until you switch back or reload.')
                : t('web.phone.simHelp', 'This is a demo phone. Its number belongs to this browser only.')}
            </p>
            {override && (
              <button
                type="button"
                onClick={() => setOverride(null)}
                disabled={mode !== 'idle'}
                className={`mt-3 ${btnGhostCls}`}
              >
                {t('web.phone.simBack', 'Use this browser’s number')}
              </button>
            )}
            <details className="group mt-3">
              <summary className={disclosureCls}>
                {t('web.phone.otherNumber', 'Use another test number')}
                <Glyph
                  name="chevron"
                  strokeWidth={2}
                  className="h-4 w-4 shrink-0 text-[var(--label-tertiary)] transition-[rotate] duration-[var(--dur-base)] group-open:rotate-180 motion-reduce:transition-none"
                />
              </summary>
              <form
                className="mt-2"
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  applyOtherNumber();
                }}
              >
                <p className="rounded-notice bg-[var(--orange-wash)] px-4 py-3 text-subhead text-[var(--label)]">
                  {t('web.phone.otherWarn', 'Only use numbers you own.')}
                </p>
                <label htmlFor="other-msisdn" className="mt-3 block text-subhead font-semibold text-[var(--label)]">
                  {t('web.phone.otherLabel', 'Test number')}
                </label>
                <div className="mt-1.5 flex gap-2">
                  <input
                    id="other-msisdn"
                    type="tel"
                    autoComplete="tel"
                    inputMode="tel"
                    className={`${inputCls} serial`}
                    value={otherDraft}
                    onChange={(e) => {
                      setOtherDraft(e.target.value);
                      if (otherError) setOtherError(null);
                    }}
                    aria-invalid={otherError ? true : undefined}
                    aria-describedby={otherErrorId}
                    disabled={mode !== 'idle'}
                  />
                  <button type="submit" className={`${btnGhostCls} shrink-0`} disabled={mode !== 'idle'}>
                    {t('web.phone.useNumber', 'Use it')}
                  </button>
                </div>
                <FieldError id={otherErrorId} message={otherError} />
              </form>
            </details>
          </section>

          <section className="certificate p-4 sm:p-5">
            <h2 id="transcript-label" className={`${cardTitleCls} mb-3`}>
              {t('web.phone.speakHeading', 'Speak a listing')}
            </h2>
            <p className="mb-3 text-subhead leading-relaxed text-[var(--label-secondary)]">
              {t(
                'web.phone.speakBody',
                'Call the voice line and say what you have: the crop, how many bags or baskets, and the quality. The speech model writes it down and turns it into a listing.',
              )}
            </p>
            <button
              type="button"
              onClick={() => void (recording ? stopRecordingAndSpeak() : startRecording())}
              disabled={mode !== 'idle' || busy}
              aria-pressed={recording && mode === 'idle'}
              className={recordBtnCls(recording && mode === 'idle')}
            >
              {recording && mode === 'idle' ? (
                <>
                  <span aria-hidden="true" className="ember inline-block h-2.5 w-2.5 rounded-full bg-white" />
                  {t('web.phone.recording', 'Recording. Tap to stop and send.')}
                </>
              ) : (
                <>
                  <Glyph name="speak" strokeWidth={2} className="h-5 w-5" />
                  {t('web.phone.record', 'Record a listing')}
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => void openListingLine({})}
              disabled={mode !== 'idle' || busy || recording}
              className={`mt-3 w-full ${btnGhostCls}`}
            >
              {t('web.phone.callLine', 'Call the line and follow the menu')}
            </button>
            {micError && <Problem className="mt-3">{micError}</Problem>}

            <details className="group mt-4">
              <summary className={disclosureCls}>
                {t('web.phone.noMic', 'No microphone? Type it instead')}
                <Glyph
                  name="chevron"
                  strokeWidth={2}
                  className="h-4 w-4 shrink-0 text-[var(--label-tertiary)] transition-[rotate] duration-[var(--dur-base)] group-open:rotate-180 motion-reduce:transition-none"
                />
              </summary>
              <div className="mt-3">
                <textarea
                  id="transcript"
                  name="transcript"
                  aria-labelledby="transcript-label"
                  className={`${inputCls} min-h-24 py-2.5 disabled:opacity-60`}
                  rows={3}
                  placeholder={t('web.phone.typedPlaceholder', 'I have ten bags of maize, grade B, ready now')}
                  value={transcript}
                  onChange={(e) => setTranscript(e.target.value)}
                  disabled={mode !== 'idle'}
                />
                <p className="mt-2 text-footnote leading-relaxed text-[var(--label-secondary)]">
                  {t(
                    'web.phone.typedHelp',
                    'Typed text skips speech recognition and is used as the transcript, which helps when testing without a microphone.',
                  )}
                </p>
                <button
                  type="button"
                  onClick={() => void speakListing()}
                  disabled={mode !== 'idle' || !transcript.trim()}
                  className={`mt-3 ${btnGhostCls}`}
                >
                  {t('web.phone.callTyped', 'Call and speak (typed)')}
                </button>
              </div>
            </details>
          </section>

          <section aria-labelledby="messages-label" className="certificate p-4 sm:p-5">
            <div className="mb-3 flex items-baseline justify-between gap-3">
              <h2 id="messages-label" className={cardTitleCls}>
                {t('web.phone.messages', 'Messages')}
              </h2>
              <span className="serial text-footnote font-normal text-[var(--label-secondary)]">{smsQuery.data?.messages.length ?? 0}</span>
            </div>
            {smsQuery.data?.messages.length ? (
              <ul className="flex flex-col gap-2.5">
                {smsQuery.data.messages.map((m, i) => (
                  // An incoming text: the other party's bubble (--bg-cell-nested, --label).
                  <li key={`${m.createdAt}-${i}`} className="rounded-[6px_18px_18px_18px] bg-[var(--bg-cell-nested)] px-3.5 py-3">
                    <p className="text-callout leading-relaxed text-[var(--label)]">{m.message}</p>
                    <p className="serial mt-1.5 text-footnote font-normal text-[var(--label-secondary)]">
                      {new Date(m.createdAt).toLocaleTimeString(intlLocale(code), { hour: '2-digit', minute: '2-digit', hour12: false })} ·{' '}
                      {smsStatusWords(m.status, t)}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="rounded-field bg-[var(--bg-cell-nested)] px-3 py-6 text-center text-subhead text-[var(--label-secondary)]">
                {t('web.phone.noMessages', 'No messages yet.')}
              </p>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}


/* ── Wire helpers ── */

async function postForm(path: string, fields: Record<string, string>): Promise<string> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields),
  });
  if (!res.ok) throw new LineError(res.status);
  return res.text();
}

/** The carrier side of the line refused a post; the page words it. */
class LineError extends Error {
  constructor(readonly status: number) {
    super(`The line failed (${status})`);
  }
}

/** A failure already worded for the screen, in the person's language. */
class WireMessage extends Error {}

/** A request the server (or the dev proxy in front of it) refused. The app's
 *  own errors are JSON; the proxy's "server is off" reply is not. */
class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly fromServer: boolean,
  ) {
    super(`Request failed (${status})`);
  }
}

async function fetchJson<T>(path: string): Promise<T> {
  const res = await fetch(path);
  if (!res.ok) throw new HttpError(res.status, (res.headers.get('content-type') ?? '').includes('application/json'));
  return (await res.json()) as T;
}
