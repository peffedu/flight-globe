## What

<!-- What this PR changes and why. Link the task (T<N>) / work item. -->

## Checklist

- [ ] `pnpm lint && pnpm typecheck && pnpm test` pass locally
- [ ] New env vars are added to `src/env.ts`, `.env.example` and `.env.ci` (parity test)
- [ ] Migrations (if any) are generated with `pnpm db:generate` and committed
- [ ] Migrations are backward compatible with the previous deploy (expand/contract: add nullable,
      backfill, then constrain; drop only after code stopped using it)
- [ ] No real PII, PNRs, tokens or email content in fixtures or logs
