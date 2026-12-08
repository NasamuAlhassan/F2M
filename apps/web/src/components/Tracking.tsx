import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useState } from 'react';
import type { DealView } from '../lib/deal';
import { useT, type Translate } from '../lib/i18n';
import { startSharing, stopSharing, useLocationShare, type ShareProblem } from '../lib/locationShare';
import { useNowClock } from '../lib/time';
import { api, intlLocale } from '../api';
import { Glyph } from './engrave';
import { ListRow, ListSection, RowIcon, Switch } from './list';
import { ConfirmSheet } from './Sheets';
import { errorText, toast } from './ui';

const turnOff = (t: Translate) =>
  void stopSharing().catch(() => toast(t('web.track.notCleared', 'Sharing is off. Your last position may still show for a while.'), 'info'));

function problemText(problem: ShareProblem, t: Translate): string {
  switch (problem) {
    case 'unsupported':
      return t('web.track.unsupported', 'This phone or browser cannot share its location.');
    case 'denied':
      return t('web.track.denied', 'Your phone did not allow it. Allow location for F2M in your browser settings, then try again.');
    case 'nosignal':
      return t('web.track.noSignal', 'No position yet. Trying again.');
    case 'unsent':
      return t('web.track.unsent', 'Could not send your position. Trying again.');
    case 'ended':
      return t('web.track.ended', 'Sharing has stopped: this job no longer takes it.');
  }
}

/** The driver's switch, on a job that is funded or on the road. */
export function ShareLocation({ jobId, className = '' }: { jobId: string; className?: string }) {
  const { t, code } = useT();
  const share = useLocationShare();
  const mine = share.jobId === jobId;
  const on = mine && share.on;
  const description =
    mine && share.problem
      ? problemText(share.problem, t)
      : !on
        ? t('web.track.offHint', 'While this is on, the buyer and the farmer on this sale can see where you are.')
        : share.sentAt
          ? t('web.track.onSent', 'The buyer and the farmer can see you. Sent at {time}. Keep F2M open and your screen on.', {
              time: new Date(share.sentAt).toLocaleTimeString(intlLocale(code), { hour: '2-digit', minute: '2-digit' }),
            })
          : t('web.track.getting', 'Finding your position…');
  return (
    <div className={`overflow-hidden rounded-field bg-[var(--fill)] ${className}`}>
      <Switch
        checked={on}
        onChange={(next) => (next ? startSharing(jobId) : turnOff(t))}
        label={t('web.track.share', 'Share my location')}
        description={description}
      />
    </div>
  );
}

/** On every screen while sharing is on, so it is never on without the driver knowing. */
export function SharingBar() {
  const { t } = useT();
  const { on } = useLocationShare();
  if (!on) return null;
  return (
    <div className="fixed bottom-[calc(76px+env(safe-area-inset-bottom))] left-1/2 z-20 flex w-max max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-3 rounded-full bg-[var(--hud)] py-1 pl-4 pr-1 text-subhead font-medium text-white shadow-[var(--shadow-raised)] lg:bottom-4 lg:left-4 lg:translate-x-0">
      <span aria-hidden className="inline-block h-2 w-2 flex-shrink-0 rounded-full bg-[#ff9230]" />
      <span>{t('web.track.sharingNow', 'Sharing your location')}</span>
      <button type="button" className="min-h-11 rounded-full px-4 font-semibold underline underline-offset-4" onClick={() => turnOff(t)}>
        {t('web.track.stop', 'Stop')}
      </button>
    </div>
  );
}

/** Past this with nothing new, the position is old news (six missed sends). */
const STALE_MS = 3 * 60_000;

function seen(ageMs: number, t: Translate): string {
  const mins = Math.floor(ageMs / 60_000);
  const hours = Math.floor(mins / 60);
  if (ageMs <= STALE_MS) {
    return mins < 1 ? t('web.track.justNow', 'Updated just now') : t('web.track.minsAgo', 'Updated {n} min ago', { n: mins });
  }
  return hours < 1
    ? t('web.track.staleMins', 'Last seen {n} min ago. Their phone may be off or without signal.', { n: mins })
    : t('web.track.staleHours', 'Last seen {n} h ago. Their phone may be off or without signal.', { n: hours });
}

function howFar(km: number, towards: 'pickup' | 'dropoff', buyer: boolean, t: Translate): string {
  const n = Math.round(km);
  if (towards === 'pickup') {
    return km < 1 ? t('web.track.nearFarm', 'Less than 1 km from the farm') : t('web.track.kmFarm', 'About {km} km from the farm', { km: n });
  }
  if (buyer) return km < 1 ? t('web.track.nearYou', 'Less than 1 km from you') : t('web.track.kmYou', 'About {km} km from you', { km: n });
  return km < 1 ? t('web.track.nearBuyer', 'Less than 1 km from the buyer') : t('web.track.kmBuyer', 'About {km} km from the buyer', { km: n });
}

/** What the buyer and the farmer see: how far off the driver is, and how fresh that is. No map. */
export function DriverWhereabouts({ view }: { view: DealView }) {
  const { t } = useT();
  const now = useNowClock();
  const tracking = view.viewer === 'driver' ? null : view.tracking;
  if (!tracking) return null;
  const km = tracking.distanceKm;
  return (
    <ListSection
      header={t('web.track.header', 'Where the driver is')}
      footer={
        km === null
          ? t('web.track.noPlace', 'A distance shows once that place has been saved.')
          : t('web.track.footer', "From the driver's phone. The road may be longer.")
      }
    >
      <ListRow
        leading={
          <RowIcon>
            <Glyph name="route" strokeWidth={2} />
          </RowIcon>
        }
        title={km === null ? t('web.track.sharing', 'The driver is sharing their position') : howFar(km, tracking.towards, view.viewer === 'buyer', t)}
        subtitle={seen(Math.max(0, now - tracking.at), t)}
      />
    </ListSection>
  );
}

/** A position vaguer than this (a computer guessing from its network) would mislead. */
const TOO_VAGUE_M = 500;
const BEFORE_PICKUP = ['REQUESTED', 'NO_DRIVER', 'ASSIGNED', 'FUNDING_FAILED', 'FUNDS_HELD'];

/**
 * "I am at the place now: save it". The farmer saves where the driver collects,
 * the buyer where they deliver; offered once, while the truck still has to get
 * there.
 */
export function SaveSpot({ view, queryKey }: { view: DealView; queryKey: QueryKey }) {
  const { t } = useT();
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const save = useMutation({
    mutationFn: async () => {
      const { coords } = await new Promise<GeolocationPosition>((resolve, reject) => {
        if (!('geolocation' in navigator)) return reject(new SpotProblem(problemText('unsupported', t)));
        navigator.geolocation.getCurrentPosition(
          resolve,
          (err) =>
            reject(
              new SpotProblem(
                err.code === err.PERMISSION_DENIED
                  ? problemText('denied', t)
                  : t('web.spot.noSignal', 'Your phone could not find where you are. Step outside and try again.'),
              ),
            ),
          { enableHighAccuracy: true, maximumAge: 0, timeout: 20_000 },
        );
      });
      if (coords.accuracy > TOO_VAGUE_M) {
        throw new SpotProblem(t('web.spot.vague', 'Your position here is too rough to save. Try outside, on your phone.'));
      }
      await api(`/api/deals/${view.deal.id}/spot`, { method: 'POST', body: JSON.stringify({ lat: coords.latitude, lng: coords.longitude }) });
    },
    onSuccess: () => {
      setAsking(false);
      toast(t('web.spot.saved', 'Place saved.'));
      return queryClient.invalidateQueries({ queryKey });
    },
  });

  const state = view.transport?.state;
  const farmer = view.viewer === 'farmer';
  const waiting = state && (BEFORE_PICKUP.includes(state) || (!farmer && state === 'PICKED_UP'));
  if (view.viewer === 'driver' || view.spot?.pinned !== false || !waiting) return null;

  const action = farmer
    ? t('web.spot.farmer', 'I am at the pickup place now: save it')
    : t('web.spot.buyer', 'I am at the delivery place now: save it');
  return (
    <ListSection footer={t('web.spot.why', 'Used to show how far the driver is. The agreed fee does not change.')}>
      <ListRow
        leading={
          <RowIcon>
            <Glyph name="route" strokeWidth={2} />
          </RowIcon>
        }
        title={action}
        onClick={() => {
          save.reset();
          setAsking(true);
        }}
      />
      {asking && (
        <ConfirmSheet
          title={farmer ? t('web.spot.farmerTitle', 'Save this as the pickup place?') : t('web.spot.buyerTitle', 'Save this as the delivery place?')}
          body={t('web.spot.body', 'Only do this while you are standing there. The agreed fee does not change.')}
          confirm={t('web.spot.confirm', 'Save where I am')}
          busy={save.isPending}
          error={
            !save.error
              ? null
              : save.error instanceof SpotProblem
                ? save.error.message
                : errorText(save.error, t, t('web.spot.failed', 'Could not save it. Try again.'))
          }
          onConfirm={() => {
            if (!save.isPending) save.mutate();
          }}
          onClose={() => setAsking(false)}
        />
      )}
    </ListSection>
  );
}

class SpotProblem extends Error {}
