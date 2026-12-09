import buyer from './catalog/buyer.json' with { type: 'json' };
import perishable from './catalog/perishable.json' with { type: 'json' };
import postharvest from './catalog/postharvest.json' with { type: 'json' };
import price from './catalog/price.json' with { type: 'json' };
import quality from './catalog/quality.json' with { type: 'json' };
import season from './catalog/season.json' with { type: 'json' };
import { catalogFileSchema, type AdviceRule } from './rules';

/**
 * Every rule ships in `advice/catalog/*.json`, one file per group, reviewable in git. They are checked against
 * the schema when this module loads, so a malformed rule stops the server at start rather than reaching a farmer.
 *
 * All twelve share `expiresOn` 2027-06-30. That date is a judgment, not a research finding: no Ghanaian reviewer has
 * seen these rules, so a short life (about six months) forces the sources to be read again before the prototype meets
 * real users. The research note suggests 12 months for storage text and 3 for seasonal text once a reviewer signs.
 * An expired rule is dropped by the engine; the catalogue test fails on that day as a reminder.
 */
const FILES: Record<string, unknown> = { buyer, perishable, postharvest, price, quality, season };

export const ADVICE_RULES: readonly AdviceRule[] = Object.entries(FILES).flatMap(([name, file]) => {
  const parsed = catalogFileSchema.safeParse(file);
  if (!parsed.success) throw new Error(`advice catalogue ${name}.json is not valid: ${parsed.error.message}`);
  return parsed.data;
});

export const getAdviceRule = (id: string): AdviceRule | undefined => ADVICE_RULES.find((r) => r.id === id);
