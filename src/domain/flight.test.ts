import { describe, expect, it } from 'vitest';
import {
  BookingRefSchema,
  EVIDENCE_KINDS,
  EXTRACTABLE_KINDS,
  isParseReason,
  MESSAGE_KINDS,
  PARSE_REASONS,
  RefundInfoSchema,
} from './flight';

describe('flight lists', () => {
  it('parse_reasons_cover_t7_a16_codes', () => {
    const required = [
      // T7 (A16)
      'gmail_not_found',
      'fetch_failed',
      'duplicate_message_id',
      'duplicate_content',
      'no_text',
      'attachment_only',
      // T6 via T8 (A16)
      'llm_refusal',
      'llm_invalid_output',
      'llm_output_truncated',
      'llm_context_too_long',
      'llm_provider_error',
      // T15
      'user_marked',
      'gmail_auth_expired',
    ];
    for (const code of required) expect(PARSE_REASONS).toContain(code);
    expect(new Set(PARSE_REASONS).size).toBe(PARSE_REASONS.length);
    expect(isParseReason('no_text')).toBe(true);
    expect(isParseReason('nope')).toBe(false);
    expect(isParseReason(3)).toBe(false);
  });

  it('kind_lists_are_consistent', () => {
    expect(MESSAGE_KINDS).toEqual([...EVIDENCE_KINDS, 'not_flight', 'unknown']);
    expect(EXTRACTABLE_KINDS).toEqual(EVIDENCE_KINDS.filter((k) => k !== 'manual' && k !== 'csv'));
  });
});

describe('jsonb schemas', () => {
  it('booking_ref_schema', () => {
    expect(BookingRefSchema.parse({ kind: 'ota', value: 'QZ4417', carrier: 'Expedia' })).toEqual({
      kind: 'ota',
      value: 'QZ4417',
      carrier: 'Expedia',
    });
    expect(() => BookingRefSchema.parse({ kind: 'pnr', value: 'X' })).toThrow();
  });

  it('refund_info_schema', () => {
    const r = {
      cash: [{ amountMinor: 12345, currency: 'USD' }],
      pointsRedeposited: { amount: null, program: 'SkyMiles' },
      requestedOn: '2026-01-02',
      fullTicket: true,
    };
    expect(RefundInfoSchema.parse(r)).toEqual(r);
    expect(() => RefundInfoSchema.parse({ ...r, requestedOn: 'Jan 2' })).toThrow();
    expect(() =>
      RefundInfoSchema.parse({ cash: [{ amountMinor: 1, currency: 'usd' }], fullTicket: false }),
    ).toThrow();
  });
});
