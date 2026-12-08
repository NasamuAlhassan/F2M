/*
 * The rules of the outbox, with no browser in them: send in the order things
 * were done, stop at the first sign of no signal, and never resend what the
 * server has refused. No imports, so it is tested on its own.
 */

export interface Pending {
  id: string;
  /** Whose login it was made under; only that login sends it. */
  owner: string;
  /** The sale the step belongs to. */
  ref: string;
  step?: string;
  path: string;
  at: number;
  /** Why the server refused it. Kept so the person sees it and the work is not lost. */
  refused?: string;
}

export type Outcome = { sent: true } | { later: true } | { refused: string };

/** Returns what is still waiting or refused after trying to send. */
export async function drain(items: Pending[], send: (item: Pending) => Promise<Outcome>): Promise<Pending[]> {
  const left: Pending[] = [];
  const refusedRefs = new Map<string, string>();
  let offline = false;
  for (const item of items) {
    // A later step on the same sale cannot stand if an earlier one was refused.
    const blocked = refusedRefs.get(item.ref);
    if (item.refused || blocked || offline) {
      left.push(blocked && !item.refused ? { ...item, refused: blocked } : item);
      continue;
    }
    const outcome = await send(item);
    if ('later' in outcome) {
      offline = true;
      left.push(item);
    } else if ('refused' in outcome) {
      refusedRefs.set(item.ref, outcome.refused);
      left.push({ ...item, refused: outcome.refused });
    }
  }
  return left;
}
