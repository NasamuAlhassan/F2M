import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { useT } from '../lib/i18n';

export interface PublicConfig {
  /** The phone simulator (and its /api/dev helpers) is switched on here. */
  simulator: boolean;
  /** How long a buyer has to confirm a delivery or report a problem. */
  receiptWindowHours?: number;
  /** F2M's service fee as a percent of the goods, charged to the buyer (0 or absent: none). */
  platformFeePercent?: number;
  /** 'mock': no money moves. 'manual': real mobile money, collected and sent by hand. */
  payments?: 'mock' | 'manual';
  /** `npm run sim`: made-up people, picked on the sign-in page with no password. */
  sim?: boolean;
  /** Stage and booth mode (DEMO_MODE): the "Simulation" bar on every page, and the presenter panel. */
  demo?: boolean;
  /** Who grades pickup photos here: 'ai' a vision model, 'standin' the offline stand-in (never called AI). */
  grader?: 'ai' | 'standin';
}

/**
 * The public facts about this deployment (GET /api/public/config). The
 * landing page hides every /phone link and the phone page says it is off when
 * `simulator` is false. Undefined while loading or when the server did not
 * answer: callers decide what an unknown state shows.
 */
export function usePublicConfig(): PublicConfig | undefined {
  return usePublicConfigQuery().data;
}

function usePublicConfigQuery() {
  return useQuery({
    queryKey: ['public-config'],
    queryFn: () => api<PublicConfig>('/api/public/config'),
    staleTime: 5 * 60_000,
    retry: 1,
  });
}

/**
 * Whether the demo phone (/phone) works here: 'on' or 'off' once the config
 * has answered, 'unknown' while it is loading. A config that failed to load
 * counts as 'off': a link to the phone could only reach a dead page then.
 */
export function useDemoPhone(): 'on' | 'off' | 'unknown' {
  const { data, isError } = usePublicConfigQuery();
  if (data) return data.simulator === true ? 'on' : 'off';
  return isError ? 'off' : 'unknown';
}

/**
 * The footer line about money. Null when the mode is not known: saying
 * "simulated" while real money moves would be worse than saying nothing.
 */
export function useMoneyLine(): string | null {
  const { t } = useT();
  const config = usePublicConfig();
  if (config?.sim || config?.demo) return t('web.footer.sim', 'Simulation · made-up people, no real money');
  const payments = config?.payments;
  if (payments === 'mock') return t('web.footer.prototype', 'Prototype · all payments are simulated');
  if (payments === 'manual') return t('web.footer.pilotByHand', 'Pilot · mobile money, checked by hand');
  return null;
}
