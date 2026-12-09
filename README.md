# Flight Globe

Hosted web app: Google sign-in, then a separate Connect Gmail step (`gmail.readonly`). It finds
flight emails, extracts the flights with the user's own LLM key, and shows them on a 3D globe with
stats and an editable table. Specs live in `docs/specs/` (`CONTEXT.md`, `DECISIONS.md`, `T1`..`T19`).

Stack: Next.js 16 (App Router) + TypeScript strict, pnpm, Auth.js v5, Neon Postgres + Drizzle,
Inngest, globe.gl, zod, Vitest, Playwright. Hosted on Vercel.

## Local setup

Requirements: Node 22.15+ (`.nvmrc`; Inngest's OpenTelemetry deps need >= 22.15), pnpm 10 via Corepack (`corepack enable`).

```sh
pnpm install
cp .env.example .env.local   # fill in, see "Environment variables"
pnpm db:migrate              # applies ./drizzle to DATABASE_URL_UNPOOLED
pnpm dev                     # http://localhost:3000
pnpm dev:all                 # next dev + Inngest dev server (http://localhost:8288)
```

Checks (the same ones CI runs):

```sh
pnpm format:check && pnpm lint   # ESLint flat config + Prettier
pnpm typecheck                   # next typegen && tsc --noEmit
pnpm test                        # Vitest (pnpm test --coverage: src/domain needs 90% lines)
pnpm test:e2e                    # Playwright smoke: builds + starts the app locally
pnpm db:check                    # schema.ts and ./drizzle in sync (CI "migrations" job)
```

DB tests (`tests/db/*.test.ts`) run on in-memory PGlite with the committed `./drizzle` migrations;
no local Postgres is needed. Schema changes: edit `src/server/db/schema.ts`, run
`pnpm db:generate`, review and commit the SQL (rules at the top of `schema.ts`).

Encryption key rotation: add `k<N+1>` to `ENCRYPTION_KEYS`, set `ENCRYPTION_ACTIVE_KEY_ID`,
deploy, then `pnpm db:rotate-key --dry-run` and `pnpm db:rotate-key` (idempotent), then drop the
old key. Generate keys with `openssl rand -base64 32`.

`SKIP_ENV_VALIDATION=1` skips env validation; use it for lint/typecheck only.

## Background jobs (Inngest, T3)

Code: `src/server/jobs/` (client, typed events, `guard.ts`, `progress.ts`, `scans.ts`, the scan
pipeline under `scan/`, the daily cron), served at `/api/inngest` (Node runtime,
`maxDuration = 300`, Vercel Fluid compute). `src/server/errors.ts` is the only error vocabulary.

- `pnpm dev:all` runs `next dev` and `inngest-cli dev` with `INNGEST_DEV=1`; the dev dashboard at
  http://localhost:8288 lists 5 functions (`scan-pipeline` + its failure handler,
  `scan-process-batch`, `scan-on-cancelled`, `legs-promote-departed`) and can trigger the cron.
- `SCAN_FAKE_DEPS=1` runs the whole pipeline on `scan/fakes.ts` (no Gmail, no LLM; a synthetic
  Gmail source is created per user). `FAKE_FAIL_RATE` makes a share of messages fail. Required on
  previews, rejected in production.
- Real step bodies are ports (`scan/ports.ts`): T7 lister/fetch, T8 extraction, T9 reconcile,
  wired in `scan/deps.ts`. Until they land, a scan without fake deps fails fast.
- Scan API: `POST /api/scans`, `GET /api/scans/:id`, `POST /api/scans/:id/cancel`, and the
  `startScanAction` server action (`src/app/(app)/scan-actions.ts`).
- Tests (`tests/jobs/`) run the functions in-process with `@inngest/test` on PGlite and fake deps.
- On Vercel the Inngest integration sets `INNGEST_EVENT_KEY` / `INNGEST_SIGNING_KEY` for
  production and preview and syncs the app on each deploy; `/api/inngest` is outside the proxy
  matcher (signature auth). Preview syncs need Vercel deployment protection bypass configured in
  the integration.

## Layout and rules

See `docs/specs/CONTEXT.md` for the full layout. Enforced by lint and tests:

- `src/domain` is pure TypeScript: no imports from `src/server`, React, Next, Node built-ins,
  DB/LLM SDKs or `@/env`, no `fetch`/`process`/`window`, no `.tsx`. `zod` is allowed.
- UI (`src/components`, pages, layouts) never imports `@/server/db` or `@/server/crypto`.
- Every module under `src/server/**` starts with `import 'server-only';`.
- No `innerHTML`/`outerHTML` assignment, `insertAdjacentHTML` or `dangerouslySetInnerHTML` in `src`.
- Only `src/env.ts` reads `process.env` (scripts and root config files excepted).
- Route groups: `(public)` (privacy, terms, goodbye, waitlist, beta; no session) and `(app)`
  (globe, flights, review, settings, admin). `src/proxy.ts` excludes the public paths; a test
  checks every `(public)` page is excluded.

## Environment variables

`src/env.ts` owns every variable (D15). `.env.example` lists all of them with comments, and
`.env.ci` holds fake CI values; a test keeps the three in sync. To add a variable, add it to all
three in the same PR.

`next build` validates the env and fails on a missing or malformed var. On Vercel,
`assertDeployEnv()` adds deploy rules: Inngest keys present and `INNGEST_DEV` unset; production
needs `RESEND_API_KEY` and rejects `SCAN_FAKE_DEPS=1`; previews need `AUTH_REDIRECT_PROXY_URL` and
`SCAN_FAKE_DEPS=1`.

Connect Gmail is disabled on Vercel previews (A11): Google only redirects to the registered
localhost/prod `/api/gmail/callback`, so previews run scans on fake deps. Use
`isGmailConnectEnabled()` from `@/env`.

## Deploy

Vercel project with the Neon (one DB branch per preview) and Inngest integrations. Build command
`pnpm vercel-build` runs `scripts/migrate.ts` against `DATABASE_URL_UNPOOLED`, then `next build`.
Migrations must be backward compatible with the previous deploy (expand/contract). Merging to
`main` deploys prod; every PR gets a preview URL. CI (`.github/workflows/ci.yml`) runs lint,
typecheck, test and migrations on every PR, and the Playwright smoke test against each preview.

Step-by-step setup (GitHub, Vercel, Neon, Inngest, env values per environment):
[`docs/setup/T1-external-setup.md`](docs/setup/T1-external-setup.md).

## Google OAuth

GCP project id: `TBD` (fill in after creating it). One OAuth client `flight-globe-web` in
**Testing** mode with scopes `openid`, `userinfo.email`, `userinfo.profile`, `gmail.readonly` and
four redirect URIs (Auth.js and Connect Gmail callbacks, localhost and prod). A second client
`flight-globe-dev` is recommended for localhost. Full steps:
[`docs/setup/T1-external-setup.md#3-google-cloud-oauth-testing-mode`](docs/setup/T1-external-setup.md#3-google-cloud-oauth-testing-mode).

### Adding a tester

Google Auth Platform > Audience > Test users > Add users > their Google email (max 100 in
Testing). From T18 on, also invite them in the app's beta admin.
