import { describe, expect, it } from 'vitest';
import { drain, type Outcome, type Pending } from './outboxCore';

const item = (id: string, ref = 'sale1'): Pending => ({ id, owner: 'u1', ref, path: `/x/${id}`, at: 0 });

/** Sends from a script of answers, and records what was tried. */
function script(answers: Record<string, Outcome>) {
  const tried: string[] = [];
  const send = async (p: Pending): Promise<Outcome> => {
    tried.push(p.id);
    return answers[p.id] ?? { sent: true };
  };
  return { tried, send };
}

describe('drain', () => {
  it('sends in order and keeps nothing that went', async () => {
    const { tried, send } = script({});
    expect(await drain([item('a'), item('b')], send)).toEqual([]);
    expect(tried).toEqual(['a', 'b']);
  });

  it('stops at the first sign of no signal, so order is kept', async () => {
    const { tried, send } = script({ a: { later: true } });
    expect(await drain([item('a'), item('b', 'sale2')], send)).toEqual([item('a'), item('b', 'sale2')]);
    expect(tried).toEqual(['a']);
  });

  it('keeps a refusal with its reason, and holds back later steps on that sale only', async () => {
    const { tried, send } = script({ a: { refused: 'Job moved on' } });
    const left = await drain([item('a'), item('b'), item('c', 'sale2')], send);
    expect(left).toEqual([
      { ...item('a'), refused: 'Job moved on' },
      { ...item('b'), refused: 'Job moved on' },
    ]);
    expect(tried).toEqual(['a', 'c']);
  });

  it('never sends a refused item again', async () => {
    const { tried, send } = script({});
    const refused = { ...item('a'), refused: 'No' };
    expect(await drain([refused], send)).toEqual([refused]);
    expect(tried).toEqual([]);
  });
});
