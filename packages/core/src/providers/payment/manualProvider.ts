import type { PaymentParams, PaymentProvider, PaymentStatusResult } from './types';

/**
 * The pilot rail: no money moves through the app. A hold is the buyer paying F2M's
 * MoMo number by hand; a disbursement is F2M paying the farmer or driver by hand.
 * Both stay pending until a reviewer records the outcome (settlePaymentByHand,
 * POST /api/admin/payments/:id/settle), which runs the same code a provider's
 * answer would. A manual payment never times out: the money may already have moved,
 * and failing it would send a farmer's payout a second time or lose a buyer's money.
 * It is shown as overdue after MANUAL_PAYMENT_DUE_HOURS and a person decides.
 */
export class ManualPaymentProvider implements PaymentProvider {
  readonly name = 'manual' as const;
  readonly settlementCurrency = 'GHS';
  readonly timeoutMs = Number.POSITIVE_INFINITY;

  private waiting(_p?: PaymentParams): PaymentStatusResult {
    return { status: 'pending', raw: { manual: true } };
  }
  async requestHold(p: PaymentParams): Promise<PaymentStatusResult> {
    return this.waiting(p);
  }
  async getHoldStatus(): Promise<PaymentStatusResult> {
    return this.waiting();
  }
  async disburse(p: PaymentParams): Promise<PaymentStatusResult> {
    return this.waiting(p);
  }
  async getDisburseStatus(): Promise<PaymentStatusResult> {
    return this.waiting();
  }
}
