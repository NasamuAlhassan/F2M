import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { DealView } from '../lib/deal';
import { useT, type Translate } from '../lib/i18n';
import { resumeSharing, startSharing, stopSharing, useLocationShare, type ShareProblem } from '../lib/locationShare';
import { useNowClock } from '../lib/time';
import { api, intlLocale } from '../api';
import { Glyph } from './engrave';
import { LazyMap, type MapPoint } from './LazyMap';
import { ListCell, ListRow, ListSection, RowIcon, Switch } from './list';
import { ConfirmSheet } from './Sheets';
import { errorText, quietBtnCls, toast } from './ui';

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
        ? t('web.track.offHintTrip', 'Switches on when the goods are loaded. While it is on, the buyer, the farmer and F2M can see where you are.')
        : share.sentAt
          ? t('web.track.onSentAll', 'The buyer, the farmer and F2M can see you. Sent at {time}. Keep F2M open and your screen on.', {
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
  useEffect(resumeSharing, []);
  if (!on) return null;
  return (
    <div
      data-sharing
      className={`fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-1/2 z-20 flex w-max max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-3 rounded-full bg-[var(--hud)] py-1 pl-4 pr-1 text-subhead font-medium text-white shadow-[var(--shadow-raised)] lg:bottom-4 lg:left-4 lg:translate-x-0`}
    >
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
  const [mapOpen, setMapOpen] = useState(false);
  const tracking = view.viewer === 'driver' ? null : view.tracking;
  if (!tracking) {
    if (view.viewer === 'driver' || !view.sharingStoppedAt) return null;
    return (
      <ListSection header={t('web.track.header', 'Where the driver is')}>
        <ListRow
          leading={
            <RowIcon>
              <Glyph name="route" strokeWidth={2} />
            </RowIcon>
          }
          title={t('web.track.stopped', 'The driver stopped sharing their position')}
          subtitle={seen(Math.max(0, now - view.sharingStoppedAt), t)}
        />
      </ListSection>
    );
  }
  const km = tracking.distanceKm;
  const age = Math.max(0, now - tracking.at);
  const points: MapPoint[] = [];
  if (tracking.lat != null && tracking.lng != null) {
    points.push({ id: 'driver', kind: 'driver', lat: tracking.lat, lng: tracking.lng, label: t('web.track.driverPin', 'Driver') });
    if (view.spot?.lat != null && view.spot.lng != null) {
      const label = view.viewer === 'buyer' ? t('web.track.deliveryPin', 'Delivery place') : t('web.track.farmPin', 'Farm');
      points.push({ id: 'mine', kind: 'place', lat: view.spot.lat, lng: view.spot.lng, label });
    }
  }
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
        title={
          km !== null
            ? howFar(km, tracking.towards, view.viewer === 'buyer', t)
            : age > STALE_MS
              ? t('web.track.sharedEarlier', 'The driver shared their position earlier')
              : t('web.track.sharing', 'The driver is sharing their position')
        }
        subtitle={seen(age, t)}
      />
      {points.length > 0 && (
        <ListCell>
          {mapOpen ? (
            <LazyMap
              points={points}
              loading={t('web.track.mapLoading', 'Loading the map')}
              label={t('web.track.mapLabel', 'Map of where the driver is')}
              failed={t('web.track.mapFailed', 'The map could not be drawn on this phone just now.')}
              twoFingers={t('web.track.twoFingers', 'Use two fingers to move the map')}
            />
          ) : (
            <>
              <button type="button" className={quietBtnCls} onClick={() => setMapOpen(true)}>
                {t('web.track.showMap', 'Show on a map')}
              </button>
              <p className="text-footnote text-[var(--label-secondary)]">{t('web.track.mapNoteFree', 'The map comes from OpenFreeMap and uses some mobile data.')}</p>
            </>
          )}
        </ListCell>
      )}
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
          body={t('web.spot.bodyOnce', 'Only do this while you are standing there. You can save it once, and it cannot be changed. The agreed fee does not change.')}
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
          onClose={() => {
            setAsking(false);
            // Refused, perhaps because it was saved from another phone: look again.
            if (save.error) void queryClient.invalidateQueries({ queryKey });
          }}
        />
      )}
    </ListSection>
  );
}

class SpotProblem extends Error {}
