import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, cropWord, ghs, intlLocale, sellerName, shortDate, type GroupMember, type GroupPart, type GroupRequest, type GroupView, type Registries } from '../api';
import { GROUPS_KEY, GroupInvite, groupLine } from '../components/FarmerGroups';
import { ListCell, ListRow, ListSection, ListValueRow } from '../components/list';
import { ConfirmSheet } from '../components/Sheets';
import {
  btnCls,
  btnTintedCls,
  BusyLabel,
  destructiveTextCls,
  errorText,
  fieldAria,
  fieldCls,
  FormField,
  gradeWord,
  LoadGate,
  moneySmCls,
  PageHeader,
  pillCls,
  StateBadge,
  toast,
} from '../components/ui';
import { useT } from '../lib/i18n';
import { formatMsisdn, normalizeGh } from '../lib/phone';
import { POLL } from '../poll';

/**
 * One farmer group (docs/specs/groups.md). A member sees who runs it and their own parts; the
 * person who runs it also invites farmers and puts members' listings forward to buyers. They
 * never answer or set a price for anyone: each farmer does that from their own offer.
 */
export function GroupPage() {
  const { t } = useT();
  const { id = '' } = useParams<{ id: string }>();
  const { data, isError, error, isFetching, refetch } = useQuery({
    queryKey: ['farmer-group', id],
    queryFn: () => api<GroupView>(`/api/farmer/groups/${id}`),
    refetchInterval: POLL.active,
  });
  const back = { to: '/farmer/dashboard', label: t('web.farmer.title', 'Seller desk') };
  const leave = useNavigate();

  if (!data) {
    return (
      <div className="mx-auto max-w-[var(--measure)]">
        <PageHeader title={t('web.group.pageTitle', 'Group')} back={back} />
        <LoadGate isError={isError} error={error} retrying={isFetching} onRetry={() => void refetch()} label={t('web.group.loadLabel', 'this group')} />
      </div>
    );
  }

  const { group, members, parts } = data;
  const runs = group.role === 'representative';
  const who = group.representative.name || formatMsisdn(group.representative.phone);

  return (
    <div className="mx-auto max-w-[var(--measure)]">
      <PageHeader title={group.name} back={back} summary={groupLine(group, t)} />

      {group.status === 'invited' ? (
        <div className="mb-8">
          <GroupInvite group={group} onDeclined={() => leave('/farmer/dashboard', { replace: true })} />
        </div>
      ) : (
        <>
          <ListSection
            footer={
              runs
                ? t('web.group.runsNote', 'You can see your members’ listings and what they sell through the group. Only they say yes to a sale, and the money goes to them.')
                : t('web.group.memberNote', '{who} can see your listings and what you sell through the group. A sale still needs your own yes, and you are paid directly.', { who })
            }
          >
            <ListValueRow label={t('web.group.runBy', 'Run by')} value={runs ? t('web.group.you', 'You') : who} />
            {!runs && <ListValueRow label={t('web.group.theirPhone', 'Their number')} value={<span className="serial font-normal">{formatMsisdn(group.representative.phone)}</span>} />}
          </ListSection>

          {/* The person who runs the group is on its list too, and is not one of the people they manage. */}
          {runs && <Members groupId={group.id} members={members.filter((m) => m.phone !== group.representative.phone)} />}
          {runs && <Requests groupId={group.id} />}
          <Parts parts={parts} runs={runs} />
          <EndGroup groupId={group.id} name={group.name} runs={runs} />
        </>
      )}
    </div>
  );
}

function Members({ groupId, members }: { groupId: string; members: GroupMember[] }) {
  const { t, code } = useT();
  const queryClient = useQueryClient();
  const phoneId = useId();
  const [phone, setPhone] = useState('');
  const [problem, setProblem] = useState<string | undefined>();
  const [removing, setRemoving] = useState<GroupMember | null>(null);
  const key = ['farmer-group', groupId] as const;
  const refresh = () => void queryClient.invalidateQueries({ queryKey: key });

  const invite = useMutation({
    mutationFn: (number: string) => api<GroupView>(`/api/farmer/groups/${groupId}/invites`, { method: 'POST', body: JSON.stringify({ phone: number }) }),
    onSuccess: (view) => {
      queryClient.setQueryData(key, view);
      setPhone('');
      toast(t('web.group.invited', 'Invitation sent by text'));
    },
    onError: (err) => setProblem(errorText(err, t, t('web.group.inviteFailed', 'The invitation was not sent. Try again.'))),
  });
  const remove = useMutation({
    mutationFn: (memberId: string) => api<GroupView>(`/api/farmer/groups/${groupId}/members/${memberId}`, { method: 'DELETE' }),
    onSuccess: (view) => {
      queryClient.setQueryData(key, view);
      setRemoving(null);
    },
    onError: refresh,
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (invite.isPending) return;
    const number = normalizeGh(phone);
    if (!number) {
      setProblem(t('web.group.phoneError', 'Enter a Ghana phone number, like 024 123 4567.'));
      return;
    }
    setProblem(undefined);
    invite.mutate(number);
  };

  const label = (m: GroupMember) => (m.name ? m.name : formatMsisdn(m.phone));

  return (
    <>
      <ListSection header={t('web.group.members', 'Members')}>
        {members.length === 0 && (
          <ListCell>
            <p className="text-subhead text-[var(--label-secondary)]">{t('web.group.noMembersYet', 'No other farmers yet. Invite one who has already registered.')}</p>
          </ListCell>
        )}
        {members.map((m) => (
          <ListRow
            key={m.memberId}
            title={m.name ? m.name : <span className="serial font-normal">{formatMsisdn(m.phone)}</span>}
            subtitle={
              m.status === 'invited'
                ? t('web.group.notAnswered', 'Invited, not answered yet')
                : t('web.group.joinedOn', 'Joined {date}', { date: shortDate(m.joinedAt ?? Date.now(), code) })
            }
            trailing={
              <button
                type="button"
                className={pillCls}
                onClick={() => {
                  remove.reset();
                  setRemoving(m);
                }}
              >
                {m.status === 'invited' ? t('web.group.cancelInvite', 'Cancel invite') : t('web.group.remove', 'Remove')}
              </button>
            }
          />
        ))}
        <ListCell>
          <form noValidate onSubmit={submit} className="flex flex-col gap-3">
            <FormField id={phoneId} label={t('web.group.invitePhone', 'Invite a farmer by phone number')} error={problem}>
              <input
                {...fieldAria(phoneId, problem)}
                className={`${fieldCls} serial`}
                type="tel"
                inputMode="tel"
                autoComplete="off"
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                  setProblem(undefined);
                }}
              />
            </FormField>
            <button type="submit" className={`${btnTintedCls} self-start`} aria-disabled={invite.isPending || undefined}>
              <BusyLabel busy={invite.isPending} label={t('web.group.invite', 'Send invitation')} />
            </button>
          </form>
        </ListCell>
      </ListSection>

      {removing && (
        <ConfirmSheet
          tone="danger"
          title={
            removing.status === 'invited'
              ? t('web.group.cancelTitle', 'Cancel the invitation to {name}?', { name: label(removing) })
              : t('web.group.removeTitle', 'Remove {name} from the group?', { name: label(removing) })
          }
          confirm={removing.status === 'invited' ? t('web.group.cancelInvite', 'Cancel invite') : t('web.group.remove', 'Remove')}
          busy={remove.isPending}
          error={remove.isError ? errorText(remove.error, t, t('web.group.removeFailed', 'That did not go through. Try again.')) : null}
          onConfirm={() => remove.mutate(removing.memberId)}
          onClose={() => {
            if (!remove.isPending) setRemoving(null);
          }}
        />
      )}
    </>
  );
}

function Requests({ groupId }: { groupId: string }) {
  const { t, code } = useT();
  const { data, isError } = useQuery({
    queryKey: ['farmer-group', groupId, 'requests'],
    queryFn: () => api<{ requests: GroupRequest[] }>(`/api/farmer/groups/${groupId}/requests`),
    refetchInterval: POLL.active,
  });
  const requests = data?.requests ?? [];
  const kg = (v: number) => Math.round(v).toLocaleString(intlLocale(code));

  return (
    <section aria-labelledby="group-requests" className="mb-8">
      <h2 id="group-requests" className="mb-2 text-title2 text-[var(--label)]">
        {t('web.group.requests', 'Orders your members can help fill')}
      </h2>
      {requests.length === 0 ? (
        <p className="text-subhead leading-relaxed text-[var(--label-secondary)]">
          {isError && !data
            ? t('web.group.requestsFailed', 'Could not check for orders. Trying again.')
            : t('web.group.noRequests', 'No combined order fits your members’ listings right now.')}
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {requests.map((r) => (
            <article key={r.demandId} className="certificate overflow-hidden">
              <div className="p-4">
                <h3 className="text-headline text-[var(--label)]">
                  {t('web.group.wants', '{buyer} wants {crop}', { buyer: r.buyerName, crop: cropWord(r.commodityName, code) })}
                </h3>
                <p className="mt-0.5 text-subhead text-[var(--label-secondary)]">
                  {t('web.group.requestLine', '{left} of {qty} kg still to find · from {price} per kg · by {date}', {
                    left: kg(r.remainingKg),
                    qty: kg(r.quantityKg),
                    price: ghs(r.pricePerKg, code),
                    date: shortDate(r.windowEnd, code),
                  })}
                </p>
              </div>
              {r.listings.length === 0 ? (
                <p className="px-4 pb-4 text-subhead text-[var(--label-secondary)]">{t('web.group.nothingFits', 'No member listing is left to put forward.')}</p>
              ) : (
                <ul>
                  {r.listings.map((l) => (
                    <PutForward key={l.lotId} groupId={groupId} demandId={r.demandId} listing={l} />
                  ))}
                </ul>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function PutForward({ groupId, demandId, listing }: { groupId: string; demandId: string; listing: GroupRequest['listings'][number] }) {
  const { t } = useT();
  const queryClient = useQueryClient();
  const inputId = useId();
  const [units, setUnits] = useState(String(listing.maxUnits));
  const [problem, setProblem] = useState<string | undefined>();
  const farmer = sellerName(listing.farmerName, t);
  const put = useMutation({
    mutationFn: (n: number) =>
      api(`/api/farmer/groups/${groupId}/requests/${demandId}/parts`, { method: 'POST', body: JSON.stringify({ lotId: listing.lotId, units: n }) }),
    onSuccess: () => {
      toast(t('web.group.putDone', '{farmer} is asked. Nothing is sold until they say yes and the buyer confirms.', { farmer }));
      void queryClient.invalidateQueries({ queryKey: ['farmer-group', groupId] });
    },
    onError: (err) => {
      setProblem(errorText(err, t, t('web.group.putFailed', 'That listing was not put forward. Try again.')));
      void queryClient.invalidateQueries({ queryKey: ['farmer-group', groupId, 'requests'] });
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (put.isPending) return;
    // Already asked: only the group's name is added, so there is no quantity to check.
    const n = listing.alreadyAsked ? Math.max(1, listing.maxUnits) : Number(units);
    if (!Number.isInteger(n) || n <= 0 || (!listing.alreadyAsked && n > listing.maxUnits)) {
      setProblem(t('web.group.unitsError', 'Enter a whole number from 1 to {max}.', { max: listing.maxUnits }));
      return;
    }
    setProblem(undefined);
    put.mutate(n);
  };

  return (
    <li className="border-t border-[var(--separator)] px-4 py-3">
      <p className="text-body font-semibold text-[var(--label)]">{farmer}</p>
      <p className="text-subhead text-[var(--label-secondary)]">
        {listing.alreadyAsked
          ? t('web.group.alreadyAsked', 'Already asked by F2M, not answered yet')
          : t('web.group.canGive', 'Up to {max} {unit} · {grade}', { max: listing.maxUnits, unit: listing.unitName, grade: gradeWord(listing.grade, t) })}
      </p>
      <form noValidate onSubmit={submit} className="mt-2 flex flex-wrap items-end gap-3">
        {!listing.alreadyAsked && (
          <FormField id={inputId} label={t('web.group.howMany', 'How many {unit}', { unit: listing.unitName })} error={problem} className="w-40">
            <input
              {...fieldAria(inputId, problem)}
              className={`${fieldCls} serial`}
              inputMode="numeric"
              autoComplete="off"
              value={units}
              onChange={(e) => {
                setUnits(e.target.value);
                setProblem(undefined);
              }}
            />
          </FormField>
        )}
        <button type="submit" className={btnCls} aria-disabled={put.isPending || undefined}>
          <BusyLabel busy={put.isPending} label={listing.alreadyAsked ? t('web.group.addName', 'Add the group’s name') : t('web.group.putForward', 'Put forward')} />
        </button>
      </form>
      {listing.alreadyAsked && problem && (
        <p role="alert" className="mt-2 text-footnote font-medium text-[var(--red)]">
          {problem}
        </p>
      )}
    </li>
  );
}

function Parts({ parts, runs }: { parts: GroupPart[]; runs: boolean }) {
  const { t, code } = useT();
  const { data: registries } = useQuery({ queryKey: ['registries'], queryFn: () => api<Registries>('/api/registries') });
  const crop = (c: string) => cropWord(registries?.commodities.find((x) => x.code === c)?.name ?? c, code);
  const statusLabel: Record<Exclude<GroupPart['status'], 'ordered'>, string> = {
    asked: t('web.group.partAsked', 'Not answered yet'),
    agreed: t('web.combined.saidYes', 'Said yes'),
    rejected: t('web.group.partNo', 'Said no'),
    withdrawn: t('web.group.partClosed', 'Closed'),
    expired: t('web.group.partExpired', 'Ran out of time'),
  };

  return (
    <ListSection header={runs ? t('web.group.parts', 'Put forward through the group') : t('web.group.myParts', 'Your parts through the group')}>
      {parts.length === 0 && (
        <ListCell>
          <p className="text-subhead text-[var(--label-secondary)]">{t('web.group.noParts', 'Nothing has been put forward yet.')}</p>
        </ListCell>
      )}
      {parts.map((p) => (
        <ListCell key={p.offerId}>
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
            <div className="min-w-0">
              <p className="text-body font-semibold text-[var(--label)]">
                {runs ? `${sellerName(p.farmerName, t)} · ` : ''}
                {crop(p.commodityCode)}
              </p>
              <p className="text-subhead text-[var(--label-secondary)]">
                {t('web.group.partLine', '{units} × {unit} for {buyer}', { units: p.units, unit: p.unitName, buyer: p.buyerName })}
              </p>
            </div>
            {p.status === 'ordered' ? (
              <StateBadge state={p.contractState ?? 'ACCEPTED'} />
            ) : (
              <StateBadge state={p.status === 'agreed' ? 'accepted' : p.status === 'asked' ? 'pending' : p.status} label={statusLabel[p.status]} />
            )}
          </div>
          <p className="mt-1 text-subhead text-[var(--label)]">
            <span className={moneySmCls}>{ghs(p.total, code)}</span>
            {p.paidOut > 0 && <span className="text-[var(--label-secondary)]"> · {t('web.group.paid', '{amount} paid to the farmer', { amount: ghs(p.paidOut, code) })}</span>}
          </p>
        </ListCell>
      ))}
    </ListSection>
  );
}

function EndGroup({ groupId, name, runs }: { groupId: string; name: string; runs: boolean }) {
  const { t } = useT();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [asking, setAsking] = useState(false);
  const end = useMutation({
    mutationFn: () => api(`/api/farmer/groups/${groupId}/${runs ? 'close' : 'leave'}`, { method: 'POST' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: GROUPS_KEY });
      toast(runs ? t('web.group.closedToast', 'Group closed') : t('web.group.leftToast', 'You left {group}', { group: name }), 'info');
      navigate('/farmer/dashboard');
    },
  });
  const action = runs ? t('web.group.close', 'Close this group') : t('web.group.leave', 'Leave this group');
  return (
    <>
      <ListSection>
        <button
          type="button"
          className={`${destructiveTextCls} flex min-h-[var(--row-min)] w-full justify-start rounded-none px-4 text-left`}
          aria-haspopup="dialog"
          onClick={() => {
            end.reset();
            setAsking(true);
          }}
        >
          {action}
        </button>
      </ListSection>
      {asking && (
        <ConfirmSheet
          tone="danger"
          title={runs ? t('web.group.closeTitle', 'Close {group}?', { group: name }) : t('web.group.leaveTitle', 'Leave {group}?', { group: name })}
          body={
            runs
              ? t('web.group.closeBody', 'Every member is removed from it. Their listings and sales stay their own.')
              : t('web.group.leaveBody', 'The group no longer sees your listings. Sales already made stay as they are.')
          }
          confirm={action}
          busy={end.isPending}
          error={end.isError ? errorText(end.error, t, t('web.group.removeFailed', 'That did not go through. Try again.')) : null}
          onConfirm={() => end.mutate()}
          onClose={() => {
            if (!end.isPending) setAsking(false);
          }}
        />
      )}
    </>
  );
}
