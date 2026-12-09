/**
 * Core Flight Globe domain types (T2 owns; CONTEXT.md + DECISIONS.md D1-D4, D7, D10, A16).
 *
 * Every enum is an `as const` list here; Postgres enums in `src/server/db/schema.ts` are built
 * from these lists, never re-typed. Pure module: no IO, no Node built-ins.
 */
import { z } from 'zod';

export const FLIGHT_STATUSES = ['taken', 'upcoming', 'cancelled'] as const; // D7: stored status only
export const PAYMENT_TYPES = ['cash', 'award', 'ecredit', 'cash_award', 'unknown'] as const;
export const CASH_SCOPES = ['per_ticket', 'total', 'one_passenger'] as const; // D2
export const EVIDENCE_KINDS = [
  'receipt',
  'award_receipt',
  'checkin',
  'schedule_change',
  'cancellation',
  'refund',
  'itinerary',
  'manual',
  'csv', // D7/D9 provenance of CSV imports
] as const;
export const MESSAGE_KINDS = [...EVIDENCE_KINDS, 'not_flight', 'unknown'] as const; // D3
/** EVIDENCE_KINDS minus manual/csv: what an extractor can produce (T7/T8). */
export const EXTRACTABLE_KINDS = [
  'receipt',
  'award_receipt',
  'checkin',
  'schedule_change',
  'cancellation',
  'refund',
  'itinerary',
] as const;
/** D4: the only parse status list. */
export const PARSE_STATUSES = [
  'pending',
  'extracted',
  'not_flight',
  'needs_review',
  'failed_fetch',
  'failed_validation',
  'failed_llm',
  'skipped_budget',
  'skipped_duplicate',
  'user_irrelevant',
] as const;
export const ON_BOARD = ['yes', 'no', 'unknown'] as const; // O2
export const BOOKING_REF_KINDS = ['airline_pnr', 'ota', 'ticket', 'ecredit'] as const; // D2
/** A16: the only parse_reason list (`source_messages.parse_reason` is text validated against it). */
export const PARSE_REASONS = [
  // T7
  'gmail_not_found',
  'fetch_failed',
  'duplicate_message_id',
  'duplicate_content',
  'no_text',
  'attachment_only',
  // T6 via T8
  'llm_refusal',
  'llm_invalid_output',
  'llm_output_truncated',
  'llm_context_too_long',
  'llm_provider_error',
  // T8
  'no_rule_match',
  'llm_low_confidence',
  'zod_parse',
  'unknown_iata',
  'bad_duration',
  'missing_confirmation',
  'no_legs',
  'low_confidence',
  'critical_field_missing',
  'budget_exhausted',
  'hard_cap_truncated',
  // T15
  'user_marked',
  'gmail_auth_expired',
] as const;

export type FlightStatus = (typeof FLIGHT_STATUSES)[number];
export type PaymentType = (typeof PAYMENT_TYPES)[number];
export type CashScope = (typeof CASH_SCOPES)[number];
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];
export type ExtractableKind = (typeof EXTRACTABLE_KINDS)[number];
export type MessageKind = (typeof MESSAGE_KINDS)[number];
export type ParseStatus = (typeof PARSE_STATUSES)[number];
export type ParseReason = (typeof PARSE_REASONS)[number];
export type UserOnBoard = (typeof ON_BOARD)[number];
export type BookingRefKind = (typeof BOOKING_REF_KINDS)[number];

/** Type guard for codes read back from `parse_reason` text columns. */
export function isParseReason(value: unknown): value is ParseReason {
  return typeof value === 'string' && (PARSE_REASONS as readonly string[]).includes(value);
}

export type IATA = string;
/** D10: fares in minor units of an ISO 4217 currency. */
export interface Money {
  amountMinor: number;
  currency: string;
}
/** D2: amount is null when only non-numeric text is known (see Booking.pointsNote). */
export interface Points {
  amount: number | null;
  program: string;
  perPassenger?: number;
}
export interface BookingRef {
  kind: BookingRefKind;
  value: string;
  carrier?: string;
}
/** Shape from T8. */
export interface RefundInfo {
  cash?: Money[];
  ecreditIssued?: Money;
  pointsRedeposited?: { amount: number | null; program: string };
  requestedOn?: string;
  issuedOn?: string;
  passengerName?: string;
  fullTicket: boolean;
}
export interface Provenance {
  sourceMessageId: string;
  kind: EvidenceKind;
  observedAt: string;
  tier?: number;
  fields?: string[];
}
export interface FlightLeg {
  id: string;
  bookingId: string;
  flightNumber: string;
  marketingCarrier: string;
  operatingCarrier?: string;
  /** Per-leg CSV `airline` (D1). */
  airlineLabel: string | null;
  origin: IATA;
  destination: IATA;
  /** "YYYY-MM-DDTHH:mm" in origin local time; 12:00 when departTimeKnown=false. */
  departLocal: string;
  departTimeKnown: boolean;
  /** "YYYY-MM-DDTHH:mm" in destination local time; resolves +N and -N day offsets (D1). */
  arriveLocal?: string;
  cabin?: string;
  fareClass?: string;
  seats?: string[];
  status: FlightStatus;
  cancelledOn?: string;
  passengerCount?: number;
  /** Full names as printed (O2). */
  passengerNames?: string[];
  /** Computed by T9. */
  userOnBoard: UserOnBoard;
  notes?: string;
  provenance: Provenance[];
  /** Per-field manual lock (T9/T13). */
  userEdited: boolean;
  editedFields: string[];
  /** Tombstone (D6). */
  deletedAt: string | null;
}
export interface Booking {
  id: string;
  userId: string;
  confirmation: string;
  confirmationScope: string;
  bookedVia: string;
  bookedOn?: string;
  bookedOnBefore?: string;
  payment: PaymentType;
  cash?: Money;
  cashScope?: CashScope;
  cashPassengerName?: string;
  points?: Points;
  /** Non-numeric miles text (D2), e.g. "about 40k". */
  pointsNote?: string;
  refs: BookingRef[];
  refund?: RefundInfo;
  replacedByBookingId?: string;
  notes?: string;
  userEdited: boolean;
  editedFields: string[];
  deletedAt: string | null;
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');
export const MoneySchema = z.object({
  amountMinor: z.number().int(),
  currency: z.string().regex(/^[A-Z]{3}$/, 'expected ISO 4217 code'),
}) satisfies z.ZodType<Money>;
export const BookingRefSchema = z.object({
  kind: z.enum(BOOKING_REF_KINDS),
  value: z.string().min(1),
  carrier: z.string().min(1).exactOptional(),
}) satisfies z.ZodType<BookingRef>;
export const RefundInfoSchema = z.object({
  cash: z.array(MoneySchema).exactOptional(),
  ecreditIssued: MoneySchema.exactOptional(),
  pointsRedeposited: z
    .object({ amount: z.number().int().nullable(), program: z.string().min(1) })
    .exactOptional(),
  requestedOn: isoDate.exactOptional(),
  issuedOn: isoDate.exactOptional(),
  passengerName: z.string().min(1).exactOptional(),
  fullTicket: z.boolean(),
}) satisfies z.ZodType<RefundInfo>;
