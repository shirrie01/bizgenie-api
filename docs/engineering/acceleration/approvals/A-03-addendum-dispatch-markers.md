# A-03 addendum: dispatch-marker migration (PREPARED, NOT APPROVED, NOT EXECUTED)

Status: **no approval exists; nothing has been applied to any database.** Source only. A0/A1 LOCKED; A2 HOLD; incremental spend GBP 0.
Origin: independent review of #308 (review 6169387696; checkpoint issues/191#issuecomment-7377568816), which noted that the A-03 packet covers six drafts through `20261209090000` and that `20261210090000` needs its own plan entry.

## 1. Entry to add to the A-03 scope (item 7, ordered after item 6)
| # | File | Effect |
|---|---|---|
| 7 | `20261210090000_create_generation_dispatch_markers.sql` | creates `public.generation_dispatch_markers` (primary key `(tenant_id, job_id)`), index, a state-machine and immutability trigger, RLS enabled, all privileges revoked from `public`, `anon`, `authenticated`, `service_role` |

Additive only: a new table, no data moved, deleted or backfilled, no dependency on items 1 to 6, no foreign key. It may be applied before or after them, but **not before the application code that uses it is reviewed**, and it must not be applied at all until the combined ACC-03 candidate is accepted.

## 2. Packet changes needed (separate founder approval, not given)
- Section 1 scope row 7 above; section 3 command list gains the file name; section 6 gains precondition "ACC-03 candidate verdict on its exact head, hosted CI SUCCESS and a PG17 rehearsal that includes this file".
- Section 7 evidence: `schema_migrations` row; catalog query showing the trigger, `relrowsecurity = true`, and `has_table_privilege` false for the four roles; the PG17 test file `test/acc02-commercial-replay.postgres.integration.test.js` green.
- Section 9 rollback: `drop table public.generation_dispatch_markers; drop function public.guard_generation_dispatch_marker();` **destroys all dispatch evidence**; after that every replay must be treated as reconciliation-required. Export first. Never drop while any reservation is unsettled.

## 3. What applying it does NOT switch on
Nothing mounts the ledger or the reconciler. `productionComposition` is unchanged; there is no route and no sweeper. The reconciler additionally needs a trusted `evidenceVerifier` (provider-attested outcome); none ships in this repository, so `resolve` is unavailable by design until a verifier is separately reviewed. Mounting the ledger requires the SAME ledger object (or `bindingId`) on the billing orchestrator and the video provider guard; the router refuses to start otherwise.

## 4. Stop conditions
The preflight finds an existing `generation_dispatch_markers`; any earlier unapplied migration; row counts change on other tables; any role other than the owner can read or write the table.
