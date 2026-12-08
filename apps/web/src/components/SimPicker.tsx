import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { signOut } from '../lib/session';
import { keepSimSession, simHome, type SimUser } from '../lib/sim';
import { ListRow, ListSection } from './list';
import { LoadGate } from './ui';

// Plain English like the reviewer's desk: only the team and a demo audience see this.
const GROUPS: Array<{ role: SimUser['role']; header: string }> = [
  { role: 'farmer', header: 'Farmers' },
  { role: 'buyer', header: 'Buyers' },
  { role: 'driver', header: 'Drivers' },
  { role: 'inspector', header: 'Inspectors' },
  { role: 'reviewer', header: 'F2M reviewer' },
];

/** The sign-in page of the simulation: pick who you are in this tab. */
export function SimPicker() {
  const { data, isError, error, isFetching, refetch } = useQuery({
    queryKey: ['sim-users'],
    queryFn: () => api<{ users: SimUser[] }>('/api/sim/users'),
  });

  if (!data) {
    return <LoadGate isError={isError} error={error} retrying={isFetching} onRetry={() => void refetch()} label="the made-up people" />;
  }
  return (
    <>
      {GROUPS.map(({ role, header }) => {
        const users = data.users.filter((u) => u.role === role);
        if (users.length === 0) return null;
        return (
          <ListSection key={role} header={header}>
            {users.map((u) => (
              <ListRow
                key={u.token}
                title={u.name}
                subtitle={u.label}
                accessory="chevron"
                onClick={async () => {
                  // Whoever this tab was before signs out properly first (a driver's sharing stops).
                  await signOut();
                  keepSimSession(u);
                  // A full load: nothing cached for the last person may carry over.
                  window.location.assign(simHome(u.role));
                }}
              />
            ))}
          </ListSection>
        );
      })}
    </>
  );
}
