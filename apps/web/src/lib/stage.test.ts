import { describe, expect, it } from 'vitest';
import {
  forgetMissedCall,
  holdsCallsSilently,
  incomingCallStep,
  inStageFrame,
  noteMissedCall,
  rememberStageSim,
  ringerMutedAtStart,
  STAGE_PATH,
  STAGE_SIM_KEY,
  stageOrdersQuery,
  stagePace,
  stageSim,
  stepFrom,
} from './stage';

describe('the stage view', () => {
  const framed = (path: string) => ({ self: {}, top: { location: { pathname: path } } });

  it('is a frame of /demo/stage, and nothing else', () => {
    expect(inStageFrame(framed(STAGE_PATH))).toBe(true);
    expect(inStageFrame(framed('/demo/panel'))).toBe(false);
    const top = { location: { pathname: STAGE_PATH } };
    expect(inStageFrame({ self: top, top })).toBe(false); // the stage page itself, not framed
    const foreign = {
      self: {},
      top: {
        get location(): { pathname: string } {
          throw new Error('cross-origin');
        },
      },
    };
    expect(inStageFrame(foreign)).toBe(false);
    expect(inStageFrame(undefined)).toBe(false);
  });

  it('refreshes every two seconds on stage, as usual elsewhere', () => {
    expect(stagePace(8000, true)).toBe(2000);
    expect(stagePace(1500, true)).toBe(1500);
    expect(stagePace(8000, false)).toBe(8000);
  });

  it('moves the caption on from what it sees, never back', () => {
    expect(stepFrom(null, null)).toBe(0);
    // The buyer frame opens on the market, before the farmer has listed anything.
    expect(stepFrom('/market', null)).toBe(0);
    expect(stepFrom('/lots/abc', null)).toBe(1);
    expect(stepFrom('/lots/abc', 'OFFERED')).toBe(2);
    expect(stepFrom('/market', 'FUNDS_HELD')).toBe(3);
    expect(stepFrom('/deals/abc', 'PICKUP_CONFIRMED')).toBe(4);
    expect(stepFrom('/market', 'DELIVERED')).toBe(5);
    expect(stepFrom('/marketing', null)).toBe(0);
  });

  it('follows only its own story: the Demo phone’s farmer and the buyer beside it', () => {
    const store = new Map<string, string>();
    const tab = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    expect(stageSim(tab)).toBeNull();
    rememberStageSim('+233605551002', tab);
    expect(store.get(STAGE_SIM_KEY)).toBe('+233605551002');
    expect(stageSim(tab)).toBe('+233605551002');
    store.set(STAGE_SIM_KEY, 'not a number');
    expect(stageSim(tab)).toBeNull();

    expect(stageOrdersQuery('+233605551002', 'buyer-1')).toBe('/api/demo/orders?farmerPhone=%2B233605551002&buyerId=buyer-1');
    expect(stageOrdersQuery(null, 'buyer-1')).toBe('/api/demo/orders?buyerId=buyer-1');
    expect(stageOrdersQuery('+233605551002', null)).toBe('/api/demo/orders?farmerPhone=%2B233605551002');
    // Knowing neither side, it follows no order at all: never anyone's newest.
    expect(stageOrdersQuery(null, null)).toBeNull();
  });

  it('starts the Demo phone with its ringer off on stage, on everywhere else', () => {
    expect(ringerMutedAtStart(true)).toBe(true);
    expect(ringerMutedAtStart(false)).toBe(false);
  });
});

// The owner's rule (2027-01-01): the muted stage phone holds calls silently. No call screen takes
// over the phone, the green key stays Dial, and the call is left to end unanswered, as any unanswered
// call does (the server's retry and the text still go out). Nothing is sent to end it.
describe('the muted Demo phone on stage', () => {
  it('holds calls silently only on stage with the ringer off', () => {
    expect(holdsCallsSilently(true, true)).toBe(true);
    expect(holdsCallsSilently(true, false)).toBe(false); // unmuted: rings as normal
    expect(holdsCallsSilently(false, true)).toBe(false); // muted anywhere else: the call screen still shows
    expect(holdsCallsSilently(false, false)).toBe(false);
    // As it opens on stage, the phone holds calls; everywhere else it rings.
    expect(holdsCallsSilently(true, ringerMutedAtStart(true))).toBe(true);
    expect(holdsCallsSilently(false, ringerMutedAtStart(false))).toBe(false);
  });

  it('notes a call arriving while idle instead of showing the call screen', () => {
    const silent = holdsCallsSilently(true, true);
    expect(incomingCallStep('idle', 'call-1', silent)).toBe('hold');
    // Busy in the menu or on another call: nothing changes, muted or not.
    expect(incomingCallStep('ussd', 'call-1', silent)).toBeNull();
    expect(incomingCallStep('incall', 'call-1', silent)).toBeNull();
    expect(incomingCallStep('idle', null, silent)).toBeNull();
  });

  it('rings as before everywhere else, and on stage once the ringer is on', () => {
    expect(incomingCallStep('idle', 'call-1', holdsCallsSilently(false, true))).toBe('ring');
    expect(incomingCallStep('idle', 'call-1', holdsCallsSilently(false, false))).toBe('ring');
    expect(incomingCallStep('idle', 'call-1', holdsCallsSilently(true, false))).toBe('ring');
    // A ringing call cancelled at the far end stops, as before; one still live keeps ringing.
    expect(incomingCallStep('ringing', null, false)).toBe('stop');
    expect(incomingCallStep('ringing', 'call-1', false)).toBeNull();
  });

  it('turns a ringing call into a held one when the ringer goes off on stage', () => {
    expect(incomingCallStep('ringing', 'call-1', holdsCallsSilently(true, true))).toBe('hold');
    expect(incomingCallStep('ringing', 'call-1', holdsCallsSilently(false, true))).toBeNull();
  });

  it('counts each held call once, however often it is seen, and forgets one that rings after all', () => {
    let noted: readonly string[] = [];
    noted = noteMissedCall(noted, 'call-1');
    noted = noteMissedCall(noted, 'call-1'); // seen again on the next poll
    expect(noted).toEqual(['call-1']);
    noted = noteMissedCall(noted, 'call-2');
    expect(noted).toEqual(['call-1', 'call-2']);
    const same = noteMissedCall(noted, 'call-2');
    expect(same).toBe(noted); // unchanged: no new render
    expect(forgetMissedCall(noted, 'call-1')).toEqual(['call-2']); // unmuted, it rang: not missed
    expect(forgetMissedCall(noted, 'call-9')).toBe(noted);
  });
});
