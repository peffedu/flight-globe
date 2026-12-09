import 'server-only';

/**
 * The single Drizzle schema (T2). Every table, enum, constraint and index lives here; other tasks
 * add columns through "Schema requests for task 2" and a new generated migration.
 *
 * Migration rules
 * - `pnpm db:generate` after any change here; commit the generated SQL + snapshot. CI fails when
 *   `db:generate` would yield a diff (`pnpm db:check`).
 * - Generated SQL is reviewed by hand. Never edit a migration that has been applied anywhere.
 *   (`0000_init` was hand-edited once, before first apply, to add `CREATE EXTENSION citext`.)
 * - Expand/contract: add nullable -> backfill -> constrain; drop a column one release after the
 *   code stops reading it.
 * - Adding a value to an enum list (src/domain/flight.ts or ./enums.ts) generates
 *   `ALTER TYPE ... ADD VALUE`.
 * - `drizzle-kit push` only against personal Neon `dev/<name>` branches. `main` = prod;
 *   `preview/<git-branch>` branches come from the Neon Vercel integration; `vercel-build` runs
 *   `scripts/migrate.ts` before `next build`.
 *
 * Conventions
 * - Auth.js tables keep Auth.js shapes (`text` ids, Auth.js property names) so T5 can hand them to
 *   the Drizzle adapter. App tables use `uuid` ids generated in the app (`crypto.randomUUID()`),
 *   so the id can be bound into the encryption AAD before insert.
 * - Every user-owned table carries `user_id text not null references users(id) on delete cascade`
 *   (denormalized even when reachable through a parent). No FK to `users` is `set null` (D13).
 * - `on delete set null` is allowed only on the non-ownership links in `SET_NULL_LINKS` (A3).
 * - Encrypted values are `text` holding a `fge1.` envelope (src/server/crypto). No column holds a
 *   plaintext OAuth token, API key, email body, subject or From address (O1, O2).
 *
 * Cascade map (deleting a `users` row removes everything below it)
 *   users
 *   ├─ accounts, sessions, user_traveler_names, llm_credentials, llm_usage, problem_reports,
 *   │  beta_invites (user_id nullable: pre-accept invites have none)     [user_id cascade]
 *   ├─ email_sources                                                     [user_id cascade]
 *   │  ├─ scan_runs                              [user_id + email_source_id cascade]
 *   │  └─ source_messages                        [user_id + email_source_id cascade]
 *   ├─ bookings                                                          [user_id cascade]
 *   │  ├─ flight_legs                            [user_id + booking_id cascade]
 *   │  │  └─ flight_leg_provenance               [user_id + flight_leg_id + source_message_id]
 *   │  └─ reconcile_conflicts                    [user_id + booking_id/flight_leg_id/source_message_id]
 *   set null links: see SET_NULL_LINKS. Global: verification_tokens, beta_slot_ledger,
 *   waitlist_entries (T17 deletes the user's row by email, A6), beta_metrics_snapshots.
 */
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  type AnyPgTable,
  bigint,
  boolean,
  char,
  check,
  customType,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  type BookingRef,
  CASH_SCOPES,
  EVIDENCE_KINDS,
  FLIGHT_STATUSES,
  MESSAGE_KINDS,
  ON_BOARD,
  PARSE_STATUSES,
  PAYMENT_TYPES,
  type RefundInfo,
} from '@/domain/flight';
import {
  ACTIVE_SCAN_STATUSES,
  BETA_INVITE_STATUSES,
  CONFLICT_RESOLUTIONS,
  EMAIL_SOURCE_STATUSES,
  KIND_SOURCES,
  LLM_CREDENTIAL_STATUSES,
  LLM_OPERATIONS,
  LLM_PROVIDERS,
  PROBLEM_REPORT_STATUSES,
  REVIEW_STATES,
  SCAN_SCOPES,
  SCAN_STATUSES,
  SCAN_TRIGGERS,
  SOURCE_PROVIDERS,
  TEXT_ORIGINS,
  TRAVELER_NAME_SOURCES,
} from './enums';

// ---------------------------------------------------------------------------------------------
// Enums (built from the `as const` lists; never re-typed)
// ---------------------------------------------------------------------------------------------
export const flightStatusEnum = pgEnum('flight_status', FLIGHT_STATUSES);
export const paymentTypeEnum = pgEnum('payment_type', PAYMENT_TYPES);
export const cashScopeEnum = pgEnum('cash_scope', CASH_SCOPES);
export const evidenceKindEnum = pgEnum('evidence_kind', EVIDENCE_KINDS);
export const messageKindEnum = pgEnum('message_kind', MESSAGE_KINDS);
export const parseStatusEnum = pgEnum('parse_status', PARSE_STATUSES);
export const onBoardEnum = pgEnum('on_board', ON_BOARD);
export const travelerNameSourceEnum = pgEnum('traveler_name_source', TRAVELER_NAME_SOURCES);
export const llmProviderEnum = pgEnum('llm_provider', LLM_PROVIDERS);
export const llmCredentialStatusEnum = pgEnum('llm_credential_status', LLM_CREDENTIAL_STATUSES);
export const sourceProviderEnum = pgEnum('source_provider', SOURCE_PROVIDERS);
export const emailSourceStatusEnum = pgEnum('email_source_status', EMAIL_SOURCE_STATUSES);
export const scanTriggerEnum = pgEnum('scan_trigger', SCAN_TRIGGERS);
export const scanScopeEnum = pgEnum('scan_scope', SCAN_SCOPES);
export const scanStatusEnum = pgEnum('scan_status', SCAN_STATUSES);
export const kindSourceEnum = pgEnum('kind_source', KIND_SOURCES);
export const reviewStateEnum = pgEnum('review_state', REVIEW_STATES);
export const textOriginEnum = pgEnum('text_origin', TEXT_ORIGINS);
export const conflictResolutionEnum = pgEnum('conflict_resolution', CONFLICT_RESOLUTIONS);
export const llmOperationEnum = pgEnum('llm_operation', LLM_OPERATIONS);
export const problemReportStatusEnum = pgEnum('problem_report_status', PROBLEM_REPORT_STATUSES);
export const betaInviteStatusEnum = pgEnum('beta_invite_status', BETA_INVITE_STATUSES);

// ---------------------------------------------------------------------------------------------
// Column helpers
// ---------------------------------------------------------------------------------------------
const citext = customType<{ data: string }>({ dataType: () => 'citext' });
const tsz = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => tsz('created_at').notNull().defaultNow();
const timestamps = () => ({
  createdAt: createdAt(),
  updatedAt: tsz('updated_at')
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});
/** App-generated uuid PK (no DB default): callers may set it first to bind it into AAD. */
const appId = () =>
  uuid('id')
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());
const userId = () =>
  text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' });
const textArray = (name: string) =>
  text(name)
    .array()
    .notNull()
    .default(sql`'{}'::text[]`);
const uuidArray = (name: string) =>
  uuid(name)
    .array()
    .notNull()
    .default(sql`'{}'::uuid[]`);
const counter = (name: string) => integer(name).notNull().default(0);
const micros = (name: string) => bigint(name, { mode: 'number' });
/** `timestamp without time zone` in string mode: leg local times (mappers convert format). */
const localTs = (name: string) => timestamp(name, { mode: 'string' });

// ---------------------------------------------------------------------------------------------
// Auth.js tables (+ app columns on users)
// ---------------------------------------------------------------------------------------------
export const users = pgTable('users', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  name: text('name'),
  email: text('email').unique(),
  emailVerified: tsz('email_verified'),
  image: text('image'),
  homeMetroId: text('home_metro_id'), // T4 MetroId; null = guess
  timeZone: text('time_zone'), // IANA; set by T5 at first sign-in (D23)
  deletionRequestedAt: tsz('deletion_requested_at'),
  policyAcceptedVersion: text('policy_accepted_version'), // T17
  policyAcceptedAt: tsz('policy_accepted_at'),
  ...timestamps(),
});

export const accounts = pgTable(
  'accounts',
  {
    userId: userId(),
    type: text('type').notNull(),
    provider: text('provider').notNull(),
    providerAccountId: text('provider_account_id').notNull(),
    // Must stay NULL (O1): sign-in keeps no Google tokens. Gmail tokens live on email_sources.
    refresh_token: text('refresh_token'),
    access_token: text('access_token'),
    expires_at: integer('expires_at'),
    token_type: text('token_type'),
    scope: text('scope'),
    id_token: text('id_token'),
    session_state: text('session_state'),
  },
  (t) => [
    primaryKey({ columns: [t.provider, t.providerAccountId] }),
    index('accounts_user_id_idx').on(t.userId),
    check(
      'accounts_no_tokens',
      sql`${t.refresh_token} is null and ${t.access_token} is null and ${t.id_token} is null`,
    ),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    sessionToken: text('session_token').primaryKey(),
    userId: userId(),
    expires: tsz('expires').notNull(),
  },
  (t) => [index('sessions_user_id_idx').on(t.userId)],
);

export const verificationTokens = pgTable(
  'verification_tokens',
  {
    identifier: text('identifier').notNull(),
    token: text('token').notNull(),
    expires: tsz('expires').notNull(),
  },
  (t) => [primaryKey({ columns: [t.identifier, t.token] })],
);

// ---------------------------------------------------------------------------------------------
// User settings + credentials + sources
// ---------------------------------------------------------------------------------------------
export const userTravelerNames = pgTable(
  'user_traveler_names',
  {
    id: appId(),
    userId: userId(),
    display: text('display').notNull(), // as typed, e.g. "PEFFERS/RYAN"
    nameNormalized: text('name_normalized').notNull(), // normalizeTravelerName(display)
    source: travelerNameSourceEnum('source').notNull().default('user'),
    ...timestamps(),
  },
  (t) => [unique('user_traveler_names_user_name_uq').on(t.userId, t.nameNormalized)],
);

export const llmCredentials = pgTable(
  'llm_credentials',
  {
    id: appId(),
    userId: userId(),
    provider: llmProviderEnum('provider').notNull(),
    apiKeyEnc: text('api_key_enc').notNull(), // envelope, purpose llm_api_key
    keyHint: text('key_hint').notNull(), // last 4 chars, display only
    model: text('model'), // null = config default
    isDefault: boolean('is_default').notNull().default(false),
    status: llmCredentialStatusEnum('status').notNull().default('active'),
    statusReason: text('status_reason'), // LLM_CREDENTIAL_STATUS_REASONS (T6)
    lastValidatedAt: tsz('last_validated_at'),
    ...timestamps(),
  },
  (t) => [
    unique('llm_credentials_user_provider_uq').on(t.userId, t.provider),
    uniqueIndex('llm_credentials_one_default_uq')
      .on(t.userId)
      .where(sql`${t.isDefault}`),
  ],
);

export const emailSources = pgTable(
  'email_sources',
  {
    id: appId(),
    userId: userId(),
    provider: sourceProviderEnum('provider').notNull(),
    externalAccountId: text('external_account_id').notNull(), // Google sub; 'manual'/'csv'
    address: text('address'),
    refreshTokenEnc: text('refresh_token_enc'), // envelope, purpose oauth_refresh_token
    accessTokenEnc: text('access_token_enc'), // envelope, purpose oauth_access_token
    accessTokenExpiresAt: tsz('access_token_expires_at'),
    scopes: textArray('scopes'),
    status: emailSourceStatusEnum('status').notNull().default('active'),
    statusReason: text('status_reason'), // EMAIL_SOURCE_STATUS_REASONS (T5)
    consentedAt: tsz('consented_at'),
    disconnectedAt: tsz('disconnected_at'),
    disclosureVersion: text('disclosure_version'), // T17 POLICY_VERSION (A17)
    lastScanAt: tsz('last_scan_at'),
    syncCursor: text('sync_cursor'), // T7
    ...timestamps(),
  },
  (t) => [
    unique('email_sources_user_provider_account_uq').on(t.userId, t.provider, t.externalAccountId),
  ],
);

// ---------------------------------------------------------------------------------------------
// Scans + messages
// ---------------------------------------------------------------------------------------------
const activeScanStatusList = sql.raw(ACTIVE_SCAN_STATUSES.map((s) => `'${s}'`).join(', '));

export const scanRuns = pgTable(
  'scan_runs',
  {
    id: appId(),
    userId: userId(),
    emailSourceId: uuid('email_source_id')
      .notNull()
      .references(() => emailSources.id, { onDelete: 'cascade' }),
    trigger: scanTriggerEnum('trigger').notNull(),
    scope: scanScopeEnum('scope').notNull().default('full'),
    status: scanStatusEnum('status').notNull().default('queued'),
    windowAfter: tsz('window_after').notNull(), // received-date window (D20)
    windowBefore: tsz('window_before').notNull(),
    force: boolean('force').notNull().default(false),
    resumeSeq: integer('resume_seq').notNull().default(0),
    querySetVersion: text('query_set_version'),
    inngestRunId: text('inngest_run_id'),
    candidatesTotal: counter('candidates_total'),
    messagesTotal: counter('messages_total'),
    messagesDone: counter('messages_done'),
    messagesFailed: counter('messages_failed'),
    messagesSkipped: counter('messages_skipped'),
    legsCreated: counter('legs_created'),
    legsUpdated: counter('legs_updated'),
    truncated: boolean('truncated').notNull().default(false),
    budgetMicros: micros('budget_micros').notNull(),
    costSpentMicros: micros('cost_spent_micros').notNull().default(0),
    costReservedMicros: micros('cost_reserved_micros').notNull().default(0),
    errorCode: text('error_code'), // SCAN_ERROR_CODES (src/server/errors.ts, D16)
    errorMessage: text('error_message'), // sanitized, never email content
    cancelRequestedAt: tsz('cancel_requested_at'),
    createdAt: createdAt(),
    startedAt: tsz('started_at'),
    heartbeatAt: tsz('heartbeat_at'),
    finishedAt: tsz('finished_at'),
  },
  (t) => [
    index('scan_runs_user_created_idx').on(t.userId, t.createdAt.desc()),
    uniqueIndex('scan_runs_one_active_per_user_uq')
      .on(t.userId)
      .where(sql`${t.status} in (${activeScanStatusList})`),
  ],
);

export const sourceMessages = pgTable(
  'source_messages',
  {
    id: appId(),
    userId: userId(),
    emailSourceId: uuid('email_source_id')
      .notNull()
      .references(() => emailSources.id, { onDelete: 'cascade' }),
    provider: sourceProviderEnum('provider').notNull(),
    providerMessageId: text('provider_message_id').notNull(), // Gmail id; csv:<id>; manual:<id>
    providerThreadId: text('provider_thread_id'),
    internalDate: tsz('internal_date'), // received date
    senderDomain: text('sender_domain'), // the only sender data kept (O2)
    kind: messageKindEnum('kind').notNull().default('unknown'),
    kindGuess: messageKindEnum('kind_guess'),
    kindSource: kindSourceEnum('kind_source'),
    parseStatus: parseStatusEnum('parse_status').notNull().default('pending'),
    parseReason: text('parse_reason'), // PARSE_REASONS code (A16), never content
    reviewState: reviewStateEnum('review_state').notNull().default('open'),
    retryCount: counter('retry_count'),
    resolvedLegIds: uuidArray('resolved_leg_ids'),
    contentHash: text('content_hash'), // keyedHash (D18)
    rfc822IdHash: text('rfc822_id_hash'), // keyedHash (D18)
    duplicateOfId: uuid('duplicate_of_id').references((): AnyPgColumn => sourceMessages.id, {
      onDelete: 'set null',
    }),
    isForward: boolean('is_forward').notNull().default(false),
    originalDate: tsz('original_date'),
    matchedQueryIds: textArray('matched_query_ids'),
    textOrigin: textOriginEnum('text_origin'),
    rawBytes: integer('raw_bytes'),
    estTokens: integer('est_tokens'),
    textTruncated: boolean('text_truncated').notNull().default(false),
    extraction: jsonb('extraction'), // D5: zod-validated extractor output, replaced on reprocess
    extractorId: text('extractor_id'),
    extractorVersion: text('extractor_version'),
    model: text('model'),
    attempts: smallint('attempts').notNull().default(0),
    confidence: real('confidence'),
    fieldsMissing: textArray('fields_missing'),
    parsedAt: tsz('parsed_at'),
    firstSeenScanRunId: uuid('first_seen_scan_run_id').references(() => scanRuns.id, {
      onDelete: 'set null',
    }),
    lastSeenScanRunId: uuid('last_seen_scan_run_id').references(() => scanRuns.id, {
      onDelete: 'set null',
    }),
    ...timestamps(),
  },
  (t) => [
    unique('source_messages_user_source_msg_uq').on(t.userId, t.emailSourceId, t.providerMessageId),
    index('source_messages_review_idx').on(
      t.userId,
      t.parseStatus,
      t.reviewState,
      t.internalDate.desc(),
    ),
    index('source_messages_last_seen_idx').on(t.lastSeenScanRunId, t.parseStatus),
    index('source_messages_content_hash_idx').on(t.userId, t.contentHash),
    index('source_messages_rfc822_hash_idx').on(t.userId, t.rfc822IdHash),
    index('source_messages_extractor_idx').on(t.userId, t.extractorId),
  ],
);

// ---------------------------------------------------------------------------------------------
// Bookings + legs
// ---------------------------------------------------------------------------------------------
export const bookings = pgTable(
  'bookings',
  {
    id: appId(),
    userId: userId(),
    confirmation: text('confirmation').notNull(), // uppercased
    confirmationScope: text('confirmation_scope').notNull().default(''), // A7
    bookedVia: text('booked_via').notNull(),
    bookedOn: date('booked_on', { mode: 'string' }),
    bookedOnBefore: date('booked_on_before', { mode: 'string' }),
    payment: paymentTypeEnum('payment').notNull(),
    cashAmountMinor: bigint('cash_amount_minor', { mode: 'number' }),
    cashCurrency: char('cash_currency', { length: 3 }),
    cashScope: cashScopeEnum('cash_scope'),
    cashPassengerName: text('cash_passenger_name'),
    pointsAmount: integer('points_amount'),
    pointsProgram: text('points_program'),
    pointsPerPassenger: integer('points_per_passenger'),
    pointsNote: text('points_note'),
    refs: jsonb('refs')
      .$type<BookingRef[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    refund: jsonb('refund').$type<RefundInfo>(),
    replacedByBookingId: uuid('replaced_by_booking_id').references((): AnyPgColumn => bookings.id, {
      onDelete: 'set null',
    }),
    notes: text('notes'),
    userEdited: boolean('user_edited').notNull().default(false),
    editedFields: textArray('edited_fields'),
    deletedAt: tsz('deleted_at'),
    ...timestamps(),
  },
  (t) => [
    unique('bookings_user_confirmation_scope_uq').on(t.userId, t.confirmation, t.confirmationScope),
    check(
      'bookings_cash_currency_pair',
      sql`(${t.cashAmountMinor} is null) = (${t.cashCurrency} is null)`,
    ),
    check(
      'bookings_booked_on_exclusive',
      sql`not (${t.bookedOn} is not null and ${t.bookedOnBefore} is not null)`,
    ),
    check('bookings_not_replaced_by_self', sql`${t.replacedByBookingId} <> ${t.id}`),
    check('bookings_refs_is_array', sql`jsonb_typeof(${t.refs}) = 'array'`),
    index('bookings_refs_gin_idx').using('gin', t.refs.op('jsonb_path_ops')),
    index('bookings_user_replaced_by_idx').on(t.userId, t.replacedByBookingId),
  ],
);

export const flightLegs = pgTable(
  'flight_legs',
  {
    id: appId(),
    userId: userId(),
    bookingId: uuid('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    flightNumber: text('flight_number').notNull(),
    marketingCarrier: text('marketing_carrier').notNull(),
    operatingCarrier: text('operating_carrier'),
    airlineLabel: text('airline_label'),
    origin: char('origin', { length: 3 }).notNull(),
    destination: char('destination', { length: 3 }).notNull(),
    departLocal: localTs('depart_local').notNull(),
    departTimeKnown: boolean('depart_time_known').notNull().default(true),
    departDate: date('depart_date', { mode: 'string' }).generatedAlwaysAs(
      sql`(depart_local)::date`,
    ),
    arriveLocal: localTs('arrive_local'),
    departUtc: tsz('depart_utc'), // app-computed via T4 tzOf; null if the airport is unknown
    arriveUtc: tsz('arrive_utc'),
    cabin: text('cabin'),
    fareClass: text('fare_class'),
    seats: text('seats').array(),
    status: flightStatusEnum('status').notNull(),
    cancelledOn: date('cancelled_on', { mode: 'string' }),
    passengerCount: smallint('passenger_count'),
    passengerNames: text('passenger_names').array(), // full names as printed (O2)
    userOnBoard: onBoardEnum('user_on_board').notNull().default('unknown'),
    notes: text('notes'),
    userEdited: boolean('user_edited').notNull().default(false),
    editedFields: textArray('edited_fields'),
    deletedAt: tsz('deleted_at'),
    ...timestamps(),
  },
  (t) => [
    unique('flight_legs_booking_flight_date_uq').on(t.bookingId, t.flightNumber, t.departDate),
    check('flight_legs_origin_iata', sql`${t.origin} ~ '^[A-Z]{3}$'`),
    check('flight_legs_destination_iata', sql`${t.destination} ~ '^[A-Z]{3}$'`),
    check('flight_legs_origin_ne_destination', sql`${t.origin} <> ${t.destination}`),
    check(
      'flight_legs_cancelled_on_only_when_cancelled',
      sql`(${t.status} = 'cancelled') or ${t.cancelledOn} is null`,
    ),
    check(
      'flight_legs_unknown_time_is_noon',
      sql`${t.departTimeKnown} or (${t.departLocal})::time = '12:00'`,
    ),
    index('flight_legs_user_depart_live_idx')
      .on(t.userId, t.departLocal)
      .where(sql`${t.deletedAt} is null`),
    index('flight_legs_booking_idx').on(t.bookingId),
    index('flight_legs_upcoming_depart_utc_idx')
      .on(t.status, t.departUtc)
      .where(sql`${t.status} = 'upcoming' and ${t.deletedAt} is null`),
  ],
);

export const flightLegProvenance = pgTable(
  'flight_leg_provenance',
  {
    userId: userId(),
    flightLegId: uuid('flight_leg_id')
      .notNull()
      .references(() => flightLegs.id, { onDelete: 'cascade' }),
    sourceMessageId: uuid('source_message_id')
      .notNull()
      .references(() => sourceMessages.id, { onDelete: 'cascade' }),
    kind: evidenceKindEnum('kind').notNull(),
    tier: smallint('tier'), // T9 rank
    observedAt: tsz('observed_at').notNull(),
    fields: textArray('fields'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.flightLegId, t.sourceMessageId] }),
    index('flight_leg_provenance_source_message_idx').on(t.sourceMessageId),
  ],
);

export const reconcileConflicts = pgTable(
  'reconcile_conflicts',
  {
    id: appId(),
    userId: userId(),
    bookingId: uuid('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    flightLegId: uuid('flight_leg_id').references(() => flightLegs.id, { onDelete: 'cascade' }),
    field: text('field').notNull(),
    current: jsonb('current'),
    incoming: jsonb('incoming'),
    sourceMessageId: uuid('source_message_id')
      .notNull()
      .references(() => sourceMessages.id, { onDelete: 'cascade' }),
    kind: evidenceKindEnum('kind').notNull(),
    reason: text('reason').notNull(),
    createdAt: createdAt(),
    resolvedAt: tsz('resolved_at'),
    resolution: conflictResolutionEnum('resolution'),
  },
  (t) => [
    index('reconcile_conflicts_user_open_idx')
      .on(t.userId)
      .where(sql`${t.resolvedAt} is null`),
  ],
);

// ---------------------------------------------------------------------------------------------
// Usage, reports
// ---------------------------------------------------------------------------------------------
export const llmUsage = pgTable(
  'llm_usage',
  {
    id: appId(),
    userId: userId(),
    scanRunId: uuid('scan_run_id').references(() => scanRuns.id, { onDelete: 'set null' }),
    sourceMessageId: uuid('source_message_id').references(() => sourceMessages.id, {
      onDelete: 'set null',
    }),
    llmCredentialId: uuid('llm_credential_id').references(() => llmCredentials.id, {
      onDelete: 'set null',
    }),
    provider: llmProviderEnum('provider').notNull(),
    model: text('model').notNull(),
    operation: llmOperationEnum('operation').notNull(),
    attempt: smallint('attempt').notNull().default(1),
    schemaName: text('schema_name'),
    priceTableVersion: text('price_table_version').notNull(),
    providerRequestId: text('provider_request_id'),
    inputTokens: counter('input_tokens'),
    outputTokens: counter('output_tokens'),
    cacheReadTokens: counter('cache_read_tokens'),
    cacheWriteTokens: counter('cache_write_tokens'),
    costMicros: micros('cost_micros').notNull(), // integer micro-USD (D10)
    latencyMs: integer('latency_ms'),
    ok: boolean('ok').notNull(),
    errorCode: text('error_code'),
    createdAt: createdAt(),
  },
  (t) => [
    index('llm_usage_user_created_idx').on(t.userId, t.createdAt),
    index('llm_usage_scan_run_idx').on(t.scanRunId),
  ],
);

export const problemReports = pgTable(
  'problem_reports',
  {
    id: appId(),
    userId: userId(),
    page: text('page').notNull(),
    path: text('path').notNull(),
    category: text('category').notNull(),
    message: text('message').notNull(),
    flightLegIds: uuidArray('flight_leg_ids'), // no FK; dangling ids are fine
    bookingIds: uuidArray('booking_ids'),
    scanRunId: uuid('scan_run_id').references(() => scanRuns.id, { onDelete: 'set null' }),
    shareConsent: boolean('share_consent').notNull(),
    appVersion: text('app_version'),
    status: problemReportStatusEnum('status').notNull().default('new'),
    adminNote: text('admin_note'),
    notifiedAt: tsz('notified_at'),
    createdAt: createdAt(),
  },
  (t) => [
    check('problem_reports_message_length', sql`char_length(${t.message}) <= 2000`),
    index('problem_reports_user_created_idx').on(t.userId, t.createdAt),
    index('problem_reports_status_created_idx').on(t.status, t.createdAt),
  ],
);

// ---------------------------------------------------------------------------------------------
// Beta (T18) + global aggregates (D13)
// ---------------------------------------------------------------------------------------------
export const betaInvites = pgTable('beta_invites', {
  email: citext('email').primaryKey(),
  note: text('note'),
  status: betaInviteStatusEnum('status').notNull().default('invited'),
  invitedAt: tsz('invited_at').notNull().defaultNow(),
  googleAddedAt: tsz('google_added_at'),
  googleRemovedAt: tsz('google_removed_at'),
  inviteSentAt: tsz('invite_sent_at'),
  acceptedAt: tsz('accepted_at'),
  // Set at accept, so account deletion removes the row; pre-accept invites have no user.
  userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
});

export const betaSlotLedger = pgTable(
  'beta_slot_ledger',
  {
    id: smallint('id').primaryKey(),
    slotsConsumed: integer('slots_consumed').notNull().default(0),
  },
  (t) => [check('beta_slot_ledger_single_row', sql`${t.id} = 1`)],
);

export const waitlistEntries = pgTable('waitlist_entries', {
  id: appId(),
  email: citext('email').unique(),
  note: text('note'),
  ipHash: text('ip_hash').notNull(), // HMAC with WAITLIST_SALT
  createdAt: createdAt(),
});

export const betaMetricsSnapshots = pgTable('beta_metrics_snapshots', {
  id: appId(),
  weekStart: date('week_start', { mode: 'string' }).notNull().unique(),
  computedAt: tsz('computed_at').notNull(),
  testersInvited: counter('testers_invited'),
  testersWithCompletedScan: counter('testers_with_completed_scan'),
  scansCompleted: counter('scans_completed'),
  medianScanCostMicros: micros('median_scan_cost_micros'),
  p90ScanCostMicros: micros('p90_scan_cost_micros'),
  legsTotal: counter('legs_total'),
  legsUserEdited: counter('legs_user_edited'),
  editRate: real('edit_rate'),
  extra: jsonb('extra')
    .$type<Record<string, number>>()
    .notNull()
    .default(sql`'{}'::jsonb`),
});

// ---------------------------------------------------------------------------------------------
// Table manifest (D13, A3, A6; T17 deletion + FK tests use these)
// ---------------------------------------------------------------------------------------------
export type UserPath = 'id' | 'user_id' | { via: AnyPgTable; fk: string };
export interface UserScopedTable {
  table: AnyPgTable;
  userPath: UserPath;
  nullableUser?: true;
}
export const USER_SCOPED_TABLES: UserScopedTable[] = [
  { table: users, userPath: 'id' },
  { table: accounts, userPath: 'user_id' },
  { table: sessions, userPath: 'user_id' },
  { table: userTravelerNames, userPath: 'user_id' },
  { table: llmCredentials, userPath: 'user_id' },
  { table: emailSources, userPath: 'user_id' },
  { table: scanRuns, userPath: 'user_id' },
  { table: sourceMessages, userPath: 'user_id' },
  { table: bookings, userPath: 'user_id' },
  { table: flightLegs, userPath: 'user_id' },
  { table: flightLegProvenance, userPath: 'user_id' },
  { table: reconcileConflicts, userPath: 'user_id' },
  { table: llmUsage, userPath: 'user_id' },
  { table: problemReports, userPath: 'user_id' },
  { table: betaInvites, userPath: 'user_id', nullableUser: true }, // pre-accept invites
];
export const GLOBAL_TABLES: AnyPgTable[] = [
  verificationTokens,
  betaSlotLedger,
  waitlistEntries,
  betaMetricsSnapshots,
];

/** A3: the only allowed `on delete set null` FKs (non-ownership links). Every other FK cascades. */
export const SET_NULL_LINKS = [
  'llm_usage.scan_run_id',
  'llm_usage.source_message_id',
  'llm_usage.llm_credential_id',
  'source_messages.first_seen_scan_run_id',
  'source_messages.last_seen_scan_run_id',
  'source_messages.duplicate_of_id',
  'problem_reports.scan_run_id',
  'bookings.replaced_by_booking_id',
] as const;

export type UserRow = typeof users.$inferSelect;
export type BookingRow = typeof bookings.$inferSelect;
export type NewBookingRow = typeof bookings.$inferInsert;
export type FlightLegRow = typeof flightLegs.$inferSelect;
export type NewFlightLegRow = typeof flightLegs.$inferInsert;
export type ProvenanceRow = typeof flightLegProvenance.$inferSelect;
export type NewProvenanceRow = typeof flightLegProvenance.$inferInsert;
export type EmailSourceRow = typeof emailSources.$inferSelect;
export type ScanRunRow = typeof scanRuns.$inferSelect;
export type SourceMessageRow = typeof sourceMessages.$inferSelect;
export type LlmCredentialRow = typeof llmCredentials.$inferSelect;
