import { answerInvite, DomainError, leaveGroup, listGroupsForFarmer, t, type GroupSummary, type I18nText } from '@ftm/core';
import type { UssdCtx, UssdScreen } from '../machine';
import { invalid, listLines, pageKeys, paginate, parseSelection, shortName } from './common';

/**
 * My groups (docs/specs/groups.md): a farmer on a basic phone says yes or no to
 * joining, and can leave. Running a group is done on the website.
 */

/** Groups on one screen: a name can run to 60 letters. */
const PER_PAGE = 3;

async function chosen(ctx: UssdCtx): Promise<GroupSummary | undefined> {
  return ctx.farmer ? (await listGroupsForFarmer(ctx.farmer.id)).find((g) => g.id === ctx.data.groupId) : undefined;
}

const who = (g: GroupSummary) => ({ name: shortName(g.name), rep: shortName(g.representative.name), phone: g.representative.phone });

export const groupsList: UssdScreen = {
  key: 'groups_list',
  render: async (ctx) => {
    const groups = ctx.farmer ? await listGroupsForFarmer(ctx.farmer.id) : [];
    ctx.data.groupIds = groups.map((g) => g.id);
    if (groups.length === 0) return [{ key: 'ussd.groups.none' }, { key: 'ussd.common.back' }];
    const { pageItems, hasMore, page } = paginate(groups, (ctx.data.groupsPage as number) ?? 0, PER_PAGE);
    ctx.data.groupsPage = page;
    return [
      { key: 'ussd.groups.title' },
      ...listLines(
        pageItems.map((g) => (g.status === 'invited' ? t(ctx.locale, 'ussd.groups.itemInvited', { name: shortName(g.name) }) : shortName(g.name))),
        { hasMore },
      ),
    ];
  },
  handleInput: (input, ctx) => {
    const ids = (ctx.data.groupIds as string[]) ?? [];
    const { pageItems, hasMore, start } = paginate(ids, (ctx.data.groupsPage as number) ?? 0, PER_PAGE);
    const turn = pageKeys(input, ctx, 'groupsPage', hasMore);
    if (turn === 'leave') return { next: 'home' };
    if (turn) return { next: 'groups_list' };
    const idx = parseSelection(input, pageItems.length, start);
    if (idx === null) return invalid();
    ctx.data.groupId = ids[idx];
    return { next: 'group_detail' };
  },
};

export const groupDetail: UssdScreen = {
  key: 'group_detail',
  render: async (ctx): Promise<I18nText[]> => {
    const g = await chosen(ctx);
    if (!g) return [{ key: 'ussd.group.gone' }, { key: 'ussd.common.back' }];
    if (g.status === 'invited') {
      return [{ key: 'ussd.group.invite', params: who(g) }, { key: 'ussd.group.join' }, { key: 'ussd.group.decline' }, { key: 'ussd.common.back' }];
    }
    if (g.role === 'representative') return [{ key: 'ussd.group.represent', params: who(g) }, { key: 'ussd.common.back' }];
    return [{ key: 'ussd.group.member', params: who(g) }, { key: 'ussd.group.leave' }, { key: 'ussd.common.back' }];
  },
  handleInput: async (input, ctx) => {
    if (input === '0') return { next: 'groups_list' };
    const g = await chosen(ctx);
    if (!g || !ctx.farmer) return invalid();
    if (g.status === 'invited' && (input === '1' || input === '2')) {
      try {
        await answerInvite(g.id, ctx.farmer.id, input === '1', 'ussd');
      } catch (err) {
        if (err instanceof DomainError && err.code === 'NO_INVITATION') return { end: [{ key: 'ussd.group.gone' }] };
        throw err;
      }
      return { end: [{ key: input === '1' ? 'ussd.group.joined' : 'ussd.group.declined', params: who(g) }] };
    }
    if (g.status === 'active' && g.role === 'member' && input === '1') return { next: 'group_leave_confirm' };
    return invalid();
  },
};

export const groupLeaveConfirm: UssdScreen = {
  key: 'group_leave_confirm',
  render: async (ctx): Promise<I18nText[]> => {
    const g = await chosen(ctx);
    if (!g) return [{ key: 'ussd.group.gone' }, { key: 'ussd.common.back' }];
    return [{ key: 'ussd.group.leaveConfirm', params: who(g) }, { key: 'ussd.common.confirm' }, { key: 'ussd.common.cancel' }];
  },
  handleInput: async (input, ctx) => {
    if (input === '2' || input === '0') return { next: 'group_detail' };
    const g = await chosen(ctx);
    if (input !== '1' || !g || !ctx.farmer) return invalid();
    await leaveGroup(g.id, ctx.farmer.id);
    return { end: [{ key: 'ussd.group.left', params: who(g) }] };
  },
};
