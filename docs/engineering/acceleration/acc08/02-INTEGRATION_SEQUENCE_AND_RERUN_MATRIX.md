# Consolidated source integration sequence and rerun matrix (BG-ACC08; prepared, nothing pushed or merged)

Rule: reuse accepted exact-head evidence; rerun only what a changed dependency touches; one hosted CI run per stable consolidated head.

## Sequence
| Step | Candidate | Base | Status | Gate |
|---|---|---|---|---|
| 0 | #333 `4976ec53…` | #322 chain | independent source PASS; hosted run 47341223407 3/3 | accepted |
| 1 | #334 `b1a72126…` | #333 | independent source PASS; merges cleanly (4 files) | integrate into successor `acc05/integration-candidate-2` only with approval to push a new integration ref |
| 2 | #335 docs `b4c82598…` | #333 | CI green | docs only; fold with step 1 |
| 3 | ACC08 docs/tests (this PR) | #335 | CI to run once | docs + 1 test file; no runtime change |
| 4 | #336/#337 Option B | #333 | **separate**, review pending; 47th migration; capture OFF | independent review; A-03 addendum; founder approvals; not part of founder rehearsal |
| 5 | #270→#273→#276 A0/A1 | #333 (clean) | gated package | A0/A1 unlock decision |
| 6 | #272 | main | content carried into #336 (re-versioned); **held**, not closed | founder disposition after #336 accepted |
| 7 | #271 | main | content carried by #334 | close only by explicit Codex/founder decision after step 1 |
| 8 | #280 | main | draft canon amendment | founder approval |
| 9 | WEB `45e807ba…` (+`50774cd`) | WEB main | not on GitHub; bundle inaccessible; **not reconstructed** | exact-head review when accessible via an approved route |

## Rerun matrix (by changed dependency)
| Change | Must rerun | Need not rerun |
|---|---|---|
| Step 1 (#334 → #333): `src/media-intake/service.js` | media-intake/inspector files (18 files), `generation-quotes.integration` (PG17), `fonzo-acceptance.postgres` — already run on the merged tree (136/0/1, 72/72, 5/5); rerun only if the head moves | full suite, migration rehearsal, offline Fonzo proofs |
| Step 3 (docs + `acc08-billing-negative`) | that test file only (2/2) | everything else |
| Step 4 (migration 47) | `rehearse-migrations`, early-access PG tests (serial), role-evidence test, #326 profile test | #333 suites |
| Step 5 | five A1 test files (116/116 earlier) | rest |
| Any change to `src/billing/**` | `stripe-billing*`, `postgres-billing.integration`, `acc08-billing-negative` | media |
| Any change to `supabase/migrations/**` | migration rehearsal on PG17; manifest chain hash check | non-DB suites |
| WEB candidate moves | WEB review items (Codex/WEB), contract tests for #90/#98 | API |

Dependencies: step 1 before any hosted-founder claim; step 4 independent of 1–3; step 9 independent of API steps; 9 December offline demonstration depends only on steps 0–2 plus the WEB review gate.
