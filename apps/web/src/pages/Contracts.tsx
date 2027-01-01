import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { api, cropWord, intlLocale, sellerName, sellerNameInline, shortDate, type ContractListRow } from '../api';
import { POLL } from '../poll';
import { CropMark, cropAccent, Glyph } from '../components/engrave';
import { ListRow, ListSection, PageHeader, RowIcon, SectionHeader } from '../components/list';
import { MoneyState, type MoneyStateKind } from '../components/MoneyState';
import {
  btnTintedCls,
  EmptyState,
  GradeBadge,
  LoadGate,
  pushNav,
  quietBtnCls,
  StateBadge,
  stateLabel,
  tableCls,
  TableScroll,
  tdCls,
  thCls,
} from '../components/ui';
import { useT, type Translate } from '../lib/i18n';
import { deadline, useNowClock } from '../lib/time';

/** Whose move it is, as GET /api/contracts says (dealNextStep in packages/core). Older servers send none of these. */
type NextActor = 'buyer' | 'farmer' | 'driver' | 'f2m' | 'system';
type Row = ContractListRow & {
  nextActor?: NextActor | null;
  nextAction?: string | null;
  nextDueAt?: number | null;
};

/**
 * Who has to act: the buyer's own moves first (approving or retrying a
 * payment is one: the server names the buyer for secure_payment), then
 * everything moving without them, then the closed sales. The server's
 * nextActor decides; the state map is only for an older server.
 */
type GroupKey = 'waiting' | 'moving' | 'done';
const GROUP_ORDER: GroupKey[] = ['waiting', 'moving', 'done'];
// DELIVERED leads: it is the one with a clock on it; a failed payment next.
const WAITING = ['DELIVERED', 'FUNDING_FAILED', 'PICKUP_CONFIRMED', 'DISPUTED', 'ACCEPTED'];
const DONE = ['SETTLED', 'CANCELLED', 'CANCELLED_REFUNDED', 'DECLINED', 'EXPIRED'];

/** Whether the next move is the buyer's own. */
function isMine(c: Row): boolean {
  if (c.nextActor !== undefined) return c.nextActor === 'buyer';
  return WAITING.includes(c.state);
}

function groupOf(c: Row): GroupKey {
  if (isMine(c)) return 'waiting';
  if (c.nextActor !== undefined) return c.nextActor === null ? 'done' : 'moving';
  return DONE.includes(c.state) ? 'done' : 'moving';
}

function groupTitle(key: GroupKey, t: Translate): string {
  if (key === 'waiting') return t('web.contracts.groupWaiting', 'Waiting on you');
  if (key === 'moving') return t('web.contracts.groupInProgress', 'In progress');
  return t('web.contracts.groupCompleted', 'Completed');
}

/** The time the next step is due, when there is one: the server's, or the receipt window on an older server. */
function dueOf(c: Row): number | null {
  if (typeof c.nextDueAt === 'number') return c.nextDueAt;
  if (c.nextActor === undefined && c.state === 'DELIVERED' && typeof c.receiptDueAt === 'number') return c.receiptDueAt;
  return null;
}

/** A cancelled sale is not "Refunded" while the money has still to be sent. */
const shownState = (c: ContractListRow): string => (c.state === 'CANCELLED_REFUNDED' && c.refundOwed ? 'CANCELLED' : c.state);

/** Where this sale's money is now. Held money is never shown as paid. */
function moneyOf(c: ContractListRow, t: Translate): { state: MoneyStateKind; amount: number; label?: string } {
  const total = c.agreedTotal ?? c.finalAmount ?? c.holdAmount;
  // The advance has already gone to the farmer: it is neither held nor returned.
  const left = Math.max(0, c.holdAmount - (c.advanceAmount ?? 0));
  switch (c.state) {
    case 'SETTLED':
      return { state: 'paid', amount: Math.max(0, total - (c.deductionAmount ?? 0)) };
    case 'CANCELLED_REFUNDED':
      if (c.refundOwed) return { state: 'held', amount: c.refundOwed, label: t('web.contracts.moneyOwedYou', 'Owed back to you') };
      // The server's own figure for what went back; the sum is only for an older server.
      return { state: 'refunded', amount: c.refundAmount ?? left + (c.platformFee ?? 0) };
    case 'CANCELLED':
    case 'DECLINED':
    case 'EXPIRED':
      return { state: 'cancelled', amount: c.holdAmount };
    case 'OFFERED':
    case 'ACCEPTED':
      return { state: 'moving', amount: c.holdAmount, label: t('web.contracts.moneyNotHeld', 'Not held yet') };
    case 'FUNDING_FAILED':
      return { state: 'cancelled', amount: c.holdAmount, label: t('web.contracts.moneyNotTaken', 'Not taken') };
    case 'RECEIVED':
      return { state: 'moving', amount: left, label: t('web.contracts.moneyPayingOut', 'Being paid out') };
    case 'CLAIMED':
      return { state: 'held', amount: left, label: t('web.contracts.moneyHeldReview', 'Held while F2M reviews') };
    default:
      return { state: 'held', amount: left, label: t('web.contracts.moneyHeld', 'Held until you confirm') };
  }
}

/**
 * A filter chip: --fill with --label 15/500; on, --tint-wash with --tint-strong
 * text (5.48) and a ✕. It never shrinks or wraps: on phones the chips sit in
 * one row that scrolls sideways.
 */
function chipCls(on: boolean): string {
  return `relative inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-subhead transition-[background-color,scale] motion-safe:active:scale-[0.97] lg:pointer-fine:min-h-[34px] lg:pointer-fine:before:absolute lg:pointer-fine:before:inset-x-0 lg:pointer-fine:before:-inset-y-[5px] ${
    on
      ? 'bg-[var(--tint-wash)] font-semibold text-[var(--tint-strong)] hover:bg-[var(--tint-wash-pressed)]'
      : 'bg-[var(--fill)] font-medium text-[var(--label)] hover:bg-[var(--fill-strong)]'
  }`;
}

export function ContractsPage() {
  const { t, tn, code } = useT();
  const [params, setParams] = useSearchParams();
  const { data, isError, error, isFetching, refetch } = useQuery({
    queryKey: ['contracts'],
    queryFn: () => api<{ contracts: Row[] }>('/api/contracts'),
    refetchInterval: POLL.ambient,
  });
  // Tick only while a clock is on screen.
  const nextDue =
    data?.contracts
      .map(dueOf)
      .filter((d): d is number => d !== null)
      .sort((a, b) => a - b)[0] ?? null;
  const now = useNowClock(nextDue);

  const header = (summary?: string) => (
    <PageHeader
      title={t('web.contracts.title', 'Contracts')}
      summary={
        summary ??
        t('web.contracts.subtitleSee', 'Every purchase a farmer has accepted. See one to follow the money, the grading, the truck and the trace.')
      }
    />
  );

  if (!data)
    return (
      <div>
        {header()}
        <LoadGate
          isError={isError}
          error={error}
          retrying={isFetching}
          onRetry={() => void refetch()}
          label={t('web.contracts.loadLabel', 'your purchases')}
        />
      </div>
    );

  const crop = params.get('crop');
  const statusParam = params.get('status');
  const status = GROUP_ORDER.includes(statusParam as GroupKey) ? (statusParam as GroupKey) : null;
  const setFilter = (key: 'crop' | 'status', value: string | null) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  const crops = [...new Map(data.contracts.map((c) => [c.commodityCode, c.commodityName])).entries()].sort((a, b) =>
    a[1].localeCompare(b[1]),
  );
  const byCrop = crop ? data.contracts.filter((c) => c.commodityCode === crop) : data.contracts;
  const groups = GROUP_ORDER.map((key) => {
    const rows = byCrop.filter((c) => groupOf(c) === key);
    if (key === 'waiting') {
      // The nearest deadline first; then the old state order; then the newest.
      rows.sort(
        (a, b) =>
          (dueOf(a) ?? Infinity) - (dueOf(b) ?? Infinity) ||
          WAITING.indexOf(a.state) - WAITING.indexOf(b.state) ||
          b.createdAt - a.createdAt,
      );
    } else {
      rows.sort((a, b) => b.createdAt - a.createdAt);
    }
    return { key, rows };
  });
  const shown = groups.filter((g) => g.rows.length > 0 && (!status || g.key === status));
  const filtered = Boolean(crop || status);
  const waitingAll = data.contracts.filter((c) => groupOf(c) === 'waiting').length;

  /** The one line that says what this sale needs, and from whom. `mine`: it is the buyer's move. */
  const nextLine = (c: Row): { text: string; soon: boolean; mine: boolean } | null => {
    const farmer = sellerName(c.farmerName, t);
    const due = dueOf(c);
    const d = due !== null ? deadline(due, t, now, code) : null;
    const mine = isMine(c);
    const line = (text: string) => ({ text, soon: Boolean(mine && d?.soon), mine });

    switch (c.nextAction ?? (c.nextActor === undefined ? legacyAction(c.state) : null)) {
      case 'confirm_receipt':
        if (d)
          return line(
            d.past
              ? t('web.contracts.nextReceivePast', 'Confirm you received it. {line}.', { line: d.line })
              : t('web.contracts.nextReceiveDue', 'Confirm you received it. {line}. If you say nothing, it confirms itself and {farmer} is paid.', {
                  line: d.line,
                  farmer,
                }),
          );
        return line(t('web.contracts.nextReceive', 'Confirm you received it, or report a problem.'));
      case 'grade':
        return line(t('web.contracts.nextGrade', 'Add a pickup photo and check the grade.'));
      case 'regrade':
        return line(t('web.contracts.nextRegrade', '{farmer} questioned the grade. Check it again.', { farmer }));
      case 'arrange_pickup':
        return line(t('web.contracts.nextArrange', 'Book a driver to collect it, or collect it yourself.'));
      case 'retry_transport':
        return line(t('web.contracts.nextRetry', 'No driver took the job yet. Look for one again, or collect it yourself.'));
      case 'legacy_transport':
        // An older server sends no next step, so it cannot tell "book a
        // driver" from "a driver is on the way": it says both.
        return line(t('web.contracts.nextTransport', 'Book a driver, or wait for the one on the way. See the sale to know which.'));
      case 'secure_payment':
        return line(
          c.state === 'FUNDING_FAILED'
            ? t('web.contracts.nextPayFailed', 'Your payment did not go through. Open the sale to see what to do.')
            : t('web.contracts.nextPay', 'Your payment is due. See the sale for how to pay.'),
        );
      case 'finding_driver':
        return line(t('web.contracts.nextFinding', 'Finding a driver who works this road.'));
      case 'securing_transport':
        return line(t('web.contracts.nextSecuring', 'A driver took the job. Their fee is being held.'));
      case 'go_to_pickup':
        return line(t('web.contracts.nextGoPickup', 'The driver is on the way to the farm.'));
      case 'review_grade':
        // A model's REJECT waits through the farmer's window with the buyer's money held.
        if (c.finalGrade === 'REJECT')
          return line(
            d && !d.past
              ? t('web.contracts.nextRejectPendingDue', 'AI marked it Reject. Your money stays held while {farmer} may ask for an inspector. {line}.', { farmer, line: d.line })
              : t('web.contracts.nextRejectPending', 'AI marked it Reject. Your money stays held while {farmer} may ask for an inspector.', { farmer }),
          );
        return line(
          d && !d.past
            ? t('web.contracts.nextReviewGradeDue', '{farmer} can question the grade. {line}.', { farmer, line: d.line })
            : t('web.contracts.nextReviewGrade', '{farmer} can question the grade until the time runs out.', { farmer }),
        );
      case 'deliver':
        return line(t('web.contracts.nextDeliver', 'On the road to you.'));
      case 'answer_claim':
        return line(
          d && !d.past
            ? t('web.contracts.nextAnswerClaimDue', 'Waiting for {farmer} to answer your problem report. {line}.', { farmer, line: d.line })
            : t('web.contracts.nextAnswerClaim', 'Waiting for {farmer} to answer your problem report.', { farmer }),
        );
      case 'await_inspection':
        return line(t('web.contracts.nextInspection', 'An independent inspector will grade the produce.'));
      case 'review_claim':
        return line(t('web.contracts.nextReviewClaim', 'F2M is looking at your problem report and will decide.'));
      case 'paying_balance':
        return line(t('web.contracts.nextPayingBalance', 'The balance is being sent to {farmer}.', { farmer }));
      case 'answer_offer':
        return line(t('web.contracts.nextAnswerOffer', 'Waiting for {farmer} to answer your offer.', { farmer }));
      default:
        return null;
    }
  };

  const rowTitle = (c: Row) =>
    t('web.contracts.rowTitle', '{kg} kg {crop} from {farmer}', {
      kg: c.quantityKg.toLocaleString(intlLocale(code)),
      crop: cropWord(c.commodityName, code),
      farmer: sellerNameInline(c.farmerName, t),
    });

  const nextCls = (next: { soon: boolean; mine: boolean }) =>
    next.soon ? 'font-semibold text-[var(--red)]' : next.mine ? 'font-semibold text-[var(--label)]' : 'text-[var(--label-secondary)]';

  return (
    <div>
      {header(
        waitingAll > 0
          ? tn('web.contracts.summaryWaiting', waitingAll, {
              one: '{count} sale is waiting on you.',
              other: '{count} sales are waiting on you.',
            })
          : undefined,
      )}

      {data.contracts.length === 0 ? (
        <EmptyState
          icon={<Glyph name="document" />}
          title={t('web.contracts.emptyTitle', 'No purchases yet')}
          body={t(
            'web.contracts.emptyBody',
            'When a farmer accepts one of your offers, the purchase appears here with every step from payment to delivery.',
          )}
          action={
            <Link to="/market" viewTransition onClick={pushNav} className={`${btnTintedCls} inline-flex items-center`}>
              {t('web.contracts.browse', 'Browse produce')}
            </Link>
          }
        />
      ) : (
        <>
          {/* Phones: one row of chips that scrolls sideways, edge to edge, so
              the filters stay one line of quiet chrome. From 640px the two
              groups wrap on their own lines. py-1 keeps the focus ring
              inside the scroller's clip. */}
          <div className="scroll-row -mx-[var(--gutter)] mb-5 flex items-center gap-2 overflow-x-auto px-[var(--gutter)] py-1 sm:mx-0 sm:mb-6 sm:flex-col sm:items-stretch sm:gap-3 sm:overflow-visible sm:px-0">
            <div role="group" aria-label={t('web.contracts.filterStatus', 'Show')} className="flex shrink-0 gap-2 sm:flex-wrap">
              <button type="button" className={chipCls(!status)} aria-pressed={!status} onClick={() => setFilter('status', null)}>
                {t('web.contracts.filterAll', 'All')}
              </button>
              {groups
                .filter((g) => g.rows.length > 0)
                .map((g) => (
                  <button
                    key={g.key}
                    type="button"
                    className={chipCls(status === g.key)}
                    aria-pressed={status === g.key}
                    onClick={() => setFilter('status', status === g.key ? null : g.key)}
                  >
                    {groupTitle(g.key, t)}
                    <span aria-hidden="true" className="serial">
                      {g.rows.length}
                    </span>
                    <span className="sr-only">
                      {', '}
                      {tn('web.contracts.groupCount', g.rows.length, { one: '{count} sale', other: '{count} sales' })}
                    </span>
                    {status === g.key && <Glyph name="cross" strokeWidth={2.25} className="h-3 w-3" />}
                  </button>
                ))}
            </div>
            {crops.length > 1 && <span aria-hidden="true" className="h-6 w-px shrink-0 bg-[var(--separator)] sm:hidden" />}
            {crops.length > 1 && (
              <div role="group" aria-label={t('web.contracts.filterCrop', 'Crop')} className="flex shrink-0 gap-2 sm:flex-wrap">
                <button type="button" className={chipCls(!crop)} aria-pressed={!crop} onClick={() => setFilter('crop', null)}>
                  {t('web.contracts.filterAllCrops', 'All crops')}
                </button>
                {crops.map(([cropCode, name]) => (
                  <button
                    key={cropCode}
                    type="button"
                    className={chipCls(crop === cropCode)}
                    aria-pressed={crop === cropCode}
                    onClick={() => setFilter('crop', crop === cropCode ? null : cropCode)}
                  >
                    <CropMark code={cropCode} className="h-4 w-4" />
                    {name}
                    {crop === cropCode && <Glyph name="cross" strokeWidth={2.25} className="h-3 w-3" />}
                  </button>
                ))}
              </div>
            )}
          </div>

          {shown.length === 0 ? (
            <EmptyState
              compact
              icon={<Glyph name="search" />}
              title={t('web.contracts.noMatchTitle', 'Nothing here with these filters')}
              body={t('web.contracts.noMatchBody', 'Clear the filters to see every purchase.')}
              action={
                filtered ? (
                  <button type="button" className={btnTintedCls} onClick={() => setParams(new URLSearchParams(), { replace: true })}>
                    {t('web.contracts.clearFilters', 'Clear filters')}
                  </button>
                ) : undefined
              }
            />
          ) : (
            shown.map((g) => {
              const count = tn('web.contracts.groupCount', g.rows.length, { one: '{count} sale', other: '{count} sales' });
              const heading = `${groupTitle(g.key, t)} · ${count}`;
              return (
                <div key={g.key}>
                  {/* Phones read each group as inset rows: crop tile, the sale, lot
                      and date, its state, a chevron. The next step shows only
                      when it is the buyer's move; money and grade live on the
                      sale page and in the desk table. */}
                  <ListSection header={heading} className="sm:hidden">
                    {g.rows.map((c) => {
                      const next = nextLine(c);
                      const mineNext = next?.mine ? next : null;
                      const accent = cropAccent(c.commodityCode);
                      const title = rowTitle(c);
                      return (
                        <ListRow
                          key={c.id}
                          to={`/deals/${c.id}`}
                          record
                          aria-label={[`${title}, ${stateLabel(shownState(c), t)}`, mineNext?.text].filter(Boolean).join('. ')}
                          leading={
                            <RowIcon wash={accent.wash} ink={accent.ink}>
                              <CropMark code={c.commodityCode} />
                            </RowIcon>
                          }
                          title={title}
                          subtitle={
                            <>
                              <span className="block">
                                <span className="serial">{c.lotCode}</span> · {shortDate(c.createdAt, code)}
                              </span>
                              {mineNext && <span className={`mt-0.5 block ${nextCls(mineNext)}`}>{mineNext.text}</span>}
                            </>
                          }
                          trailing={<StateBadge state={shownState(c)} />}
                        />
                      );
                    })}
                  </ListSection>

                  {/* From 640px: the same group as a ledger, in a white group. */}
                  <section aria-label={heading} className="mb-8 hidden sm:block">
                    <SectionHeader as="h2">{heading}</SectionHeader>
                    <div className="certificate overflow-hidden">
                      <TableScroll minWidth={600}>
                        <table className={tableCls}>
                          <caption className="sr-only">{groupTitle(g.key, t)}</caption>
                          <thead>
                            <tr>
                              {/* Width hints keep the columns aligned from one group's table to the next. */}
                              <th scope="col" className={`${thCls} w-[36%] pl-4`}>{t('web.contracts.colSale', 'Sale')}</th>
                              <th scope="col" className={`${thCls} w-[28%]`}>{t('web.contracts.colStatus', 'Status')}</th>
                              <th scope="col" className={`${thCls} w-[22%]`}>{t('web.contracts.colMoney', 'Money')}</th>
                              <th scope="col" className={thCls}>{t('web.contracts.colGrade', 'Grade')}</th>
                              <th scope="col" className={thCls}>
                                <span className="sr-only">{t('web.contracts.colSee', 'The sale')}</span>
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {g.rows.map((c) => {
                              const money = moneyOf(c, t);
                              const next = nextLine(c);
                              const accent = cropAccent(c.commodityCode);
                              return (
                                <tr key={c.id} className="[&:last-child>*]:border-b-0">
                                  <th scope="row" className={`${tdCls} pl-4 text-left font-normal`}>
                                    <span className="flex items-center gap-3">
                                      <RowIcon wash={accent.wash} ink={accent.ink}>
                                        <CropMark code={c.commodityCode} />
                                      </RowIcon>
                                      <span className="min-w-0">
                                        <span className="block text-headline text-[var(--label)]">{rowTitle(c)}</span>
                                        <span className="block text-subhead text-[var(--label-secondary)]">
                                          <span className="serial">{c.lotCode}</span> · {shortDate(c.createdAt, code)}
                                        </span>
                                      </span>
                                    </span>
                                  </th>
                                  <td className={`${tdCls} max-w-72`}>
                                    <StateBadge state={shownState(c)} />
                                    {next && <p className={`mt-1 text-footnote ${nextCls(next)}`}>{next.text}</p>}
                                  </td>
                                  <td className={tdCls}>
                                    <MoneyState state={money.state} amount={money.amount} label={money.label} />
                                  </td>
                                  <td className={tdCls}>
                                    {c.finalGrade ? (
                                      <GradeBadge grade={c.finalGrade} />
                                    ) : (
                                      <span className="text-footnote text-[var(--label-secondary)]">
                                        {/* Not "Not yet graded": that phrase is kept for a farmer who declared no grade. */}
                                        {t('web.contracts.notChecked', 'Not checked yet')}
                                      </span>
                                    )}
                                  </td>
                                  <td className={`${tdCls} pr-4 text-right`}>
                                    <Link
                                      className={`${quietBtnCls} gap-1 whitespace-nowrap`}
                                      viewTransition
                                      onClick={pushNav}
                                      to={`/deals/${c.id}`}
                                    >
                                      {t('web.contracts.open', 'See the sale')}
                                      <span className="sr-only">
                                        {t('web.contracts.openSr', ': {kg} kg {crop}, lot {lot}', {
                                          kg: c.quantityKg.toLocaleString(intlLocale(code)),
                                          crop: cropWord(c.commodityName, code),
                                          lot: c.lotCode,
                                        })}
                                      </span>
                                      <Glyph name="chevronRight" strokeWidth={2} className="h-3.5 w-3.5" />
                                    </Link>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </TableScroll>
                    </div>
                  </section>
                </div>
              );
            })
          )}
        </>
      )}
    </div>
  );
}

/** An older server's rows carry no next step: the state alone says roughly what is next. */
function legacyAction(state: string): string | null {
  if (state === 'DELIVERED') return 'confirm_receipt';
  if (state === 'PICKUP_CONFIRMED') return 'grade';
  if (state === 'DISPUTED') return 'regrade';
  if (state === 'FUNDS_HELD') return 'legacy_transport';
  if (state === 'ACCEPTED' || state === 'FUNDING_FAILED') return 'secure_payment';
  return null;
}
