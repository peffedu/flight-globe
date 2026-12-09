# Flight Globe — shared spec context

Every spec writer reads this first. It is the contract between specs. If your spec needs to deviate, say so explicitly in a "Deviations from CONTEXT.md" section with a reason.

## Source material
- Epic: Datadog work item PPP-1 (summary below).
- Prototype: `/tmp/flight-globe-specs/prototype-stripped.html` (single-page globe.gl app; base64 textures stripped out). Read it fully.
- Reference data: `/tmp/flight-globe-specs/reference-2026.csv` (58 rows, ground truth for M1 acceptance).

## Epic summary (PPP-1)
Hosted web app. Google sign-in that also grants `gmail.readonly`. User supplies own Anthropic or OpenAI key (stored encrypted). App scans Gmail for flight emails, extracts rows in the agreed CSV schema, reconciles them, shows a 3D globe (satellite texture, arcs, hover, year replay, timeline), a stats panel, and an editable flights table with CSV export.
Constraints: beta in Google OAuth testing mode (<=100 test users, refresh tokens expire ~7 days). Only `gmail.readonly`. Store only extracted rows + Gmail message IDs, never email bodies. Encrypt tokens and API keys. Pipeline must allow non-Gmail sources later.
Beta success: owner's 2026 inbox reproduces reference CSV (diffs explained); >=5 testers complete a scan; <10% rows manually edited; LLM cost/scan tracked, < $2 for a typical year.
Milestones: M0 setup, M1 one inbox end to end, M2 editing, M3 other inboxes, M4 beta ops, Phase 2 public launch (out of scope for these specs).

## Decided stack
- Next.js (App Router) + TypeScript (strict), hosted on Vercel. pnpm.
- Auth.js v5 (`next-auth@5`) Google provider, Drizzle adapter.
- Postgres on Neon (`@neondatabase/serverless`), Drizzle ORM + drizzle-kit migrations.
- Inngest for background jobs.
- globe.gl for the globe; Blue Marble texture + land mask as static files in `public/textures/`.
- zod for all runtime schemas (LLM output, API input, CSV rows).
- Vitest for unit tests, Playwright for a small number of e2e smoke tests.
- LLM: Anthropic SDK and OpenAI SDK behind one interface; default models: latest Claude (e.g. `claude-sonnet-5-5` / `claude-haiku-5-5`) and an OpenAI equivalent; model is config, not hardcoded.

## Repo layout (single Next.js app, not a monorepo)
```
src/
  app/                    # Next.js routes (UI + route handlers)
    (app)/globe/          # globe page
    (app)/flights/        # flights table
    (app)/settings/       # LLM key, account, delete data
    api/inngest/route.ts  # Inngest serve handler
  domain/                 # PURE TS, no IO, no React. Fully unit-tested.
    flight.ts             # core types (below)
    geo.ts                # great-circle, slerp, bearing, miles, arc height
    airports.ts           # airport lookup API over generated data
    trips.ts              # trip building, home metro
    stats.ts              # stats computation
    reconcile/            # reconciliation engine
    csv/                  # CSV import/export in the agreed schema
  server/                 # server-only code (IO)
    db/schema.ts          # Drizzle schema (single source of truth)
    db/client.ts
    crypto/               # envelope encryption
    auth/                 # Auth.js config, token refresh
    llm/                  # provider interface + adapters + cost accounting
    sources/              # EmailSource interface + gmail adapter
    extraction/           # prompts, classifiers, extractors
    jobs/                 # Inngest functions
  components/             # React UI
data/airports/            # generated airport dataset (build script in scripts/)
scripts/
tests/fixtures/emails/    # sanitized email text fixtures (no real PII committed)
```
Rule: `src/domain` never imports from `src/server` or React. UI and server both import domain.

## Core domain types (src/domain/flight.ts) — use these names
```ts
type IATA = string;                       // 3-letter airport code, uppercase
type FlightStatus = 'taken' | 'upcoming' | 'cancelled';
type PaymentType = 'cash' | 'award' | 'ecredit' | 'cash_award' | 'unknown';

interface Money { amountMinor: number; currency: string }   // ISO 4217, minor units
interface Points { amount: number; program: string; perPassenger?: number }

interface FlightLeg {
  id: string;                    // uuid
  bookingId: string;
  flightNumber: string;          // marketed, e.g. "DL960", "AF8739"
  marketingCarrier: string;      // e.g. "Delta"
  operatingCarrier?: string;     // e.g. "SkyWest"
  origin: IATA; destination: IATA;
  departLocal: string;           // "YYYY-MM-DDTHH:mm" in origin local time
  arriveLocal?: string;          // "YYYY-MM-DDTHH:mm" in destination local time (resolves "+1")
  cabin?: string;
  seats?: string[];
  status: FlightStatus;
  cancelledOn?: string;          // YYYY-MM-DD
  passengerCount?: number;
  passengerNames?: string[];
  notes?: string;
  provenance: Provenance[];      // which source messages contributed, and evidence rank
  userEdited: boolean;           // manual edits win over re-scans
}
interface Booking {
  id: string; userId: string;
  confirmation: string;          // PNR
  bookedVia: string;             // airline/OTA that issued booking, e.g. "Virgin Atlantic"
  bookedOn?: string;             // YYYY-MM-DD, undefined = unknown
  bookedOnBefore?: string;       // when only a lower bound is known ("before 2025-12-08")
  payment: PaymentType;
  cash?: Money; cashScope?: 'per_ticket' | 'total';
  points?: Points;
  replacedByBookingId?: string;  // cancel-and-rebook chains
}
type EvidenceKind = 'receipt' | 'award_receipt' | 'checkin' | 'schedule_change' | 'cancellation' | 'refund' | 'itinerary' | 'manual';
interface Provenance { sourceMessageId: string; kind: EvidenceKind; observedAt: string }
```
The agreed CSV (`booked_on,status,confirmation,airline,operated_by,passengers,flight,origin,destination,depart_date,depart_time,arrive_time,cabin,payment_type,cash_paid,currency,miles_points,notes`) is an import/export FORMAT, mapped in `src/domain/csv/`. It is not the storage model. Mapping rules: status `Cancelled YYYY-MM-DD` <-> status+cancelledOn; `booked_on` `unknown`/`before X` <-> bookedOn/bookedOnBefore; `arrive_time` `HH:mm+N` <-> arriveLocal; `airline` = bookedVia (or marketing carrier), `operated_by` = operatingCarrier.

## Database tables (owned by task 2; other specs reference, do not redefine)
users, accounts, sessions, verification_tokens (Auth.js), llm_credentials, email_sources, scan_runs, source_messages (provider message id, kind, parse status, never body), bookings, flight_legs, flight_leg_provenance, llm_usage, problem_reports. If you need a column or table, list it under "Schema requests for task 2".

## Task list (numbering is fixed; reference tasks as T1..T18)
M0: T1 repo/Vercel/CI · T2 DB schema + encryption · T3 Inngest job infra · T4 airport database
M1: T5 Google auth + gmail.readonly · T6 LLM key settings + provider interface · T7 Gmail search/fetch + HTML-to-text + EmailSource interface · T8 LLM extraction · T9 reconciliation engine + reference CSV harness · T10 domain lib port (geo/trips/stats) · T11 globe page React port · T12 stats panel React port
M2: T13 flights table + CSV import/export
M3: T14 more airline/OTA extractors · T15 unparsed-email log + review UI
M4: T16 report-a-problem + usage/LLM cost tracking · T17 privacy/terms + delete-my-data · T18 beta rollout

## Known data edge cases (from reference CSV) — specs must handle where relevant
- Schedule change after booking (GO7787, HIWBEJ, GUMSOQ): check-in/reissue wins over receipt.
- Cancel + rebook chains (JKCL93->JPFFPS, GKC33Z->H782NW, F7ZGRG->F82HU5); refunds; miles redeposited.
- Codeshares: Delta PNR operated by Air France (H4B6XX AF8739); Virgin Atlantic booking on Air France metal (HIXPXL); SkyWest/Endeavor/WestJet operating Delta flights.
- Partner-booked (JAL via Cathay Pacific, 5GOCOX): may need manual entry.
- Booking email missing / predates search window; check-in only evidence.
- Passenger count from seats on check-in ("2 pax", "Ryan + Hallie").
- Mixed payment (cash + award), per-ticket vs total cash, multiple currencies (USD, JPY, MXN, CAD).
- `+1` arrivals; dateline crossing (HND->LAX arrives "earlier" than departs) — need airport time zones.
- Multi-year data (Dec 2025 and 2027 rows exist); prototype hardcodes 2026.

## Spec format (one markdown file per task: specs/T<N>.md)
```
# T<N>: <title>
Milestone: M? · Depends on: T? · Blocks: T?
## Goal            (2-4 sentences)
## Scope / Out of scope
## Design          (module layout, key interfaces/types as TS, data flow, sequence)
## Schema requests for task 2   (if any)
## Implementation steps   (ordered, each small enough for one commit)
## Edge cases
## Tests            (unit / integration / e2e, with named cases)
## Acceptance criteria   (checkable bullets)
## Open questions
```
Be concrete: file paths, function signatures, table columns, env vars. Root design decisions in the prototype code where it applies (cite prototype function names, e.g. `buildTrips`, `routePoints`). Keep each spec under ~250 lines.
