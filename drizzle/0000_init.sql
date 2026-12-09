CREATE EXTENSION IF NOT EXISTS citext;--> statement-breakpoint
CREATE TYPE "public"."beta_invite_status" AS ENUM('invited', 'accepted', 'removed');--> statement-breakpoint
CREATE TYPE "public"."cash_scope" AS ENUM('per_ticket', 'total', 'one_passenger');--> statement-breakpoint
CREATE TYPE "public"."conflict_resolution" AS ENUM('keep_mine', 'use_incoming');--> statement-breakpoint
CREATE TYPE "public"."email_source_status" AS ENUM('active', 'needs_reauth', 'revoked', 'disconnected');--> statement-breakpoint
CREATE TYPE "public"."evidence_kind" AS ENUM('receipt', 'award_receipt', 'checkin', 'schedule_change', 'cancellation', 'refund', 'itinerary', 'manual', 'csv');--> statement-breakpoint
CREATE TYPE "public"."flight_status" AS ENUM('taken', 'upcoming', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."kind_source" AS ENUM('rule', 'llm');--> statement-breakpoint
CREATE TYPE "public"."llm_credential_status" AS ENUM('active', 'invalid');--> statement-breakpoint
CREATE TYPE "public"."llm_operation" AS ENUM('classify', 'extract', 'extract_retry', 'validate_key');--> statement-breakpoint
CREATE TYPE "public"."llm_provider" AS ENUM('anthropic', 'openai');--> statement-breakpoint
CREATE TYPE "public"."message_kind" AS ENUM('receipt', 'award_receipt', 'checkin', 'schedule_change', 'cancellation', 'refund', 'itinerary', 'manual', 'csv', 'not_flight', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."on_board" AS ENUM('yes', 'no', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."parse_status" AS ENUM('pending', 'extracted', 'not_flight', 'needs_review', 'failed_fetch', 'failed_validation', 'failed_llm', 'skipped_budget', 'skipped_duplicate', 'user_irrelevant');--> statement-breakpoint
CREATE TYPE "public"."payment_type" AS ENUM('cash', 'award', 'ecredit', 'cash_award', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."problem_report_status" AS ENUM('new', 'triaged', 'resolved', 'wontfix');--> statement-breakpoint
CREATE TYPE "public"."review_state" AS ENUM('open', 'dismissed', 'retried', 'resolved_manual');--> statement-breakpoint
CREATE TYPE "public"."scan_scope" AS ENUM('full', 'incremental');--> statement-breakpoint
CREATE TYPE "public"."scan_status" AS ENUM('queued', 'listing', 'extracting', 'reconciling', 'succeeded', 'partial', 'paused_budget', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."scan_trigger" AS ENUM('initial', 'manual', 'rescan', 'retry');--> statement-breakpoint
CREATE TYPE "public"."source_provider" AS ENUM('gmail', 'manual', 'csv');--> statement-breakpoint
CREATE TYPE "public"."text_origin" AS ENUM('plain', 'html');--> statement-breakpoint
CREATE TYPE "public"."traveler_name_source" AS ENUM('google_profile', 'user');--> statement-breakpoint
CREATE TABLE "accounts" (
	"user_id" text NOT NULL,
	"type" text NOT NULL,
	"provider" text NOT NULL,
	"provider_account_id" text NOT NULL,
	"refresh_token" text,
	"access_token" text,
	"expires_at" integer,
	"token_type" text,
	"scope" text,
	"id_token" text,
	"session_state" text,
	CONSTRAINT "accounts_provider_provider_account_id_pk" PRIMARY KEY("provider","provider_account_id"),
	CONSTRAINT "accounts_no_tokens" CHECK ("accounts"."refresh_token" is null and "accounts"."access_token" is null and "accounts"."id_token" is null)
);
--> statement-breakpoint
CREATE TABLE "beta_invites" (
	"email" "citext" PRIMARY KEY NOT NULL,
	"note" text,
	"status" "beta_invite_status" DEFAULT 'invited' NOT NULL,
	"invited_at" timestamp with time zone DEFAULT now() NOT NULL,
	"google_added_at" timestamp with time zone,
	"google_removed_at" timestamp with time zone,
	"invite_sent_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"user_id" text
);
--> statement-breakpoint
CREATE TABLE "beta_metrics_snapshots" (
	"id" uuid PRIMARY KEY NOT NULL,
	"week_start" date NOT NULL,
	"computed_at" timestamp with time zone NOT NULL,
	"testers_invited" integer DEFAULT 0 NOT NULL,
	"testers_with_completed_scan" integer DEFAULT 0 NOT NULL,
	"scans_completed" integer DEFAULT 0 NOT NULL,
	"median_scan_cost_micros" bigint,
	"p90_scan_cost_micros" bigint,
	"legs_total" integer DEFAULT 0 NOT NULL,
	"legs_user_edited" integer DEFAULT 0 NOT NULL,
	"edit_rate" real,
	"extra" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "beta_metrics_snapshots_week_start_unique" UNIQUE("week_start")
);
--> statement-breakpoint
CREATE TABLE "beta_slot_ledger" (
	"id" smallint PRIMARY KEY NOT NULL,
	"slots_consumed" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "beta_slot_ledger_single_row" CHECK ("beta_slot_ledger"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "bookings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"confirmation" text NOT NULL,
	"confirmation_scope" text DEFAULT '' NOT NULL,
	"booked_via" text NOT NULL,
	"booked_on" date,
	"booked_on_before" date,
	"payment" "payment_type" NOT NULL,
	"cash_amount_minor" bigint,
	"cash_currency" char(3),
	"cash_scope" "cash_scope",
	"cash_passenger_name" text,
	"points_amount" integer,
	"points_program" text,
	"points_per_passenger" integer,
	"points_note" text,
	"refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"refund" jsonb,
	"replaced_by_booking_id" uuid,
	"notes" text,
	"user_edited" boolean DEFAULT false NOT NULL,
	"edited_fields" text[] DEFAULT '{}'::text[] NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bookings_user_confirmation_scope_uq" UNIQUE("user_id","confirmation","confirmation_scope"),
	CONSTRAINT "bookings_cash_currency_pair" CHECK (("bookings"."cash_amount_minor" is null) = ("bookings"."cash_currency" is null)),
	CONSTRAINT "bookings_booked_on_exclusive" CHECK (not ("bookings"."booked_on" is not null and "bookings"."booked_on_before" is not null)),
	CONSTRAINT "bookings_not_replaced_by_self" CHECK ("bookings"."replaced_by_booking_id" <> "bookings"."id"),
	CONSTRAINT "bookings_refs_is_array" CHECK (jsonb_typeof("bookings"."refs") = 'array')
);
--> statement-breakpoint
CREATE TABLE "email_sources" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"provider" "source_provider" NOT NULL,
	"external_account_id" text NOT NULL,
	"address" text,
	"refresh_token_enc" text,
	"access_token_enc" text,
	"access_token_expires_at" timestamp with time zone,
	"scopes" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" "email_source_status" DEFAULT 'active' NOT NULL,
	"status_reason" text,
	"consented_at" timestamp with time zone,
	"disconnected_at" timestamp with time zone,
	"disclosure_version" text,
	"last_scan_at" timestamp with time zone,
	"sync_cursor" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_sources_user_provider_account_uq" UNIQUE("user_id","provider","external_account_id")
);
--> statement-breakpoint
CREATE TABLE "flight_leg_provenance" (
	"user_id" text NOT NULL,
	"flight_leg_id" uuid NOT NULL,
	"source_message_id" uuid NOT NULL,
	"kind" "evidence_kind" NOT NULL,
	"tier" smallint,
	"observed_at" timestamp with time zone NOT NULL,
	"fields" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "flight_leg_provenance_flight_leg_id_source_message_id_pk" PRIMARY KEY("flight_leg_id","source_message_id")
);
--> statement-breakpoint
CREATE TABLE "flight_legs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"booking_id" uuid NOT NULL,
	"flight_number" text NOT NULL,
	"marketing_carrier" text NOT NULL,
	"operating_carrier" text,
	"airline_label" text,
	"origin" char(3) NOT NULL,
	"destination" char(3) NOT NULL,
	"depart_local" timestamp NOT NULL,
	"depart_time_known" boolean DEFAULT true NOT NULL,
	"depart_date" date GENERATED ALWAYS AS ((depart_local)::date) STORED,
	"arrive_local" timestamp,
	"depart_utc" timestamp with time zone,
	"arrive_utc" timestamp with time zone,
	"cabin" text,
	"fare_class" text,
	"seats" text[],
	"status" "flight_status" NOT NULL,
	"cancelled_on" date,
	"passenger_count" smallint,
	"passenger_names" text[],
	"user_on_board" "on_board" DEFAULT 'unknown' NOT NULL,
	"notes" text,
	"user_edited" boolean DEFAULT false NOT NULL,
	"edited_fields" text[] DEFAULT '{}'::text[] NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "flight_legs_booking_flight_date_uq" UNIQUE("booking_id","flight_number","depart_date"),
	CONSTRAINT "flight_legs_origin_iata" CHECK ("flight_legs"."origin" ~ '^[A-Z]{3}$'),
	CONSTRAINT "flight_legs_destination_iata" CHECK ("flight_legs"."destination" ~ '^[A-Z]{3}$'),
	CONSTRAINT "flight_legs_origin_ne_destination" CHECK ("flight_legs"."origin" <> "flight_legs"."destination"),
	CONSTRAINT "flight_legs_cancelled_on_only_when_cancelled" CHECK (("flight_legs"."status" = 'cancelled') or "flight_legs"."cancelled_on" is null),
	CONSTRAINT "flight_legs_unknown_time_is_noon" CHECK ("flight_legs"."depart_time_known" or ("flight_legs"."depart_local")::time = '12:00')
);
--> statement-breakpoint
CREATE TABLE "llm_credentials" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"provider" "llm_provider" NOT NULL,
	"api_key_enc" text NOT NULL,
	"key_hint" text NOT NULL,
	"model" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"status" "llm_credential_status" DEFAULT 'active' NOT NULL,
	"status_reason" text,
	"last_validated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "llm_credentials_user_provider_uq" UNIQUE("user_id","provider")
);
--> statement-breakpoint
CREATE TABLE "llm_usage" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"scan_run_id" uuid,
	"source_message_id" uuid,
	"llm_credential_id" uuid,
	"provider" "llm_provider" NOT NULL,
	"model" text NOT NULL,
	"operation" "llm_operation" NOT NULL,
	"attempt" smallint DEFAULT 1 NOT NULL,
	"schema_name" text,
	"price_table_version" text NOT NULL,
	"provider_request_id" text,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"cache_read_tokens" integer DEFAULT 0 NOT NULL,
	"cache_write_tokens" integer DEFAULT 0 NOT NULL,
	"cost_micros" bigint NOT NULL,
	"latency_ms" integer,
	"ok" boolean NOT NULL,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "problem_reports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"page" text NOT NULL,
	"path" text NOT NULL,
	"category" text NOT NULL,
	"message" text NOT NULL,
	"flight_leg_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"booking_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"scan_run_id" uuid,
	"share_consent" boolean NOT NULL,
	"app_version" text,
	"status" "problem_report_status" DEFAULT 'new' NOT NULL,
	"admin_note" text,
	"notified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "problem_reports_message_length" CHECK (char_length("problem_reports"."message") <= 2000)
);
--> statement-breakpoint
CREATE TABLE "reconcile_conflicts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"booking_id" uuid NOT NULL,
	"flight_leg_id" uuid,
	"field" text NOT NULL,
	"current" jsonb,
	"incoming" jsonb,
	"source_message_id" uuid NOT NULL,
	"kind" "evidence_kind" NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolution" "conflict_resolution"
);
--> statement-breakpoint
CREATE TABLE "scan_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"email_source_id" uuid NOT NULL,
	"trigger" "scan_trigger" NOT NULL,
	"scope" "scan_scope" DEFAULT 'full' NOT NULL,
	"status" "scan_status" DEFAULT 'queued' NOT NULL,
	"window_after" timestamp with time zone NOT NULL,
	"window_before" timestamp with time zone NOT NULL,
	"force" boolean DEFAULT false NOT NULL,
	"resume_seq" integer DEFAULT 0 NOT NULL,
	"query_set_version" text,
	"inngest_run_id" text,
	"candidates_total" integer DEFAULT 0 NOT NULL,
	"messages_total" integer DEFAULT 0 NOT NULL,
	"messages_done" integer DEFAULT 0 NOT NULL,
	"messages_failed" integer DEFAULT 0 NOT NULL,
	"messages_skipped" integer DEFAULT 0 NOT NULL,
	"legs_created" integer DEFAULT 0 NOT NULL,
	"legs_updated" integer DEFAULT 0 NOT NULL,
	"truncated" boolean DEFAULT false NOT NULL,
	"budget_micros" bigint NOT NULL,
	"cost_spent_micros" bigint DEFAULT 0 NOT NULL,
	"cost_reserved_micros" bigint DEFAULT 0 NOT NULL,
	"error_code" text,
	"error_message" text,
	"cancel_requested_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"heartbeat_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"session_token" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"expires" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "source_messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"email_source_id" uuid NOT NULL,
	"provider" "source_provider" NOT NULL,
	"provider_message_id" text NOT NULL,
	"provider_thread_id" text,
	"internal_date" timestamp with time zone,
	"sender_domain" text,
	"kind" "message_kind" DEFAULT 'unknown' NOT NULL,
	"kind_guess" "message_kind",
	"kind_source" "kind_source",
	"parse_status" "parse_status" DEFAULT 'pending' NOT NULL,
	"parse_reason" text,
	"review_state" "review_state" DEFAULT 'open' NOT NULL,
	"retry_count" integer DEFAULT 0 NOT NULL,
	"resolved_leg_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"content_hash" text,
	"rfc822_id_hash" text,
	"duplicate_of_id" uuid,
	"is_forward" boolean DEFAULT false NOT NULL,
	"original_date" timestamp with time zone,
	"matched_query_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"text_origin" text_origin,
	"raw_bytes" integer,
	"est_tokens" integer,
	"text_truncated" boolean DEFAULT false NOT NULL,
	"extraction" jsonb,
	"extractor_id" text,
	"extractor_version" text,
	"model" text,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"confidence" real,
	"fields_missing" text[] DEFAULT '{}'::text[] NOT NULL,
	"parsed_at" timestamp with time zone,
	"first_seen_scan_run_id" uuid,
	"last_seen_scan_run_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "source_messages_user_source_msg_uq" UNIQUE("user_id","email_source_id","provider_message_id")
);
--> statement-breakpoint
CREATE TABLE "user_traveler_names" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"display" text NOT NULL,
	"name_normalized" text NOT NULL,
	"source" "traveler_name_source" DEFAULT 'user' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_traveler_names_user_name_uq" UNIQUE("user_id","name_normalized")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text,
	"email" text,
	"email_verified" timestamp with time zone,
	"image" text,
	"home_metro_id" text,
	"time_zone" text,
	"deletion_requested_at" timestamp with time zone,
	"policy_accepted_version" text,
	"policy_accepted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verification_tokens" (
	"identifier" text NOT NULL,
	"token" text NOT NULL,
	"expires" timestamp with time zone NOT NULL,
	CONSTRAINT "verification_tokens_identifier_token_pk" PRIMARY KEY("identifier","token")
);
--> statement-breakpoint
CREATE TABLE "waitlist_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" "citext",
	"note" text,
	"ip_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "waitlist_entries_email_unique" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beta_invites" ADD CONSTRAINT "beta_invites_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_replaced_by_booking_id_bookings_id_fk" FOREIGN KEY ("replaced_by_booking_id") REFERENCES "public"."bookings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_sources" ADD CONSTRAINT "email_sources_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flight_leg_provenance" ADD CONSTRAINT "flight_leg_provenance_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flight_leg_provenance" ADD CONSTRAINT "flight_leg_provenance_flight_leg_id_flight_legs_id_fk" FOREIGN KEY ("flight_leg_id") REFERENCES "public"."flight_legs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flight_leg_provenance" ADD CONSTRAINT "flight_leg_provenance_source_message_id_source_messages_id_fk" FOREIGN KEY ("source_message_id") REFERENCES "public"."source_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flight_legs" ADD CONSTRAINT "flight_legs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flight_legs" ADD CONSTRAINT "flight_legs_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_credentials" ADD CONSTRAINT "llm_credentials_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_usage" ADD CONSTRAINT "llm_usage_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_usage" ADD CONSTRAINT "llm_usage_scan_run_id_scan_runs_id_fk" FOREIGN KEY ("scan_run_id") REFERENCES "public"."scan_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_usage" ADD CONSTRAINT "llm_usage_source_message_id_source_messages_id_fk" FOREIGN KEY ("source_message_id") REFERENCES "public"."source_messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_usage" ADD CONSTRAINT "llm_usage_llm_credential_id_llm_credentials_id_fk" FOREIGN KEY ("llm_credential_id") REFERENCES "public"."llm_credentials"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "problem_reports" ADD CONSTRAINT "problem_reports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "problem_reports" ADD CONSTRAINT "problem_reports_scan_run_id_scan_runs_id_fk" FOREIGN KEY ("scan_run_id") REFERENCES "public"."scan_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconcile_conflicts" ADD CONSTRAINT "reconcile_conflicts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconcile_conflicts" ADD CONSTRAINT "reconcile_conflicts_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconcile_conflicts" ADD CONSTRAINT "reconcile_conflicts_flight_leg_id_flight_legs_id_fk" FOREIGN KEY ("flight_leg_id") REFERENCES "public"."flight_legs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconcile_conflicts" ADD CONSTRAINT "reconcile_conflicts_source_message_id_source_messages_id_fk" FOREIGN KEY ("source_message_id") REFERENCES "public"."source_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_runs" ADD CONSTRAINT "scan_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_runs" ADD CONSTRAINT "scan_runs_email_source_id_email_sources_id_fk" FOREIGN KEY ("email_source_id") REFERENCES "public"."email_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_messages" ADD CONSTRAINT "source_messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_messages" ADD CONSTRAINT "source_messages_email_source_id_email_sources_id_fk" FOREIGN KEY ("email_source_id") REFERENCES "public"."email_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_messages" ADD CONSTRAINT "source_messages_duplicate_of_id_source_messages_id_fk" FOREIGN KEY ("duplicate_of_id") REFERENCES "public"."source_messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_messages" ADD CONSTRAINT "source_messages_first_seen_scan_run_id_scan_runs_id_fk" FOREIGN KEY ("first_seen_scan_run_id") REFERENCES "public"."scan_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_messages" ADD CONSTRAINT "source_messages_last_seen_scan_run_id_scan_runs_id_fk" FOREIGN KEY ("last_seen_scan_run_id") REFERENCES "public"."scan_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_traveler_names" ADD CONSTRAINT "user_traveler_names_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "accounts_user_id_idx" ON "accounts" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "bookings_refs_gin_idx" ON "bookings" USING gin ("refs" jsonb_path_ops);--> statement-breakpoint
CREATE INDEX "bookings_user_replaced_by_idx" ON "bookings" USING btree ("user_id","replaced_by_booking_id");--> statement-breakpoint
CREATE INDEX "flight_leg_provenance_source_message_idx" ON "flight_leg_provenance" USING btree ("source_message_id");--> statement-breakpoint
CREATE INDEX "flight_legs_user_depart_live_idx" ON "flight_legs" USING btree ("user_id","depart_local") WHERE "flight_legs"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "flight_legs_booking_idx" ON "flight_legs" USING btree ("booking_id");--> statement-breakpoint
CREATE INDEX "flight_legs_upcoming_depart_utc_idx" ON "flight_legs" USING btree ("status","depart_utc") WHERE "flight_legs"."status" = 'upcoming' and "flight_legs"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "llm_credentials_one_default_uq" ON "llm_credentials" USING btree ("user_id") WHERE "llm_credentials"."is_default";--> statement-breakpoint
CREATE INDEX "llm_usage_user_created_idx" ON "llm_usage" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "llm_usage_scan_run_idx" ON "llm_usage" USING btree ("scan_run_id");--> statement-breakpoint
CREATE INDEX "problem_reports_user_created_idx" ON "problem_reports" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "problem_reports_status_created_idx" ON "problem_reports" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "reconcile_conflicts_user_open_idx" ON "reconcile_conflicts" USING btree ("user_id") WHERE "reconcile_conflicts"."resolved_at" is null;--> statement-breakpoint
CREATE INDEX "scan_runs_user_created_idx" ON "scan_runs" USING btree ("user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "scan_runs_one_active_per_user_uq" ON "scan_runs" USING btree ("user_id") WHERE "scan_runs"."status" in ('queued', 'listing', 'extracting', 'reconciling', 'paused_budget');--> statement-breakpoint
CREATE INDEX "sessions_user_id_idx" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "source_messages_review_idx" ON "source_messages" USING btree ("user_id","parse_status","review_state","internal_date" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "source_messages_last_seen_idx" ON "source_messages" USING btree ("last_seen_scan_run_id","parse_status");--> statement-breakpoint
CREATE INDEX "source_messages_content_hash_idx" ON "source_messages" USING btree ("user_id","content_hash");--> statement-breakpoint
CREATE INDEX "source_messages_rfc822_hash_idx" ON "source_messages" USING btree ("user_id","rfc822_id_hash");--> statement-breakpoint
CREATE INDEX "source_messages_extractor_idx" ON "source_messages" USING btree ("user_id","extractor_id");