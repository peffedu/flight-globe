import { describe, expect, it } from 'vitest';
import { normalizeTravelerName, splitTravelerName } from './names';

describe('normalizeTravelerName', () => {
  it('normalize_last_first_order', () => {
    expect(normalizeTravelerName('PEFFERS/RYAN')).toBe('ryan peffers');
    expect(normalizeTravelerName('DOE/JANE MARIE')).toBe('jane marie doe');
    expect(normalizeTravelerName('  doe / jane  ')).toBe('jane doe');
  });

  it('normalize_strips_honorific_and_diacritics', () => {
    expect(normalizeTravelerName('PEFFERS/RYAN MR')).toBe('ryan peffers');
    expect(normalizeTravelerName('Ryan Peffers')).toBe('ryan peffers');
    expect(normalizeTravelerName('José Núñez')).toBe('jose nunez');
    expect(normalizeTravelerName("Dr. Sam O'Neil")).toBe("sam o'neil");
    expect(normalizeTravelerName('Mrs. Ana-Lucía Pérez')).toBe('ana-lucia perez');
    expect(normalizeTravelerName('SMITH/JOHN MSTR')).toBe('john smith');
    expect(normalizeTravelerName('Prof Mx Sir Kim')).toBe('kim');
  });

  it('normalize_punctuation_and_spaces', () => {
    expect(normalizeTravelerName('Sam  O’Neil,  Jr.')).toBe("sam o'neil jr");
    expect(normalizeTravelerName('-Ann-')).toBe('ann');
    expect(normalizeTravelerName('')).toBe('');
    expect(normalizeTravelerName('Mr.')).toBe('');
  });
});

describe('splitTravelerName', () => {
  it('split_single_token_has_no_surname', () => {
    expect(splitTravelerName('Ryan')).toEqual({ tokens: ['ryan'], surname: null, given: ['ryan'] });
    expect(splitTravelerName('MR')).toEqual({ tokens: [], surname: null, given: [] });
  });

  it('split_last_token_is_surname', () => {
    const expected = {
      tokens: ['ryan', 'james', 'peffers'],
      surname: 'peffers',
      given: ['ryan', 'james'],
    };
    expect(splitTravelerName('PEFFERS/RYAN JAMES MR')).toEqual(expected);
    expect(splitTravelerName('Ryan James Peffers')).toEqual(expected);
  });
});
