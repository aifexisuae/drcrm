# Nemus CRM

Multi-tenant SaaS for doctor business calculation and settlement for pharmaceutical companies.
Next.js 16 · Supabase (Postgres, Auth, RLS, Realtime) · Vercel.

## What is built (Phase 1)
- Strict tenant isolation: `org_id` on every table, composite foreign keys, RLS everywhere, tested.
- Platform console (`/admin`): global account admin onboards organisations and invites users. MFA required. No access to business data.
- RBAC: permission catalogue, tenant-defined roles (`/o/<slug>/roles`), no privilege escalation, seven system roles.
- Per-organisation MFA policy, append-only hash-chained audit log with integrity check.
- Notifications: in-app bell (realtime), preferences, email via outbox and cron.
- AI gateway: ordered model chain, free-first with paid fallback, monthly free-token and paid USD caps, PII redaction, encrypted keys, usage log.
- Database for the full settlement workflow (maker-checker, state machine, compliance gate, advances) is in place and tested. Its screens come in later phases.

## Setup
1. Create a Supabase project. In the SQL editor (or `supabase db push`) run `supabase/migrations/*.sql` in order.
2. Auth settings: enable email + password, set Site URL to your Vercel URL, add `/auth/confirm` and `/auth/callback` to redirect URLs.
   Edit the **Invite user** and **Reset password** email templates so the link is
   `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=invite&next=/set-password` (use `type=recovery` for reset).
3. Create the first platform admin: sign up a user (Auth dashboard), then in SQL:
   `insert into public.platform_admins (user_id) select id from auth.users where email = 'you@example.com';`
4. `cp .env.example .env.local` and fill it in. Generate the encryption key with `openssl rand -base64 32`; `CRON_SECRET` with `openssl rand -hex 32`.
5. `npm install && npm run dev`. Sign in, enrol MFA, open `/admin`, create the organisation, invite its Org Admin.
6. Deploy to Vercel, set the same env vars. Vercel Cron calls `/api/cron/notifications` every 5 minutes (Hobby plans allow daily only; change `vercel.json` or upgrade).

Never expose `SUPABASE_SECRET_KEY` or `APP_ENCRYPTION_KEY` to the browser. Losing `APP_ENCRYPTION_KEY` makes stored AI keys unreadable (re-enter them).

## Tests
`npm run test:db` runs the isolation and workflow tests against a local Postgres 16 (see `supabase/tests/helpers.ts`).

## Compliance note
Payments to doctors are restricted or prohibited in many jurisdictions (for example India's UCPMP 2024 and NMC rules; the US FCPA and UK Bribery Act apply across borders).
Approval is blocked until an organisation has an approved country rule pack. Obtain legal sign-off before go-live.
