import { addInspector, assignInspection, config, DomainError, getContract, openInspection, submitInspection, type Contract, type InspectionBand } from '@ftm/core';
import { DEMO_PHONE_PREFIX } from './world';

/**
 * The simulated inspector (demo mode, docs/DEMO.md). Every dispute books an independent inspector
 * whose grade is final (the owner's rule, 2027-01-01, D-070), but on stage nobody can be sent to a
 * farm. So the presenter gives the finding for a made-up inspector, and the order moves on through
 * the same steps a real report takes (assign, report, grade, money). The band is the presenter's
 * choice, a person's, never a model's. Simulated money only, like every presenter control.
 */

/** The made-up inspector: a number in the demo range (0900, no farmer's, buyer's, driver's or guest's block). */
export const DEMO_INSPECTOR = {
  authUserId: 'demo-inspector',
  name: 'Demo Inspector',
  phone: `${DEMO_PHONE_PREFIX}0900`,
  regionCode: 'GREATER_ACCRA',
  credentials: 'Simulated for the demo: the presenter gives the finding',
};

const OBSERVATIONS = 'Simulated inspection for the demo. The presenter chose this grade.';

/** The presenter, as the made-up inspector, reports `gradeBand` on the order's open inspection. */
export async function presenterInspects(contractId: string, gradeBand: InspectionBand): Promise<{ appliedAsGrade: boolean; contract: Contract }> {
  if (config.PAYMENT_PROVIDER !== 'mock') throw new DomainError('Not found', 'NOT_FOUND', 404);
  await getContract(contractId); // 404 when unknown
  const open = await openInspection(contractId);
  if (!open) throw new DomainError('No inspector has been asked for on this order', 'NO_INSPECTION', 409);
  const inspector = await addInspector({ ...DEMO_INSPECTOR, reviewer: 'presenter' });
  if (open.status !== 'assigned' || open.inspectorId !== inspector.id) await assignInspection(open.id, inspector.id);
  const done = await submitInspection(open.id, inspector, { gradeBand, observations: OBSERVATIONS });
  return { appliedAsGrade: done.appliedAsGrade, contract: await getContract(contractId) };
}
