import { db, queueSms, schema, setPaymentProvider, type PaymentProvider } from '@ftm/core';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { fastLaneOnce, sweepFailure } from './jobs/sweep';

describe('a sweep pass with failed steps', () => {
  it('passes a single failure through as it was', () => {
    const only = new Error('payment check failed');
    expect(sweepFailure([only])).toBe(only);
  });

  it('names every failed step, so a step that fails each minute cannot hide a later one', () => {
    const err = sweepFailure([new Error('1 request could not be matched'), new Error('payout rail down'), 'sms gateway 502']) as AggregateError;
    expect(err).toBeInstanceOf(AggregateError);
    expect(err.errors).toHaveLength(3);
    expect(err.message).toContain('3 sweep steps failed');
    expect(err.message).toContain('1 request could not be matched');
    expect(err.message).toContain('payout rail down');
    expect(err.message).toContain('sms gateway 502');
  });
});

describe('the fast lane', () => {
  it('still sends texts when the payment check fails, then reports the failure', async () => {
    const sms = await queueSms({ phone: '+233207799001', locale: 'en', templateKey: 'sms.paid', params: { amount: 'GHS 1.00' } });
    const broken = {
      get name(): never {
        throw new Error('payment rail unreachable');
      },
    } as unknown as PaymentProvider;
    setPaymentProvider(broken);
    try {
      await expect(fastLaneOnce()).rejects.toThrow(/payment rail unreachable/);
    } finally {
      setPaymentProvider(null);
    }
    const row = (await db.select().from(schema.notifications).where(eq(schema.notifications.id, sms.id)))[0]!;
    expect(row.status).toBe('sent');
  });
});
