import { describe, expect, it } from 'vitest';
import { inStageFrame, rememberStageSim, ringerMutedAtStart, STAGE_PATH, STAGE_SIM_KEY, stageOrdersQuery, stagePace, stageSim, stepFrom } from './stage';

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
