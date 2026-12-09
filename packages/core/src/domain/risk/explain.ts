import { t, type I18nText } from '../../i18n';
import type { Explanation, ExplanationState, RuleId } from './rules';

/**
 * The words of a flag (docs/plans/intelligence.md, section 7). A flag stores a catalogue key and counts, never a
 * baked sentence, so the text can be corrected, translated and reviewed in one place. The English is neutral on
 * purpose: a flag says "worth a look", "unusual", "two reports say"; it never says what a person is, and it
 * never names anyone. `risk.*` is scanned for forbidden words in `risk.test.ts`.
 */

/** The short title of each rule, for lists. */
export const RULE_TITLE_KEYS: Record<RuleId, string> = {
  R1_price_far: 'risk.rule.R1_price_far',
  R2_quantity_unusual: 'risk.rule.R2_quantity_unusual',
  R3_duplicate_listing: 'risk.rule.R3_duplicate_listing',
  R4_double_committed: 'risk.rule.R4_double_committed',
  R5_farmer_failures: 'risk.rule.R5_farmer_failures',
  R6_buyer_failures: 'risk.rule.R6_buyer_failures',
  R7_new_buyer_high_bids: 'risk.rule.R7_new_buyer_high_bids',
  R9_grade_below_declared: 'risk.rule.R9_grade_below_declared',
  R10_shared_number: 'risk.rule.R10_shared_number',
  R11_price_signal: 'risk.rule.R11_price_signal',
  R12_two_reports: 'risk.rule.R12_two_reports',
  R14_new_account_burst: 'risk.rule.R14_new_account_burst',
  R15_unreachable: 'risk.rule.R15_unreachable',
  S1_failure_spike: 'risk.rule.S1_failure_spike',
};

/** Every sentence a rule can produce. */
export const SENTENCE_KEYS = [
  'risk.sentence.R1_high',
  'risk.sentence.R1_low',
  'risk.sentence.R2',
  'risk.sentence.R3',
  'risk.sentence.R4',
  'risk.sentence.R5',
  'risk.sentence.R6',
  'risk.sentence.R7',
  'risk.sentence.R9',
  'risk.sentence.R10_shared',
  'risk.sentence.R10_pair',
  'risk.sentence.R11_pair',
  'risk.sentence.R11_share',
  'risk.sentence.R12',
  'risk.sentence.R14',
  'risk.sentence.R15',
  'risk.sentence.S1_funding',
  'risk.sentence.S1_grading',
  'risk.sentence.S1_delivery',
  'risk.sentence.S1_voice',
] as const;

/** Every harmless explanation a rule can list. */
export const HARMLESS_KEYS = [
  'unit_slip', 'market_moved', 'quality_premium', 'confirmed_at_prompt', 'thin_region',
  'group_listing', 'forward_listing', 'good_season', 'unit_size',
  'same_request', 'different_place', 'quick_retry', 'two_batches',
  'unit_rounding', 'combined_order_unwinding',
  'carrier_fault', 'unreachable', 'shared_number', 'poor_road_or_harvest',
  'payment_outage', 'insufficient_balance', 'approval_step',
  'festival_or_scarcity', 'deliberately_generous',
  'grader_unsure', 'photo_quality', 'perishable_in_transit', 'grader_downgrading_everyone', 'inspector_agreed',
  'same_group', 'same_district', 'village_agent_or_family',
  'family_or_agent', 'one_person_two_roles',
  'regular_contract_price', 'real_price_jump', 'wash_trade_excluded', 'single_large_seller', 'regular_pair',
  'same_household', 'quality_complaint', 'mistaken_report',
  'group_or_agent_listing', 'first_day_enthusiasm',
  'poor_signal', 'network_outage', 'phone_shared_or_off',
  'provider_outage', 'grader_change',
].map((k) => `risk.harmless.${k}`);

/** Every action a flag may suggest to a reviewer. Each is a thing a person does by hand through the existing screens. */
export const ACTION_KEYS = [
  'call_person', 'nothing_needed', 'check_group', 'ask_withdraw_one', 'check_orders', 'tell_engineering', 'offer_help',
  'check_related', 'check_payment_name', 'tell_waiting_farmers', 'offer_inspection', 'check_photos', 'ask_relationship',
  'read_cases', 'try_other_time', 'contact_group_rep', 'tell_buyer_delay', 'hold_person_flags',
].map((k) => `risk.action.${k}`);

/** Other fixed lines: statuses, categories and what the closing events say. */
export const FIXED_KEYS = [
  'risk.standing',
  'risk.event.expired_stale',
  'risk.event.expired_cleared',
  ...['open', 'in_review', 'dismissed', 'confirmed', 'expired'].map((s) => `risk.status.${s}`),
  ...['trust', 'help', 'system'].map((c) => `risk.category.${c}`),
  ...['info', 'review', 'urgent'].map((s) => `risk.severity.${s}`),
  ...['present', 'absent', 'unknown'].map((s) => `risk.state.${s}`),
];

/** The English words of a stored sentence (a JSON `{ key, params }`). */
export function renderSentence(stored: string | I18nText, locale = 'en'): { key: string; params: Record<string, string | number>; text: string } {
  const s: I18nText = typeof stored === 'string' ? (JSON.parse(stored) as I18nText) : stored;
  return { key: s.key, params: s.params ?? {}, text: t(locale, s.key, s.params) };
}

export function renderHarmless(list: Explanation[], locale = 'en'): Array<{ key: string; label: string; state: ExplanationState }> {
  return list.map((e) => ({ key: e.key, label: t(locale, `risk.harmless.${e.key}`), state: e.state }));
}

export function renderActions(keys: string[], locale = 'en'): Array<{ key: string; label: string }> {
  return keys.map((key) => ({ key, label: t(locale, key) }));
}
