/**
 * Traveler / passenger name normalization (A13). T2 owns; T5 fills
 * `user_traveler_names.name_normalized` with `normalizeTravelerName`, T9 matches on
 * `splitTravelerName`. Nobody redefines these.
 */

/** Honorific tokens dropped wherever they appear (with or without a trailing dot). */
export const HONORIFICS: ReadonlySet<string> = new Set([
  'mr',
  'mrs',
  'ms',
  'miss',
  'mstr',
  'mx',
  'dr',
  'prof',
  'sir',
]);

/**
 * "PEFFERS/RYAN MR" and "Ryan Peffers" -> "ryan peffers"; "José Núñez" -> "jose nunez";
 * "Dr. Sam O'Neil" -> "sam o'neil".
 *
 * Steps: NFKD + strip combining marks, lowercase, `LAST/FIRST MIDDLE` reordered to
 * `first middle last`, punctuation dropped except hyphen and apostrophe, honorific tokens
 * dropped, spaces collapsed.
 */
export function normalizeTravelerName(raw: string): string {
  let s = raw
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[‘’ʼ`]/g, "'");

  const slash = s.indexOf('/');
  if (slash !== -1) {
    const last = s.slice(0, slash);
    const rest = s.slice(slash + 1).replace(/\//g, ' ');
    s = `${rest} ${last}`;
  }

  return s
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/^['-]+|['-]+$/g, ''))
    .filter((t) => t !== '' && !HONORIFICS.has(t))
    .join(' ');
}

export interface SplitName {
  tokens: string[];
  /** Last token; null for a single-token name such as "Ryan". */
  surname: string | null;
  given: string[];
}

export function splitTravelerName(raw: string): SplitName {
  const normalized = normalizeTravelerName(raw);
  const tokens = normalized === '' ? [] : normalized.split(' ');
  if (tokens.length < 2) return { tokens, surname: null, given: tokens };
  return { tokens, surname: tokens[tokens.length - 1] ?? null, given: tokens.slice(0, -1) };
}
