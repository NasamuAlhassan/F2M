import {
  advanceFor,
  agreeGrading,
  orderTotal,
  disputeGrading,
  formatGhs,
  getCommodityById,
  getContract,
  getFarmerByPhone,
  finishedGradings,
  graderOf,
  t,
  type I18nText,
} from '@ftm/core';
import type { IvrCtx, IvrFlow, IvrResult } from '../machine';
import { again } from './common';

async function gradeGuard(ctx: IvrCtx): Promise<I18nText[] | null> {
  const contract = ctx.call.contractId ? await getContract(ctx.call.contractId) : null;
  // Phase 3: an order with no transport job is already DELIVERED once graded; the grade is still hers to hear.
  if (!contract || !['GRADED', 'DELIVERED'].includes(contract.state) || !contract.finalGrade) return [{ key: 'voice.common.gone' }];
  return null;
}

async function gradeSay(ctx: IvrCtx): Promise<I18nText[]> {
  const contract = await getContract(ctx.call.contractId!);
  const commodity = getCommodityById(contract.commodityId);
  const grading = (await finishedGradings(contract.id))[0];
  const reasons = grading?.reasons ? (JSON.parse(grading.reasons) as Array<{ observation: string }>) : [];
  // A stand-in's "reason" is rubric text, not something seen in the photos: she hears that it is a
  // stand-in grade and that an inspector can check it, and no reason.
  const standin = grading ? graderOf(grading)?.kind === 'standin' : false;
  return [
    {
      key: standin ? 'voice.grade.introStandin' : 'voice.grade.intro',
      params: {
        commodity: t(ctx.locale, commodity.nameKey),
        band: t(ctx.locale, `band.${contract.finalGrade}`),
        advance: formatGhs(advanceFor(contract)),
        rest: formatGhs(orderTotal(contract) - advanceFor(contract)),
        // The whole sum, for the translations still worded around one figure (see ussd/screens/lots.ts).
        amount: formatGhs(orderTotal(contract)),
        reason: standin ? '' : (reasons[0]?.observation ?? ''),
      },
    },
    { key: contract.state === 'GRADED' && grading?.provider !== 'inspector' ? 'voice.grade.menu' : 'voice.grade.menuNoDispute' },
  ];
}

async function gradeDigits(digits: string, ctx: IvrCtx): Promise<IvrResult> {
  const contractId = ctx.call.contractId;
  const farmer = await getFarmerByPhone(ctx.call.phone);
  if (!contractId || !farmer) return { end: [{ key: 'voice.common.goodbye' }], outcome: { result: 'no_context' } };
  const contract = await getContract(contractId);
  if (!['GRADED', 'DELIVERED'].includes(contract.state)) return { end: [{ key: 'voice.common.gone' }], outcome: { result: 'gone' } };

  if (digits === '1') {
    await agreeGrading(contractId, farmer.id);
    return {
      end: [{ key: 'voice.grade.agreed', params: { amount: formatGhs(advanceFor(contract)) } }],
      outcome: { result: 'agreed' },
    };
  }
  if (digits === '2' && contract.state === 'GRADED' && (await finishedGradings(contractId))[0]?.provider !== 'inspector') {
    await disputeGrading(contractId, farmer.id);
    return { end: [{ key: 'voice.grade.disputed' }], outcome: { result: 'disputed' } };
  }
  return again('grade_main');
}

export const gradeFlow: IvrFlow = {
  entry: 'grade_main',
  nodes: [{ key: 'grade_main', guard: gradeGuard, say: gradeSay, onDigits: gradeDigits }],
};
