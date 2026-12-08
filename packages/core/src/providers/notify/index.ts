import { config } from '../../config';

export interface NotifyProvider {
  readonly name: 'mock' | 'at';
  /** Deliver one SMS. Throws on failure — the outbox records the error. */
  send(phone: string, message: string): Promise<void>;
}

/** Offline default (D-013): always delivers, keeps a transcript for tests. */
export class MockNotifyProvider implements NotifyProvider {
  readonly name = 'mock' as const;
  readonly sent: Array<{ phone: string; message: string }> = [];
  async send(phone: string, message: string): Promise<void> {
    this.sent.push({ phone, message });
  }
}

/** How long one request to the carrier may take. A hung connection must not hold the sweep. */
const AT_TIMEOUT_MS = 10_000;
/** Recipient status codes that mean the carrier took the message: processed, sent, queued. */
const AT_ACCEPTED = new Set([100, 101, 102]);

/**
 * Africa's Talking SMS. The sandbox username routes to the sandbox host —
 * verified live: sandbox keys 401 on the production host and 201 on this one.
 *
 * `from` is the sender ID. Ghana has no shared default sender (docs/DEPLOY.md),
 * so a live account sends nothing without an approved one: set AT_SENDER_ID.
 *
 * A busy or briefly broken gateway (429, 5xx) is asked once more; the carrier
 * refused those before taking the message, so asking again cannot text twice.
 * A dropped connection is not retried: the message may already be on its way.
 */
export class AtNotifyProvider implements NotifyProvider {
  readonly name = 'at' as const;
  constructor(private readonly opts: { fetchImpl?: typeof fetch; retryDelayMs?: number } = {}) {}

  async send(phone: string, message: string): Promise<void> {
    const host = config.AT_USERNAME === 'sandbox' ? 'https://api.sandbox.africastalking.com' : 'https://api.africastalking.com';
    const form = new URLSearchParams({ username: config.AT_USERNAME, to: phone, message });
    if (config.AT_SENDER_ID) form.set('from', config.AT_SENDER_ID);
    const doFetch = this.opts.fetchImpl ?? fetch;
    const post = () =>
      doFetch(`${host}/version1/messaging`, {
        method: 'POST',
        headers: {
          apiKey: config.AT_API_KEY ?? '',
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
        signal: AbortSignal.timeout(AT_TIMEOUT_MS),
      });

    let res = await post();
    if (res.status === 429 || res.status >= 500) {
      await new Promise((r) => setTimeout(r, this.opts.retryDelayMs ?? 800));
      res = await post();
    }
    if (!res.ok) throw new Error(`AT SMS failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
    const body = (await res.json()) as {
      SMSMessageData?: { Message?: string; Recipients?: Array<{ status?: string; statusCode?: number }> };
    };
    const recipient = body.SMSMessageData?.Recipients?.[0];
    // A 201 with nobody in the list is a refusal in disguise: an unapproved sender ID or a
    // number the gateway will not route comes back this way, with the reason in Message.
    if (!recipient) throw new Error(`AT SMS reached nobody: ${body.SMSMessageData?.Message ?? 'no recipients in the answer'}`);
    const accepted =
      typeof recipient.statusCode === 'number' ? AT_ACCEPTED.has(recipient.statusCode) : /^(success|sent|queued|processed)$/i.test(recipient.status ?? '');
    if (!accepted) throw new Error(`AT SMS recipient status: ${recipient.status ?? '?'} (${recipient.statusCode ?? '?'})`);
  }
}

let provider: NotifyProvider | null = null;

export function getNotifyProvider(): NotifyProvider {
  if (!provider) {
    provider = config.NOTIFY_PROVIDER === 'at' ? new AtNotifyProvider() : new MockNotifyProvider();
  }
  return provider;
}

/** Test hook — swap the provider. */
export function setNotifyProvider(p: NotifyProvider | null): void {
  provider = p;
}
