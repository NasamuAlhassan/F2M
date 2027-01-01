import { and, asc, desc, eq, lt, sql } from 'drizzle-orm';
import { config, PLACEHOLDER_USSD_SHORTCODE } from '../config';
import { db } from '../db/client';
import { notifications, settings, type Notification } from '../db/schema';
import { t, type I18nText } from '../i18n';
import { publishLive } from './events';
import { getNotifyProvider } from '../providers/notify/index';
import { getSetting } from './settings';

export interface QueueSmsInput {
  phone: string; // E.164
  locale: string;
  templateKey: string; // sms.* catalog key
  params?: Record<string, string | number>;
  contractId?: string;
  lotId?: string;
}

/**
 * Queue an SMS in the outbox. The message text is resolved into the
 * recipient's locale NOW — what was promised is what gets archived, even if
 * catalogs change later. Delivery happens on the sweep.
 */
export async function queueSms(input: QueueSmsInput): Promise<Notification> {
  const row = (await db
        .insert(notifications)
        .values({
          phone: input.phone,
          // A deleted account keeps a placeholder where its number was: nothing can be sent there.
          ...(input.phone.startsWith('deleted:') ? { status: 'failed' as const } : {}),
          templateKey: input.templateKey,
          message: smsText(input.locale, input.templateKey, input.params),
          contractId: input.contractId ?? null,
          lotId: input.lotId ?? null,
        })
        .returning())[0]!;
  publishLive({ topic: 'notifications', audience: [`phone:${input.phone}`] });
  return row;
}

/**
 * Whether texts may name the USSD code. The default is a placeholder nobody can dial: it is named
 * only while the simulator is on (the demo phone shows the text, and its menu answers the code), or
 * once a real code is set.
 */
export function dialCodeLive(): boolean {
  return config.simulatorEnabled || config.USSD_SHORTCODE !== PLACEHOLDER_USSD_SHORTCODE;
}

/** Leave out every sentence of a text that names `code`: "Dial *384*7247#, My lots." and the like. */
export function withoutDialLine(text: string, code: string): string {
  if (!code || !text.includes(code)) return text;
  // A sentence ends at . ! or ? before a space; amounts (GHS 6.00) and the code hold no such break.
  return text
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => !sentence.includes(code))
    .join(' ')
    .trim();
}

/**
 * A spoken line that may tell the caller to dial the USSD code. A call cannot drop a sentence the way a
 * text does (withoutDialLine): the words around it would no longer join up. So each such line has a whole
 * twin without the code, `<key>NoCode`, spoken wherever a text would leave the code out (dialCodeLive).
 */
export function dialLine(key: string, params: Record<string, string | number> = {}): I18nText {
  return dialCodeLive() ? { key, params: { ...params, code: config.USSD_SHORTCODE } } : { key: `${key}NoCode`, params };
}

/** An SMS as it is sent: the template in the reader's language, without a dial line nobody can use. */
function smsText(locale: string, templateKey: string, params?: Record<string, string | number>): string {
  const text = t(locale, templateKey, params);
  return dialCodeLive() ? text : withoutDialLine(text, config.USSD_SHORTCODE);
}

/** How many SMS one pass sends, how many at once, and how long it may take: a pass must end well inside its sweep lease. */
const SEND_BATCH = 60;
const SEND_PARALLEL = 4;
const SEND_BUDGET_MS = 12_000;
/** A message still 'sending' after this long was claimed by a server that never finished. */
const STUCK_SENDING_MS = 10 * 60_000;

/**
 * Deliver pending outbox entries via the configured provider. Sweep-driven.
 * Oldest first, a few at a time, and only as many as fit in one pass: a burst
 * (a price move texting many farmers) drains over the next passes instead of
 * one pass running past its time and being cut off half-way.
 */
export async function sendPendingNotifications(): Promise<number> {
  const provider = getNotifyProvider();
  // A message claimed by a server that then died is still 'sending' and would never go out.
  // Long after any send could still be in flight, it goes back in the queue. (Sent twice
  // only if that server died after the carrier took it and before saying so: rare, and a
  // farmer hearing of her offer twice is better than never.)
  (await db.update(notifications)
        .set({ status: 'pending', sentAt: null })
        .where(and(eq(notifications.status, 'sending'), lt(notifications.sentAt, Date.now() - STUCK_SENDING_MS))));
  const pending = (await db
      .select()
      .from(notifications)
      .where(eq(notifications.status, 'pending'))
      .orderBy(asc(notifications.createdAt))
      .limit(SEND_BATCH));
  const deadline = Date.now() + SEND_BUDGET_MS;
  let delivered = 0;
  let next = 0;
  const worker = async () => {
    while (next < pending.length && Date.now() < deadline) {
      const notification = pending[next++]!;
      // Claimed before sending: only the server whose update finds it still pending texts the
      // farmer. The sweep's lease already keeps two passes apart; this holds even if a pass
      // outlives its lease. While 'sending', sentAt is when the attempt began.
      const claimed = (await db.update(notifications)
                .set({ status: 'sending', sentAt: Date.now() })
                .where(and(eq(notifications.id, notification.id), eq(notifications.status, 'pending')))
                .returning({ id: notifications.id }));
      if (claimed.length === 0) continue;
      try {
        await provider.send(notification.phone, notification.message);
        (await db.update(notifications)
                  .set({ status: 'sent', provider: provider.name, sentAt: Date.now() })
                  .where(eq(notifications.id, notification.id)));
        delivered += 1;
      } catch (err) {
        (await db.update(notifications)
                  .set({ status: 'failed', provider: provider.name, error: String(err).slice(0, 500), sentAt: null })
                  .where(eq(notifications.id, notification.id)));
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(SEND_PARALLEL, pending.length) }, worker));
  return delivered;
}

export async function listNotificationsForPhone(phone: string, limit = 10): Promise<Notification[]> {
  return (await db
      .select()
      .from(notifications)
      .where(eq(notifications.phone, phone))
      .orderBy(desc(notifications.createdAt))
      .limit(limit));
}

/**
 * The web inbox for people F2M reaches by SMS (farmers, drivers): the same
 * messages their phone got, newest first, for whoever is signed in with that
 * phone. "Read" is one mark per person (everything up to a moment), kept in
 * settings: the outbox has no per-row read flag, and a text is read on the
 * phone as often as on the web.
 */
export interface InboxMessage {
  id: string;
  message: string;
  templateKey: string;
  contractId: string | null;
  lotId: string | null;
  createdAt: number;
  unread: boolean;
}

const inboxReadKey = (owner: string) => `inbox.read:${owner}`;

export async function listInbox(input: { phone: string; owner: string; limit?: number }): Promise<{ unread: number; messages: InboxMessage[] }> {
  const readUpTo = Number((await getSetting(inboxReadKey(input.owner))) ?? 0);
  const rows = (await db
      .select()
      .from(notifications)
      .where(eq(notifications.phone, input.phone))
      .orderBy(desc(notifications.createdAt))
      .limit(input.limit ?? 30));
  const messages = rows.map((n) => ({
    id: n.id,
    message: n.message,
    templateKey: n.templateKey,
    contractId: n.contractId,
    lotId: n.lotId,
    createdAt: n.createdAt,
    unread: n.createdAt > readUpTo,
  }));
  return { unread: messages.filter((m) => m.unread).length, messages };
}

/**
 * Mark the inbox read up to a moment: the newest message the person was shown
 * (`upTo`), so a text that arrived while they were reading stays unread; with
 * none given, everything so far. The mark never moves backwards and never past now.
 */
export async function markInboxRead(owner: string, upTo?: number, now = Date.now()): Promise<number> {
  const mark = Math.min(upTo ?? now, now);
  // One statement, the larger of the two kept by the database: two marks arriving together
  // (two tabs) cannot leave the older one standing.
  const row = (await db
      .insert(settings)
      .values({ key: inboxReadKey(owner), value: String(mark), updatedAt: now })
      .onConflictDoUpdate({
        target: settings.key,
        set: { value: sql`greatest(${settings.value}::bigint, excluded.value::bigint)::text`, updatedAt: now },
      })
      .returning({ value: settings.value }))[0]!;
  return Number(row.value);
}
