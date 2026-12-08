import { lazy, Suspense, type ComponentProps } from 'react';
import type DriverMap from './DriverMap';
import { Skeleton } from './ui';

export type { MapPoint } from './DriverMap';

type Props = ComponentProps<typeof DriverMap>;

function Missing({ failed }: Props) {
  return (
    <p role="status" className="text-subhead text-[var(--label-secondary)]">
      {failed}
    </p>
  );
}

// A map that cannot be fetched (weak signal) must cost the map, never the page around it.
const Loaded = lazy(() => import('./DriverMap').catch(() => ({ default: Missing })));

export function LazyMap({ loading, ...props }: Props & { loading: string }) {
  return (
    <Suspense fallback={<Skeleton lines={4} label={loading} />}>
      <Loaded {...props} />
    </Suspense>
  );
}
