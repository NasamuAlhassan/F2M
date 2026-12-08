import { useQuery } from '@tanstack/react-query';
import { api } from '../api';

export interface PublicConfig {
  /** The phone simulator (and its /api/dev helpers) is switched on here. */
  simulator: boolean;
  /** How long a buyer has to confirm a delivery or report a problem. */
  receiptWindowHours?: number;
  /** F2M's service fee as a percent of the goods, charged to the buyer (0 or absent: none). */
  platformFeePercent?: number;
}

/**
 * The one public fact about this deployment (GET /api/public/config). The
 * landing page hides every /phone link and the phone page says it is off when
 * `simulator` is false. Undefined while loading or when the server did not
 * answer: callers decide what an unknown state shows.
 */
export function usePublicConfig(): PublicConfig | undefined {
  const { data } = useQuery({
    queryKey: ['public-config'],
    queryFn: () => api<PublicConfig>('/api/public/config'),
    staleTime: 5 * 60_000,
    retry: 1,
  });
  return data;
}
