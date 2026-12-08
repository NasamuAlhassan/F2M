import { config } from '../../config';
import { ManualPaymentProvider } from './manualProvider';
import { MockPaymentProvider } from './mockProvider';
import type { PaymentProvider } from './types';

let provider: PaymentProvider | null = null;

/** Simulated by default; PAYMENT_PROVIDER=manual is the pilot rail where people move the money and a reviewer records it. */
export function getPaymentProvider(): PaymentProvider {
  if (!provider) {
    provider = config.PAYMENT_PROVIDER === 'manual' ? new ManualPaymentProvider() : new MockPaymentProvider(config.MOCK_PAYMENT_DELAY_MS);
  }
  return provider;
}

/** Test hook — swap the provider (e.g. a zero-delay mock). */
export function setPaymentProvider(p: PaymentProvider | null): void {
  provider = p;
}

export type { PaymentParams, PaymentProvider, PaymentStatus, PaymentStatusResult } from './types';
export { MockPaymentProvider } from './mockProvider';
export { ManualPaymentProvider } from './manualProvider';
