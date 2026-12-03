# ACC-04 cumulative source acceptance packet — API #314 (`f51d85a00e7ae34b493bc1bdbd3f9fe606709606`)

Status: **prepared for independent review; no acceptance is claimed.** Source-only. Does not authorise merge, deployment, migration, spend, Stripe or publication. A0/A1 LOCKED, A2 HOLD, £0 incremental spend.

Ancestry (each PR is stacked on the previous; no historical head rewritten): #310 `8909bd66` (frozen baseline) → #311 `3bd82364` → #312 `5b3c4274` → #313 `2c89721f` → #314 `f51d85a0`. Codex independent verdicts: #312 REQUEST CHANGES (Veo reference length), closed by #314; PASS on the #313 text delta and on the #314 delta. Hosted CI SUCCESS 3/3 on #311 (47186106191), #312 (47225040246) and #314 (47229077924); #313's own hosted run is not recorded here.

## 1. What each step added (net change vs the frozen baseline: 14 files, +618/-56)
| PR | Defect closed | Source |
|---|---|---|
| #311 | Image and text generation had no durable pre-dispatch identity (video-only protection) | `createDispatchScope`/`assertSharedDispatchLedger` in `src/generation-billing/dispatch.js`; image and text services and routers; startup refuses a half-configured ledger |
| #312 | Provider accepted one video submission, record write failed, replay returned a queued row: one submission, zero debits, one held reservation | `VideoGenerationService.recoverAccepted` (marker-bound, provider-status-confirmed repair; never resubmits) |
| #313 | Strategy call returned, draft call refused: whole job marked rejected and credits released | stage-aware scope: refusal after a returned stage → ambiguous, reservation held |
| #314 | Veo accepted a 205-char operation name; ledger kept only 200, so recovery had no reference | reference limit 1..1000 in validator and draft migration item 7; A-03 addendum amended |

## 2. Existing evidence to reuse (not repeated)
| Evidence | Result |
|---|---|
| ACC-03 baseline: hosted 3/3, PG17 2128 tests, 46-migration chain `92a2f2573827781456e36cd72bd71be58dbb1e7bdd646ce2f6deca227f4d732e`, 54 checks, journey 8/8, mutations 16/16 | preserved at `8909bd66`; not rerun |
| #311 targeted: `acc04-c2-image-text-dispatch` (18 incl. #313 tests); full local suite at #311: 1832 tests / 1820 pass / 0 fail / 12 skipped | agent-executed |
| #312 targeted: `acc04-p0-video-accepted-recovery` 6; PG17 durable test; full suite with PG17: 2150 / 2141 pass / 0 fail / 9 skipped | agent-executed; Codex reproduced (6 + 2 PG17 incl. DB restart) |
| #313 mutation: removing the stage guard fails 2 tests; affected suites 124/0 | agent-executed; Codex PASS on text delta |
| #314: `acc04-veo-operation-reference` 5; PG17 file 11/11 with real container restart (`TEST_DB_RESTART_CMD`); targeted 103/0; mutation (limit back to 200) fails | Codex reproduced 5 + 5 PG17.12 |
| Hosted CI | #311, #312, #314 SUCCESS (above). No full #314-head suite or PG17 migration rehearsal was run by the agent beyond what hosted CI ran. |

Gaps in evidence, stated plainly: the cumulative head has had hosted CI and Codex targeted probes, but no single combined agent-run full suite at `f51d85a0`; the migration-chain hash for the 46-migration rehearsal changes because migration item 7 was edited (sha256 now `ecc77ed3eb389fd933ce0a910a74d6388870fdcd46b818401e218faedbf3b105`, baseline `29c4a30ac41be0a53a8d7b21cd37c69c01f96a335296e2e5b8880541b789911a`); the chain value must be recomputed before any A-03 approval references it.

## 3. Source defects vs unaccepted runtime/commercial dependencies
**Source (closed in this stack):** image/text marker protection; accepted-video recovery; text partial-dispatch accounting; operation-reference limit.

**Source follow-ons, not closed here (separate branches):** C3 evidence verifier and reconciler composition (#315, draft, not mounted); C4 creative intelligence wiring (#316, draft, closed by default); C5 quality-assurance operational preparation, C6 role/RLS tooling, C7 media runtime readiness: not started. Text original-result recovery after an accepted dispatch (replay returns 409 with `generation_id`).

**Runtime/commercial dependencies (cannot be closed by source):**
1. Mounting the dispatch ledger and reconciler in `createProductionApp` (no ledger or reconciler is mounted today; `premiumComposition.js:99` and `index.js:360` still construct `VideoGenerationService` without `dispatchGuard`). The behaviour above is only active where a ledger is composed.
2. A-03 migration approval, including item 7 (`generation_dispatch_markers`); target-schema inventory first; if the marker table already exists with the 200 constraint an additive migration is needed.
3. Verified restorable backup, role/RLS evidence on the target (see activation evidence pack).
4. A-01/A-07 real-host sandbox diagnostics; A-05 deployment prerequisites.
5. A real `resolveProviderKey`/job loader and founder-approved minimum age for reconciliation.
6. Text local-validation cost allocation (separate decision: see `TEXT_VALIDATION_COST_ALLOCATION_DECISION.md`).

## 4. Requested verdicts (distinct)
- **Source verdict** on the #310→#314 ancestry as a cumulative candidate (no runtime claim).
- **Runtime-readiness verdict**: expected NOT READY until items 1-5 of section 3 are evidenced.
