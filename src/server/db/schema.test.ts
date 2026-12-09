import { isPgEnum } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import * as flight from '@/domain/flight';
import * as enums from './enums';
import * as schema from './schema';

/** Each pgEnum and the `as const` list it must be built from. */
const EXPECTED: Record<string, readonly string[]> = {
  flight_status: flight.FLIGHT_STATUSES,
  payment_type: flight.PAYMENT_TYPES,
  cash_scope: flight.CASH_SCOPES,
  evidence_kind: flight.EVIDENCE_KINDS,
  message_kind: flight.MESSAGE_KINDS,
  parse_status: flight.PARSE_STATUSES,
  on_board: flight.ON_BOARD,
  traveler_name_source: enums.TRAVELER_NAME_SOURCES,
  llm_provider: enums.LLM_PROVIDERS,
  llm_credential_status: enums.LLM_CREDENTIAL_STATUSES,
  source_provider: enums.SOURCE_PROVIDERS,
  email_source_status: enums.EMAIL_SOURCE_STATUSES,
  scan_trigger: enums.SCAN_TRIGGERS,
  scan_scope: enums.SCAN_SCOPES,
  scan_status: enums.SCAN_STATUSES,
  kind_source: enums.KIND_SOURCES,
  review_state: enums.REVIEW_STATES,
  text_origin: enums.TEXT_ORIGINS,
  conflict_resolution: enums.CONFLICT_RESOLUTIONS,
  llm_operation: enums.LLM_OPERATIONS,
  problem_report_status: enums.PROBLEM_REPORT_STATUSES,
  beta_invite_status: enums.BETA_INVITE_STATUSES,
};

describe('schema enums', () => {
  it('flight_lists_match_pg_enums', () => {
    const pgEnums = Object.values(schema as Record<string, unknown>).filter(isPgEnum);
    expect(pgEnums.map((e) => e.enumName).sort()).toEqual(Object.keys(EXPECTED).sort());
    for (const e of pgEnums) {
      expect(e.enumValues, e.enumName).toEqual(EXPECTED[e.enumName]);
    }
  });

  it('active_scan_statuses_are_scan_statuses', () => {
    for (const s of enums.ACTIVE_SCAN_STATUSES) expect(enums.SCAN_STATUSES).toContain(s);
  });
});
