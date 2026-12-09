# T1 external setup checklist (human steps)

Everything here happens outside the repo: GitHub, Vercel, Neon, Inngest and Google Cloud.
The code side of T1 is already in the repo. Do the sections in order, because later ones need
values from earlier ones (prod domain, OAuth client, Vercel project).

Decided values used below:

- Prod domain for beta: `flight-globe.vercel.app`. Written as `<prod-domain>` below. If Vercel
  gives you a different `*.vercel.app` name, use that everywhere instead.
- GitHub repo: `<you>/flight-globe`, private, default branch `main`.

Keep a 1Password item "Flight Globe" (or whatever you use). Each secret below goes there first,
then into Vercel.

---

## 0. Generate secrets locally

Run these on your laptop. Each command prints one value. Do not reuse a value across rows unless
the row says so.

| Secret                     | Command                   | Prod           | Preview                                        | Local `.env.local` |
| -------------------------- | ------------------------- | -------------- | ---------------------------------------------- | ------------------ |
| `AUTH_SECRET`              | `openssl rand -base64 32` | value A        | **same value A** (the redirect proxy needs it) | its own value      |
| `ENCRYPTION_KEYS` key `k1` | `openssl rand -base64 32` | `k1:<value B>` | `k1:<value C>` (**different**)                 | `k1:<its own>`     |
| `CONTENT_HASH_KEY`         | `openssl rand -base64 32` | value D        | value E (**different**)                        | its own value      |
| `WAITLIST_SALT`            | `openssl rand -base64 24` | value F        | value G                                        | any 16+ chars      |

`ENCRYPTION_ACTIVE_KEY_ID` is `k1` everywhere for now. Rotation (add `k2`, switch active) is T2's
runbook.

Check a key decodes to 32 bytes: `echo -n '<value>' | base64 -d | wc -c` should print `32`.

---

## 1. GitHub repository

1. Create a **private** repo `flight-globe` on GitHub with no README, license or .gitignore (the
   local repo already has them):
   `gh repo create flight-globe --private --source ~/projects/flight-globe --remote origin`
2. Push: `git -C ~/projects/flight-globe push -u origin main`.
3. Open the Actions tab and confirm the first `CI` run on `main` goes green
   (lint, typecheck, test, migrations).
4. Branch protection is set up in step 5.4, after Vercel exists, so the status checks are known.

---

## 2. Vercel project

1. vercel.com > Add New > Project > Import `flight-globe` from GitHub.
2. Settings during import (or later under Settings > Build and Deployment):
   - Framework preset: **Next.js**
   - Build Command: `pnpm vercel-build` (runs migrations, then `next build`)
   - Install Command: `pnpm install --frozen-lockfile`
   - Output directory: default
   - Node.js version: **22.x**
3. Do not deploy yet. Builds fail until the env vars in step 4 exist, which is expected because
   `next build` validates env.
4. Settings > Functions: make sure **Fluid compute** is enabled (needed for T3's
   `maxDuration = 300`).
5. Settings > Domains: confirm `<prod-domain>` (`flight-globe.vercel.app`) is the production
   domain. If the name is taken, pick the closest free one and use it everywhere below.
6. Settings > Environment Variables > make sure "Automatically expose System Environment
   Variables" is **on** (gives the build `VERCEL_ENV`, `VERCEL_BRANCH_URL`,
   `VERCEL_GIT_COMMIT_SHA`).
7. Settings > Deployment Protection:
   - Vercel Authentication for **Preview** deployments: on (default).
   - **Protection Bypass for Automation**: enable it and copy the generated secret. You need it
     in step 3 (Inngest) and step 5 (GitHub secret).

### 2a. Neon (Vercel Marketplace native integration)

1. Vercel project > Storage (or Integrations > Marketplace) > **Neon** > Install, create a new
   Neon project `flight-globe`, region close to the Vercel functions region (e.g. US East).
2. Connect it to the `flight-globe` Vercel project for **Production** and **Preview**.
3. In the integration settings, turn on **Create a branch for each preview deployment**.
4. Turn on **automatic deletion of preview branches** when the git branch is deleted
   (Neon free/launch plans have a branch limit).
5. Check Vercel > Settings > Environment Variables: the integration must have added
   `DATABASE_URL` (pooled) and `DATABASE_URL_UNPOOLED` (direct) for Production and Preview.
   Other `PG*`/`POSTGRES_*` vars it adds are harmless and unused.
6. In the Neon console, create a `dev` branch from `main` for local development. Copy its
   pooled and direct connection strings into `.env.local` (`DATABASE_URL`,
   `DATABASE_URL_UNPOOLED`).
7. Optional now, needed for T16: create a read-only role and put its connection string in
   `DATABASE_URL_READONLY` (prod only).

Note: preview branches are copies of `main`, so they contain prod data (encrypted with prod keys).
Previews use a different `ENCRYPTION_KEYS` ring, so that ciphertext cannot be decrypted there. See
the open question in T1 about branching previews from a scrubbed `staging` branch instead.

### 2b. Inngest (Vercel integration)

1. vercel.com/integrations/inngest > Add Integration > choose the `flight-globe` project.
2. In the Inngest dashboard, confirm the app is linked for Production, and that **Branch
   environments** are enabled for Preview deploys.
3. The integration sets `INNGEST_EVENT_KEY` and `INNGEST_SIGNING_KEY` in Vercel for Production and
   Preview. Check they are there.
4. Inngest dashboard > the Vercel integration settings > paste the **Protection Bypass for
   Automation** secret from step 2.7. Without it Inngest cannot call `/api/inngest` on previews.
5. The serve route `/api/inngest` arrives in T3. Until then, Inngest sync shows the app as
   unreachable. That is expected.

---

## 3. Google Cloud OAuth (testing mode)

Use your personal Google account.

1. console.cloud.google.com > create project **`flight-globe`**. Write the project id in the
   README under "Google OAuth" (replace `TBD`).
2. APIs & Services > Library > enable **Gmail API**.
3. Google Auth Platform > **Branding**:
   - App name: `Flight Globe`
   - User support email: your email
   - Developer contact: your email
   - App logo: **leave empty** (a logo triggers brand verification)
   - Authorized domains: `flight-globe.vercel.app` (the prod domain). `vercel.app` is a public
     suffix, so Google may only accept the full host; if it rejects both, leave the list empty:
     Testing mode works without a verified domain. A custom domain is a Phase 2 prerequisite for
     verification.
4. Google Auth Platform > **Audience**:
   - User type: **External**
   - Publishing status: **Testing** (do not publish)
   - Test users: add **your own Google account** now. Testers are added in T18 (max 100).
5. Google Auth Platform > **Data Access** > Add or remove scopes. Add exactly these four, nothing
   else:
   - `openid`
   - `https://www.googleapis.com/auth/userinfo.email`
   - `https://www.googleapis.com/auth/userinfo.profile`
   - `https://www.googleapis.com/auth/gmail.readonly`

   Sign-in asks only for the first three. `gmail.readonly` is asked for later by the separate
   Connect Gmail step (T5). In Testing, refresh tokens expire after about 7 days, and the
   restricted `gmail.readonly` scope works without verification for test users only.

6. Google Auth Platform > **Clients** > Create client > Web application, name
   **`flight-globe-web`** (prod):
   - Authorized JavaScript origins:
     - `http://localhost:3000`
     - `https://<prod-domain>`
   - Authorized redirect URIs (exactly these four):
     - `http://localhost:3000/api/auth/callback/google`
     - `https://<prod-domain>/api/auth/callback/google`
     - `http://localhost:3000/api/gmail/callback`
     - `https://<prod-domain>/api/gmail/callback`
   - No preview URIs: Google does not allow wildcards. Previews sign in through the prod redirect
     proxy (`AUTH_REDIRECT_PROXY_URL`). Connect Gmail is disabled on previews (they run scans with
     `SCAN_FAKE_DEPS=1`).
   - Copy the client id and secret into 1Password. They go into Vercel (prod + preview).
7. Recommended: create a second Web client **`flight-globe-dev`** with only the two localhost
   redirect URIs and the `http://localhost:3000` origin. Use it in `.env.local` so the prod secret
   never sits on a laptop.

### Adding a tester later (T18)

Google Auth Platform > Audience > Test users > Add users > their Google email. They can sign in
right away. Testing mode allows at most 100 test users, and a removed user loses access on their
next token refresh.

---

## 4. Vercel environment variables (set by hand)

Vercel > Settings > Environment Variables. "Prod" = Production environment, "Preview" = Preview
environment (all preview branches). Leave Development empty (use `.env.local`).

Set by integrations (do **not** add by hand): `DATABASE_URL`, `DATABASE_URL_UNPOOLED` (Neon),
`INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY` (Inngest). Set by Vercel: `VERCEL_ENV`,
`VERCEL_GIT_COMMIT_SHA`, `VERCEL_BRANCH_URL`, `VERCEL_URL`.

| Variable                    | Prod                                            | Preview                          | Notes                                                                                                                               |
| --------------------------- | ----------------------------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `AUTH_SECRET`               | value A                                         | **value A (same)**               | Redirect proxy needs the same secret on both.                                                                                       |
| `AUTH_GOOGLE_ID`            | `flight-globe-web` client id                    | same                             |                                                                                                                                     |
| `AUTH_GOOGLE_SECRET`        | `flight-globe-web` client secret                | same                             | Mark as Sensitive.                                                                                                                  |
| `AUTH_REDIRECT_PROXY_URL`   | `https://<prod-domain>/api/auth`                | `https://<prod-domain>/api/auth` | No trailing slash. Build fails on preview without it.                                                                               |
| `ENCRYPTION_KEYS`           | `k1:<value B>`                                  | `k1:<value C>`                   | **Different** rings. Sensitive.                                                                                                     |
| `ENCRYPTION_ACTIVE_KEY_ID`  | `k1`                                            | `k1`                             | Must be an id in the ring (build checks it).                                                                                        |
| `CONTENT_HASH_KEY`          | value D                                         | value E                          | **Different**. Sensitive.                                                                                                           |
| `WAITLIST_SALT`             | value F                                         | value G                          | 16+ chars.                                                                                                                          |
| `LLM_OPENAI_MODEL`          | see note                                        | same                             | Required, no default. Until T6 picks one, set a current OpenAI flagship model id.                                                   |
| `LLM_OPENAI_FAST_MODEL`     | see note                                        | same                             | Required. A current small/fast OpenAI model id.                                                                                     |
| `LLM_ANTHROPIC_MODEL`       | optional                                        | optional                         | Defaults to `claude-sonnet-5-5`.                                                                                                    |
| `LLM_ANTHROPIC_FAST_MODEL`  | optional                                        | optional                         | Defaults to `claude-haiku-5-5`.                                                                                                     |
| `RESEND_API_KEY`            | Resend API key                                  | optional                         | **Required in prod** (build fails without it). Create one at resend.com, or set a placeholder until T16 and replace it before beta. |
| `EMAIL_FROM`                | `Flight Globe <noreply@<your-verified-domain>>` | same                             | Defaults to a localhost sender.                                                                                                     |
| `OWNER_NOTIFY_EMAIL`        | your email                                      | your email                       | Problem reports and beta notices (T16/T18).                                                                                         |
| `ADMIN_EMAILS`              | your email                                      | your email                       | Comma-separated.                                                                                                                    |
| `BETA_GATE`                 | `true`                                          | `true`                           | Invite-only sign-in. Default is `true`.                                                                                             |
| `SENTRY_DSN`                | Sentry DSN (when T16 lands)                     | optional                         |                                                                                                                                     |
| `DATABASE_URL_READONLY`     | read-only role URL (T16)                        | unset                            |                                                                                                                                     |
| `NEXT_PUBLIC_APP_URL`       | `https://<prod-domain>`                         | **leave unset**                  | Previews fall back to `https://$VERCEL_BRANCH_URL` at build time.                                                                   |
| `SCAN_FAKE_DEPS`            | **leave unset** (defaults to `0`)               | `1`                              | A11: previews run scans on fakes. The build rejects `1` in prod and requires `1` on preview.                                        |
| `GOOGLE_OAUTH_TESTING_MODE` | optional                                        | optional                         | Default `true`.                                                                                                                     |

Not on Vercel: `INNGEST_DEV` (local only, `1`), `REFERENCE_CSV_PATH` (dev/CI only),
`EVAL_ANTHROPIC_API_KEY` (owner's laptop only), `AUTH_URL`/`AUTH_TRUST_HOST` (off-Vercel only).

The full list with comments is in `.env.example`.

---

## 5. First deploys and verification

1. Deploy prod first (Vercel > Deployments > Redeploy, or push to `main`). Previews cannot sign in
   until prod exists, because the redirect proxy lives on prod.
2. Check `https://<prod-domain>/api/health` returns `{"ok":true,"sha":"<commit>"}`.
3. Open a throwaway PR (e.g. edit the README). Check:
   - Vercel posts a preview URL on the PR.
   - The Neon console shows a new branch `preview/<git-branch>`.
   - The Inngest dashboard shows a branch environment for it (after T3 adds `/api/inngest`).
   - The `e2e` CI job runs against the preview URL and passes (`health_ok`, `landing_renders`,
     `app_routes_exist`, `fonts_and_tokens_loaded`).
   - `<preview-url>/settings` says Connect Gmail is disabled on preview deployments.
4. GitHub repo > Settings > Secrets and variables > Actions > New repository secret:
   `VERCEL_AUTOMATION_BYPASS_SECRET` = the bypass secret from step 2.7. Re-run the `e2e` job if
   it failed with 401 before this.
5. GitHub repo > Settings > Branches (or Rules > Rulesets) > protect `main`:
   - Require a pull request before merging.
   - Require status checks: **lint**, **typecheck**, **test**, **migrations**. Do not require `e2e`
     yet (it becomes required at M1).
   - Require branches to be up to date before merging.
6. CI self-check (from T1 Tests), each on a throwaway PR that you then close:
   - Add `src/domain/x.ts` containing `import { db } from '@/server/db/client';` and check that
     `lint` fails.
   - After T2 lands: edit `src/server/db/schema.ts` without running `pnpm db:generate` and check
     that `migrations` fails.
7. Merge the throwaway PR (or delete its branch) and check the Neon preview branch is deleted.

## 6. Local `.env.local`

```sh
cp .env.example .env.local
```

Fill in: `AUTH_SECRET`, `AUTH_GOOGLE_ID`/`AUTH_GOOGLE_SECRET` (the `flight-globe-dev` client),
`DATABASE_URL`/`DATABASE_URL_UNPOOLED` (Neon `dev` branch or local Postgres), `ENCRYPTION_KEYS`,
`CONTENT_HASH_KEY`, `WAITLIST_SALT`, `LLM_OPENAI_MODEL`, `LLM_OPENAI_FAST_MODEL`. Then
`pnpm db:migrate && pnpm dev`.
