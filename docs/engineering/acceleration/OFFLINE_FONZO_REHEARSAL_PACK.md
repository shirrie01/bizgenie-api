# Offline Fonzo founder rehearsal pack — integrated candidate (SYNTHETIC)

**Everything here is synthetic.** "Fonzo" is a synthetic tenant name used by the accepted fixtures. No live database, no provider call, no Stripe network call, no publication, no customer contact. Spend: £0. A0/A1 LOCKED. A2 HOLD. This pack is not a release acceptance, not launch clearance and not evidence of any hosted, paid or live behaviour. It supplements `FOUNDER_REHEARSAL_PACK.md` (earlier candidate) and does not replace it.

## 1. Evidence vocabulary
- **SIMULATED**: in-memory app, synthetic users, mocked providers (`npm run journey:offline`, `test/acc01-founder-journey.test.js`).
- **DISPOSABLE-PG17**: real PostgreSQL 17 in a throwaway container with the repository migrations applied; storage is an in-process stand-in and providers are mocked (`*.postgres.integration.test.js`).
- Neither class evidences a hosted environment, real object storage, real providers, real Stripe or real customers.

## 2. Prerequisites (offline)
```bash
npm ci
```
For the DISPOSABLE-PG17 runs: a throwaway Postgres 17 container on localhost, and (for the restart step only) a restart command, for example:
```bash
export TEST_DATABASE_URL='postgres://postgres:pw@127.0.0.1:55432/postgres'
export TEST_DB_RESTART_CMD='docker restart accpg && sleep 4'
```
Run restart-capable files one at a time (a restart kills parallel files).

## 3. The rehearsal, step by step
| # | Founder sees | Command | Class | What is real vs mocked |
|---|---|---|---|---|
| 1 | Eight-step onboarding → Brand Brain → intake with rights → campaign → plan → treatment → carousel/quality → calendar (no publication) | `npm run journey:offline` | SIMULATED | App, routers, authorisation, billing service real; providers, storage, tokens mocked. Report fields: `status: PASS`, `evidenceClass: SIMULATED`, zero network/provider/Stripe calls, deterministic digest |
| 2 | 23 journey + negative tests | `node --test test/acc01-founder-journey.test.js` | SIMULATED | as above |
| 3 | Checkout → verified `invoice.paid` → entitlement and exactly one grant; replay grants nothing; foreign tenant has no credits | `node --test test/acc05-founder-journey-credit-media.postgres.integration.test.js` (test 1) | DISPOSABLE-PG17 | Real ledger/entitlement SQL; Stripe event synthetic, no network |
| 4 | Credit reservation → one provider submission → asset persisted with a write receipt → proof-fenced single debit → authorised retrieval **after a real database restart**; foreign tenant denied; replays change nothing | same file (test 2) | DISPOSABLE-PG17 | Real SQL and restart; provider mocked; storage stand-in carries a synthetic generation `7` |
| 5 | Fonzo acceptance flows | `node --test test/fonzo-acceptance.postgres.integration.test.js` | DISPOSABLE-PG17 | as above |
| 6 | Customer-visible protection when stored video bytes are replaced/deleted or the fence is missing: no debit, reservation held, no resubmission | `node --test test/generation-quotes.integration.test.js` (4 "C3 quoted video" tests) | DISPOSABLE-PG17 | Real SQL; synthetic storage |
| 7 | Absorbed provider cost view after a locally rejected strategy output: customer not charged, reservation released, cost attributed to the original reservation as estimated exposure / verified actual / unknown, tenant-redacted | same file (BG-COST-ALLOCATION tests) | DISPOSABLE-PG17 | Real SQL; no provider |
| 8 | Runtime-role readiness verdicts READY / INCOMPLETE / BLOCKED (empty expectations refused) | `node --test test/acc05-runtime-role-evidence.postgres.integration.test.js` | DISPOSABLE-PG17 | Disposable cluster only; says nothing about any target |

## 4. Results observed on this candidate (local, 2026-12-04; hosted CI is recorded separately in the integration manifest)
- `npm run journey:offline`: 8/8 steps PASS, `evidenceClass: SIMULATED`.
- `test/acc01-founder-journey.test.js`: 23/23.
- `test/acc05-founder-journey-credit-media.postgres.integration.test.js`: 2/2 (after adapting the fixture to the write receipt — see manifest).
- `test/generation-quotes.integration.test.js`: 72/72.
- `test/fonzo-acceptance.postgres.integration.test.js`: 5/5.
- Full `npm test` without a database: 1898 tests, 0 failed, 12 skipped (database-dependent, run separately above).

## 5. What this does NOT show
Real Cloud Run/userns media runtime, real object-storage retention or holds (operator gate), real provider output or cost, real Stripe, the target database schema/grants/RLS, restored-copy behaviour, capacity, any publication or outreach, or WEB (Codex-owned; connected founder acceptance is separate).
