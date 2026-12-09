import { describe, expect, it } from 'vitest';
import { assertNever } from './assert';

type Status = 'taken' | 'upcoming';
const label = (s: Status): string => {
  switch (s) {
    case 'taken':
      return 'Taken';
    case 'upcoming':
      return 'Upcoming';
    default:
      return assertNever(s);
  }
};

describe('assertNever', () => {
  it('exhaustive_switch_returns_labels', () => {
    expect(label('taken')).toBe('Taken');
    expect(label('upcoming')).toBe('Upcoming');
  });

  it('throws_with_value_when_reached', () => {
    expect(() => assertNever('oops' as never)).toThrow('Unexpected value: "oops"');
    expect(() => assertNever(1 as never, 'Bad status')).toThrow('Bad status: 1');
  });
});
