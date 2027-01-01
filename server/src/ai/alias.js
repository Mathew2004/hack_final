/**
 * Replace private values with aliases before text leaves the server (V3 §6). The map lives only in
 * the object returned here, so it is gone when the call ends.
 *
 * @typedef {'LINK' | 'EMAIL' | 'TRANSFER' | 'ACCOUNT' | 'ID' | 'PHONE' | 'DATE' | 'TIME' | 'AMOUNT' | 'NAME'} AliasType
 */

const MULTIPLIERS = /** @type {const} */ ([
  [/^(?:k|thousand|hajar|hazar|hajr|হাজার)/iu, 1000n],
  [/^(?:lakh|lac|lak|lakhs|লাখ|লক্ষ)/iu, 100000n],
  [/^(?:koti|crore|কোটি)/iu, 10000000n],
]);
const UNIT = '(?:k\\b|thousand|hajar|hazar|hajr|হাজার|lakhs?|lac|lak|লাখ|লক্ষ|koti|crore|কোটি)';
const MONEY = '(?:tk|taka|bdt|টাকা|৳)';

/** Order matters: an account ID also looks like a number. @type {[AliasType, RegExp][]} */
const PATTERNS = [
  ['LINK', /\b(?:https?:\/\/|www\.)\S+/giu],
  ['EMAIL', /[\w.+-]+@[\w-]+\.[\w.-]+/gu],
  ['TRANSFER', /\btx[\s-]?\d{4,}\b/giu],
  ['ACCOUNT', /\b(?:bc|dw|nb|oh|sk)[\s-]?\d{3,}\b/giu],
  ['ID', /\b(?:msg|gd|st|ap|fz|nid|c|f|k|a|r)[\s-]?\d{2,}\b/giu],
  ['PHONE', /(?<!\d)(?:\+?88)?0?1[3-9\dx][\dx]{2}[\s-]?[\dx]{3,6}[\s-]?\d{0,4}(?![\dx])/giu],
  ['DATE', /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b/gu],
  ['TIME', /\b\d{1,2}[:.]\d{2}(?:\s?[ap]\.?m\b)?/giu],
  ['AMOUNT', new RegExp(`\\d[\\d,]*(?:\\.\\d+)?\\s*${UNIT}|\\d[\\d,]*(?=\\s*(?:/-|${MONEY}))|\\d{1,3}(?:,\\d{2,3})+|\\d{3,}`, 'giu')],
];

/** Bengali digits become ordinary ones, so one pattern reads both scripts. @param {string} text */
export const plainDigits = (text) => text.replace(/[০-৯]/gu, (digit) => String(digit.charCodeAt(0) - 0x09e6));

/** Whole taka from "85,000", "85 hajar" or "1.5 lakh". Never a float. @param {string} text */
export function readAmount(text) {
  const [, whole, part = '', rest] = /^(\d[\d,]*)(?:\.(\d+))?\s*(.*)$/su.exec(plainDigits(text).trim()) ?? [];
  if (!whole) return null;
  const unit = MULTIPLIERS.find(([pattern]) => pattern.test(rest))?.[1] ?? 1n;
  const scale = 10n ** BigInt(part.length);
  return (BigInt(whole.replaceAll(',', '') + part) * unit) / scale;
}

/** @param {{ names?: string[] }} [options] names from bank records that this text may contain */
export function createAliaser({ names = [] } = {}) {
  /** @type {Map<string, { type: AliasType, value: string }>} */
  const issued = new Map();
  /** @type {Map<string, string>} */
  const byValue = new Map();
  /** @type {Map<AliasType, number>} */
  const counts = new Map();
  const parts = [...new Set(names.flatMap((name) => [name, ...name.split(/\s+/u)]))]
    .filter((part) => part.length >= 3).sort((a, b) => b.length - a.length);

  /** @param {AliasType} type @param {string} raw */
  function alias(type, raw) {
    const value = normal(type, raw);
    const key = `${type}:${value}`;
    let name = byValue.get(key);
    if (!name) {
      counts.set(type, (counts.get(type) ?? 0) + 1);
      name = `[${type}_${counts.get(type)}]`;
      byValue.set(key, name);
      issued.set(name, { type, value });
    }
    return name;
  }

  return {
    /** @param {string} text @param {AliasType[]} [only] hide just these. Public bank papers keep their dates and prices */
    hide(text, only) {
      // Text that already looks like an alias could be mistaken for one of ours.
      let result = plainDigits(text).replaceAll('[', '(').replaceAll(']', ')');
      for (const part of parts) {
        const escaped = part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
        result = result.replace(new RegExp(`(?<![\\p{L}\\p{M}\\[])${escaped}(?![\\p{L}\\p{M}_])`, 'giu'), () => alias('NAME', part));
      }
      for (const [type, pattern] of PATTERNS) {
        if (only && !only.includes(type)) continue;
        // Skip what is already inside an alias.
        result = result.split(/(\[[A-Z]+_\d+\])/u).map((piece, i) =>
          (i % 2 ? piece : piece.replace(pattern, (found) => alias(type, found)))).join('');
      }
      return result;
    },
    /** The value behind an alias that we issued, or undefined. @param {string | null} name @param {AliasType} [type] */
    value(name, type) {
      // A model sometimes drops the brackets. It is still a name that we issued.
      const known = name === null ? undefined : issued.get(name) ?? issued.get(`[${name}]`);
      return known && (!type || known.type === type) ? known.value : undefined;
    },
    /** All values of one type, in the order they appear. @param {AliasType} type */
    all: (type) => [...issued.values()].filter((item) => item.type === type).map((item) => item.value),
    /** Put the values back. Fails on an alias that we never issued. @param {string} text */
    show(text) {
      return text.replace(/\[[A-Z]+_\d+\]/gu, (name) => {
        const known = issued.get(name);
        if (!known) throw new Error('UNKNOWN_ALIAS');
        return known.value;
      });
    },
  };
}
/** @typedef {ReturnType<typeof createAliaser>} Aliaser */

/** @param {AliasType} type @param {string} raw */
function normal(type, raw) {
  if (type === 'AMOUNT') return String(readAmount(raw) ?? raw);
  if (type === 'TRANSFER' || type === 'ACCOUNT' || type === 'ID') {
    return raw.toUpperCase().replace(/^([A-Z]+)[\s-]?/u, '$1-');
  }
  return raw;
}
