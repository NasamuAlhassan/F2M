/**
 * True only inside `npm run sim`. Never on a real deployment, even if the variable is set
 * there by mistake: the sign-in page would become a list of people that does not exist.
 * Lives in core (domain/practice.ts), which also decides when practice prices may count.
 */
export { simMode } from '@ftm/core';
