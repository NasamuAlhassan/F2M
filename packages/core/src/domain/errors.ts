/** Domain-level failure with a stable code; surfaces map it to HTTP status or a USSD error line. */
export class DomainError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status: number = 400,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

/**
 * Codes that mean "someone else made this move first": the order changed state
 * between our read and our write, the farmer answered as the deadline passed,
 * another server settled the same payment. A lost race, not a fault. Kept to
 * these few on purpose: every other 409 (a fee collected for a job that was
 * cancelled, say) is a real inconsistency and must be seen.
 */
const TAKEN_CODES = new Set(['STATE_CHANGED', 'CLAIM_ANSWERED', 'CLAIM_RESOLVED', 'PAYMENT_TAKEN']);

export function isTaken(err: unknown): boolean {
  return err instanceof DomainError && TAKEN_CODES.has(err.code);
}

/** Run `fn`; resolves undefined when someone else got there first (isTaken). Any other error is the caller's. */
export async function unlessTaken<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (err) {
    if (isTaken(err)) return undefined;
    throw err;
  }
}

/**
 * For a sweep's loop over orders, payments or claims: every item is worked,
 * whatever happened to the one before it. An item someone else took is skipped
 * quietly; an item that really failed is remembered, and `done()` throws the
 * first such failure once the loop is over, so the sweep is still logged as
 * failed and nothing is hidden.
 *
 * `stillDue`: the sweep read its list a moment ago, and most lost races happen
 * between that read and this item's turn (the buyer confirmed receipt while the
 * sweep was on an earlier order). When an item fails, `stillDue` is asked
 * whether the item is still in the state the sweep found it in; if not, and the
 * failure was a refusal (a 409), someone else moved it and there is nothing to report. A sweep check that cries wolf
 * over such races is a check people learn to ignore.
 */
export function eachOnItsOwn(): {
  run<T>(fn: () => Promise<T>, opts?: { stillDue?: () => Promise<boolean> }): Promise<T | undefined>;
  done(): void;
} {
  const failures: unknown[] = [];
  return {
    async run(fn, opts) {
      try {
        return await fn();
      } catch (err) {
        if (isTaken(err)) return undefined;
        // Only a refusal (a 409) can be "someone else moved it". A database, provider or code
        // error always counts, even when the item has moved on: the move may be this very
        // call's own first half (received, then the driver's pay failed), and dropping the
        // error would hide that the second half never happened.
        const refused = err instanceof DomainError && err.status === 409;
        const moved = refused && opts?.stillDue ? !(await opts.stillDue().catch(() => true)) : false;
        if (!moved) failures.push(err);
        return undefined;
      }
    },
    done() {
      if (failures.length > 0) throw failures[0];
    },
  };
}

export function notFound(what: string): DomainError {
  return new DomainError(`${what} not found`, 'NOT_FOUND', 404);
}
