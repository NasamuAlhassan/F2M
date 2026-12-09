import { englishKeys } from '../i18n/index';
import { isFixedLine } from '../providers/tts/prompt';

/**
 * What goes on a language's recording sheet: every fixed line a call says, and every crop, unit and
 * region name. The names are what the machine translations most often get wrong, and what a menu
 * reads out, so a speaker has to see them. The lines a caller hears most come first, so a speaker
 * who stops halfway has done the useful half.
 */
const ORDER = ['voice.common.', 'commodity.', 'unit.', 'voice.join.', 'region.', 'voice.line.', 'voice.short.', 'voice.listing.', 'voice.offer.', 'voice.bid.', 'voice.grade.'];
const NAMES = /^(commodity|unit|region)\./;

const rank = (key: string) => {
  const i = ORDER.findIndex((p) => key.startsWith(p));
  return i < 0 ? ORDER.length : i;
};

export const sheetKeys = (): string[] =>
  englishKeys()
    .filter((k) => (k.startsWith('voice.') || NAMES.test(k)) && isFixedLine(k))
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
