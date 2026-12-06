# TipLedger House

A multi-staff version of [TipLedger](https://github.com/Reztahla/tipledger): each server keeps a private ledger, and a restaurant organization can give its managers read-only access across staff ledgers.

This is a working prototype. It is not deployed publicly.

## Why I built it

TipLedger started as a one-person tip tracker. When coworkers asked to use it, the question became how a restaurant could see payday balances across staff without being able to change anyone's numbers. House adds organizations and roles on top of the single-ledger model and keeps every write private to the server who owns the ledger.

## What it adds on top of TipLedger

- **Organizations and roles:** `org_owner`, `manager` and `staff` (`supabase/migrations/202611270001_organizations.sql`).
- **Read-only manager access:** managers and owners get SELECT policies and read RPCs only. Every mutating function still requires the ledger's own editor, and no table write is granted to browser roles.
- **Payday overview:** a manager view summarising balances per staff ledger (`src/features/manager`).
- **Ledger switcher** for people who belong to more than one ledger.
- **Access-revocation hardening:** a follow-up migration closes a gap where a promoted manager could retain access (`202611290001_close_promoted_manager_access_gap.sql`), with pgTAP tests for each case.

Everything else (shifts, payouts, calendar, analytics, schedule sync, offline drafts, backup tooling) is the same as TipLedger. See that README for the full feature list.

## Stack

React 19, TypeScript, Vite, TanStack Query, Zod, ECharts, Supabase (Postgres with row-level security, Edge Functions), Vitest, pgTAP, Playwright.

## Run it locally

You need Node 22+ and Docker.

```bash
npm ci
npx supabase start
npx supabase db reset       # migrations plus synthetic seed data
cp .env.example .env.local  # set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY from `npx supabase status`
npm run dev
```

Open http://127.0.0.1:5173.

## Checks

```bash
npm run verify      # lint, typecheck, unit tests, build
npm run test:db     # pgTAP tests, including the organization RLS suites (needs local Supabase)
```

Note: a few `tools/backup` tests assume a Linux filesystem and fail on macOS, where `/var` is a symlink.

## Data

No real data is in this repository. The seed file and fixtures are synthetic.

## License

MIT. See [LICENSE](LICENSE).
