import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, type GroupKind, type GroupSummary, type GroupView } from '../api';
import { useT, type Translate } from '../lib/i18n';
import { formatMsisdn } from '../lib/phone';
import { POLL } from '../poll';
import { ListRow, ListSection } from './list';
import { SheetFrame } from './Sheets';
import { btnCls, btnGhostCls, btnLargeCls, btnTintedCls, BusyLabel, ErrorStamp, errorText, fieldAria, fieldCls, FormField, toast } from './ui';

/**
 * Farmer groups on the Seller desk (docs/specs/groups.md): invitations to answer, the groups
 * this farmer runs or belongs to, and starting one. A group never owns produce or money, and
 * joining sells nothing: each listing is agreed to on its own.
 */

export const GROUPS_KEY = ['farmer-groups'] as const;

export function useFarmerGroups() {
  return useQuery({
    queryKey: GROUPS_KEY,
    queryFn: () => api<{ groups: GroupSummary[] }>('/api/farmer/groups'),
    refetchInterval: POLL.ambient,
  });
}

export function kindLabel(kind: GroupKind, t: Translate): string {
  if (kind === 'cooperative') return t('web.group.kindCooperative', 'Cooperative');
  if (kind === 'association') return t('web.group.kindAssociation', 'Association');
  if (kind === 'agent') return t('web.group.kindAgent', 'Agent acting for farmers');
  return t('web.group.kindFarmerGroup', 'Farmer group');
}

/** "Farmer group · Savelugu, Northern · Not yet verified" */
export function groupLine(g: GroupSummary, t: Translate): string {
  return [kindLabel(g.kind, t), [g.community, g.regionName].filter(Boolean).join(', '), g.verified ? t('web.verify.verified', 'Verified') : t('web.verify.notYet', 'Not yet verified')]
    .filter(Boolean)
    .join(' · ');
}

/** An invitation, saying who runs the group and what they will see before the yes. */
export function GroupInvite({ group, onDeclined }: { group: GroupSummary; onDeclined?: () => void }) {
  const { t } = useT();
  const queryClient = useQueryClient();
  const who = group.representative.name || formatMsisdn(group.representative.phone);
  const answer = useMutation({
    mutationFn: (join: boolean) => api<{ groups: GroupSummary[] }>(`/api/farmer/groups/${group.id}/answer`, { method: 'POST', body: JSON.stringify({ join }) }),
    onSuccess: (res, join) => {
      queryClient.setQueryData(GROUPS_KEY, res);
      void queryClient.invalidateQueries({ queryKey: ['farmer-group', group.id] });
      toast(join ? t('web.group.joined', 'You joined {group}', { group: group.name }) : t('web.group.declined', 'You said no to {group}', { group: group.name }), join ? 'success' : 'info');
      if (!join) onDeclined?.();
    },
    onError: (err) => {
      toast(errorText(err, t, t('web.group.answerFailed', 'Your answer did not go through. Try again.')), 'error');
      void queryClient.invalidateQueries({ queryKey: GROUPS_KEY });
    },
  });
  return (
    <article className="certificate p-4 sm:p-5">
      <h3 className="text-headline text-[var(--label)]">{t('web.group.invitesYou', '{who} invites you to join {group}', { who, group: group.name })}</h3>
      <p className="mt-0.5 text-subhead text-[var(--label-secondary)]">{groupLine(group, t)}</p>
      <p className="mt-2 text-subhead leading-relaxed text-[var(--label)]">
        {t('web.group.inviteTerms', 'If you join, {who} will see your listings and what you sell through the group. Joining sells nothing, and you can leave at any time.', { who })}
      </p>
      <div className="mt-3 flex flex-wrap gap-3">
        <button type="button" className={btnCls} aria-disabled={answer.isPending || undefined} onClick={() => !answer.isPending && answer.mutate(true)}>
          {t('web.group.join', 'Join')}
        </button>
        <button type="button" className={btnGhostCls} aria-disabled={answer.isPending || undefined} onClick={() => !answer.isPending && answer.mutate(false)}>
          {t('web.group.noThanks', 'No thanks')}
        </button>
      </div>
    </article>
  );
}

export function FarmerGroups({ groups }: { groups: GroupSummary[] }) {
  const { t } = useT();
  const [starting, setStarting] = useState(false);
  const invites = groups.filter((g) => g.status === 'invited');
  const mine = groups.filter((g) => g.status === 'active');
  return (
    <section aria-labelledby="farmer-groups" className="mb-8">
      <h2 id="farmer-groups" className="mb-2 text-title2 text-[var(--label)]">
        {t('web.group.title', 'Your groups')}
      </h2>
      {invites.length > 0 && (
        <div className="mb-3 flex flex-col gap-3">
          {invites.map((g) => (
            <GroupInvite key={g.id} group={g} />
          ))}
        </div>
      )}
      {mine.length > 0 && (
        <ListSection>
          {mine.map((g) => (
            <ListRow
              key={g.id}
              to={`/groups/${g.id}`}
              title={g.name}
              subtitle={`${g.role === 'representative' ? t('web.group.youRun', 'You run this group') : t('web.group.youAreMember', 'You are a member')} · ${kindLabel(g.kind, t)}`}
            />
          ))}
        </ListSection>
      )}
      {mine.length === 0 && invites.length === 0 && (
        <p className="mb-3 text-subhead leading-relaxed text-[var(--label-secondary)]">
          {t('web.group.noneShort', 'Fill a large order together. Each farmer is still paid directly.')}
        </p>
      )}
      <button type="button" className={btnTintedCls} onClick={() => setStarting(true)}>
        {t('web.group.start', 'Start a group')}
      </button>
      {starting && <StartGroupSheet onClose={() => setStarting(false)} />}
    </section>
  );
}

const KINDS: GroupKind[] = ['farmer_group', 'cooperative', 'association', 'agent'];

function StartGroupSheet({ onClose }: { onClose: () => void }) {
  const { t } = useT();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const ids = { name: useId(), kind: useId(), community: useId(), form: useId() };
  const [name, setName] = useState('');
  const [kind, setKind] = useState<GroupKind>('farmer_group');
  const [community, setCommunity] = useState('');
  const [nameError, setNameError] = useState<string | undefined>();
  const create = useMutation({
    mutationFn: () =>
      api<GroupView>('/api/farmer/groups', {
        method: 'POST',
        body: JSON.stringify({ name: name.trim(), kind, ...(community.trim() ? { community: community.trim() } : {}) }),
      }),
    onSuccess: (view) => {
      void queryClient.invalidateQueries({ queryKey: GROUPS_KEY });
      onClose();
      navigate(`/groups/${view.group.id}`);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (create.isPending) return;
    const length = name.trim().length;
    if (length < 3 || length > 60) {
      setNameError(t('web.group.nameError', 'Give the group a name of 3 to 60 letters.'));
      return;
    }
    setNameError(undefined);
    create.mutate();
  };
  return (
    <SheetFrame
      title={t('web.group.start', 'Start a group')}
      onClose={onClose}
      dirty={name !== '' && !create.isPending}
      footer={
        <button type="submit" form={ids.form} className={btnLargeCls} aria-disabled={create.isPending || undefined}>
          <BusyLabel busy={create.isPending} label={t('web.group.create', 'Create the group')} />
        </button>
      }
    >
      <form id={ids.form} noValidate onSubmit={submit} className="flex flex-col gap-4">
        <p className="text-subhead leading-relaxed text-[var(--label-secondary)]">
          {t('web.group.startBody', 'You will run it: you invite farmers and can put their listings forward to buyers. Only they say yes to a sale, and the money goes to them.')}
        </p>
        <FormField id={ids.name} label={t('web.group.name', 'Group name')} error={nameError}>
          <input {...fieldAria(ids.name, nameError)} className={fieldCls} value={name} autoComplete="off" onChange={(e) => setName(e.target.value)} />
        </FormField>
        <FormField id={ids.kind} label={t('web.group.kind', 'What kind of group')}>
          <select id={ids.kind} className={fieldCls} value={kind} onChange={(e) => setKind(e.target.value as GroupKind)}>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {kindLabel(k, t)}
              </option>
            ))}
          </select>
        </FormField>
        <FormField id={ids.community} label={t('web.group.community', 'Town or village')} optional={t('web.common.optional', 'Optional')}>
          <input id={ids.community} className={fieldCls} value={community} maxLength={60} autoComplete="off" onChange={(e) => setCommunity(e.target.value)} />
        </FormField>
        {create.isError && <ErrorStamp message={errorText(create.error, t, t('web.group.createFailed', 'The group was not created. Try again.'))} />}
      </form>
    </SheetFrame>
  );
}
