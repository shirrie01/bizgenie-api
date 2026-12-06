# Canonical backlog disposition V4 (BG-ACC10, 2026-12-06; live inventory)

Live inventory at generation: 49 open API PRs (the 48 in #191 comment 7458165381 plus draft #341 opened this sweep) and 8 open WEB PRs. They are **not** independent features: 39 API PRs are ancestors of accepted #339. Evidence is mechanical (`git merge-base --is-ancestor`, `git cherry`, changed-path classes, check-run conclusions on each exact head). **No PR is closed, merged, relabelled or marked superseded by this document.** Review state means what #191 records, not what ancestry implies: an ancestor is covered by the consolidated #339 PASS, not individually re-reviewed.

Supplements `BACKLOG_RECONCILIATION.md`, `BACKLOG_RECONCILIATION_V2.md`, `acc08/03-BACKLOG_DISPOSITIONS_V3.md` (closed-unmerged analysis, 26 PRs, unchanged).

## 1. API — not ancestors of #339 (10)

| PR | Head | Base | CI (exact head) | Unmatched commits vs #339 | Changes | Class | Review | Reuse / safe to prepare |
|---|---|---|---|---|---|---|---|---|
| #341 | `ec54e393` | acc09/legacy-dispatch-boundary | null 2,success 1 | 3 commits / 5 files | cost/runtime | Separate future work: serving fail-closed hardening | Independent review pending (Codex); stacked on #340 | Behaviour change: serving refuses legacy dispatch unless opted in outside production |
| #340 | `86500cc8` | acc08/integration-candidate-2 | success 3 | 1 commits / 2 files | cost/runtime | Separate source-only correction (casing) | Independent review PENDING (Codex) | Runtime boundary; cost safety |
| #337 | `d7021d06` | acc07/early-access-b | success 3 | 3 commits / 22 files | runtime/schema | Option B isolated draft (gap closure on #336) | Independent review PENDING | 47th migration, security, privacy; capture OFF |
| #336 | `1c986b79` | acc05/integration-candidate | success 3 | 2 commits / 13 files | runtime/schema | Option B isolated draft (includes #272 content, re-versioned) | Independent review PENDING; integration on HOLD | 47th migration, RLS, retention; capture OFF |
| #335 | `b4c82598` | acc05/integration-candidate | success 3 | 3 commits / 3 files | docs/tests only | Docs/backlog (historical dispositions V2) | CI green; docs only; not independently reviewed as a verdict | docs |
| #276 | `459999ef` | bg-release08-a1a2-prep | success 2 | 33 commits / 41 files | scripts/docs | Separate gated: A1 campaign runner (stack #270->#273->#276) | Not reviewed in ACC-05..09; A1 LOCKED | scripts/runbooks |
| #273 | `66ef6e9e` | bg-founder-release-08-activation | success 2 | 31 commits / 37 files | scripts/docs | Separate gated: A1 profile scripts (stack) | Not independently reviewed; A1 LOCKED | scripts/runbooks |
| #272 | `fa0d2706` | main | success 2 | 1 commits / 8 files | runtime/schema | Held: early-access intake (content carried by #336; migration needs re-version) | Not independently reviewed on main base | schema, privacy |
| #271 | `72be72cd` | main | success 2 | 1 commits / 5 files | runtime | Patch-equivalent carried by #334 (2 of 3 commits identical; 3rd differs only by the excluded node_modules symlink) | Carried content PASS via #334 | runtime (scanner gating) |
| #270 | `d3383394` | main | success 2 | 24 commits / 22 files | scripts/docs | Separate gated: A0 deployment tooling | Not independently reviewed; A0 LOCKED | scripts/docs |

## 2. API — ancestors of accepted #339 (39): incorporated, no action

| PR | Head | Base | CI | Review | Title |
|---|---|---|---|---|---|
| #268 | `101930e2` | main | success 2 | Covered by consolidated #339 PASS (ancestry) | BG-FOUNDER-RELEASE-06 — authoritative staging release handoff (docs on |
| #275 | `288de680` | main | success 2 | Covered by consolidated #339 PASS (ancestry) | BG-CREATIVE-ACTIVATION-01: hybrid compositor, creative mix, brand cons |
| #278 | `ac7cb653` | main | success 2 | Covered by consolidated #339 PASS (ancestry) | BG-CREATIVE-QUALITY-GATE-01: agency-grade acceptance record, creative  |
| #279 | `1d4d43db` | bg-creative-activation-01 | success 2 | Covered by consolidated #339 PASS (ancestry) | BG-CREATIVE-HERO-PACKSHOT-01: centred animated hero packshot for the h |
| #280 | `8f348b68` | main | success 2 | Covered by consolidated #339 PASS (ancestry) | BG-CANONICAL-CONSOLIDATION-01: intelligence reconciliation matrix (doc |
| #281 | `565358e6` | main | success 2 | Covered by consolidated #339 PASS (ancestry) | BG-SANDBOX-PROBE-01: read-only bubblewrap capability probe and image C |
| #282 | `8163cd0c` | main | success 2 | Covered by consolidated #339 PASS (ancestry) | BG-SANDBOX-FIX-02: /etc/alternatives read-only bind for the hardened m |
| #283 | `3cf1ae37` | main | success 2 | Covered by consolidated #339 PASS (ancestry) | BG-CREATIVE-INTELLIGENCE-02: Reference Studio, Benchmark Lab and Radar |
| #284 | `a01ee70e` | main | success 2 | Covered by consolidated #339 PASS (ancestry) | BG-ACCELERATION-01 IC-0: integration candidate (draft, never merged to |
| #306 | `b7b34518` | integration/acc-01 | success 4 | Covered by consolidated #339 PASS (ancestry) | BG-ACC-02 FD-01 and FD-02 exact source correction |
| #307 | `538923ec` | integration/acc-01 | success 3 | Covered by consolidated #339 PASS (ancestry) | BG-ACC-02: integration candidate (source only, DRAFT, do not merge) |
| #308 | `57fac4ad` | bg/acc02/fd01-fd02 | success 7 | Covered by consolidated #339 PASS (ancestry) | BG-ACC02: commercial defect closure corrections (DRAFT, on top of #306 |
| #310 | `8909bd66` | integration/acc-01 | success 3 | Covered by consolidated #339 PASS (ancestry) | BG-ACC-03 combined assurance and commercial acceptance candidate |
| #311 | `3bd82364` | integration/acc-03 | success 6 | Covered by consolidated #339 PASS (ancestry) | ACC-04 C2: durable dispatch markers for image and text generation (dra |
| #312 | `5b3c4274` | acc04/c2-image-text-dispatch | success 6 | Covered by consolidated #339 PASS (ancestry) | ACC-04 P0: recover accepted video operation after record-write failure |
| #313 | `2c89721f` | acc04/c2-video-accepted-recovery | success 6 | Covered by consolidated #339 PASS (ancestry) | ACC-04 P0: stage-aware text dispatch accounting (draft, stacked on #31 |
| #314 | `f51d85a0` | acc04/c2-text-partial-dispatch | success 6 | Covered by consolidated #339 PASS (ancestry) | ACC-04 P0: dispatch operation reference limit 1000 for Veo (draft, sta |
| #315 | `e42730d8` | acc04/c2-dispatch-ref-length | success 6 | Covered by consolidated #339 PASS (ancestry) | ACC-04 C3: provider evidence verifier and closed-by-default reconcilia |
| #316 | `7ce69ba8` | integration/acc-03 | success 6 | Covered by consolidated #339 PASS (ancestry) | ACC-04 C4: closed-by-default creative intelligence production wiring ( |
| #317 | `ebe5cd88` | acc04/c2-dispatch-ref-length | success 3 | Covered by consolidated #339 PASS (ancestry) | ACC-04: cumulative acceptance packet, cost decision, activation eviden |
| #318 | `90540bc6` | acc04/c3-evidence-verifier | success 6 | Covered by consolidated #339 PASS (ancestry) | ACC-04 C3: closed-by-default production composition of ledger and reco |
| #319 | `fa3fda3a` | acc04/c3-production-composition | success 6 | Covered by consolidated #339 PASS (ancestry) | ACC-04 C3: stable proof identity, persisted-output gate, premium text  |
| #320 | `ec13308e` | acc04/c3-runtime-closure | success 3 | Covered by consolidated #339 PASS (ancestry) | ACC-04 C3: recovery after settlement + quoted-worker guard (draft, sta |
| #321 | `94ee214e` | acc04/c3-recovery-after-settlement | success 3 | Covered by consolidated #339 PASS (ancestry) | ACC-04 C3: authoritative video asset proof before debit (draft, stacke |
| #322 | `f6307783` | acc04/c3-asset-proof | success 3 | Covered by consolidated #339 PASS (ancestry) | ACC-05 C3: pinned-generation byte proof + settlement fence (draft, sta |
| #323 | `b2510ec8` | acc05/c3-byte-fence | success 3 | Covered by consolidated #339 PASS (ancestry) | ACC-05: BG-COST-ALLOCATION-20261204 local strategy rejection non-charg |
| #324 | `bfbd93aa` | acc05/c3-byte-fence | success 3 | Covered by consolidated #339 PASS (ancestry) | ACC-05: durable quoted-text result recovery (draft, stacked on #322) |
| #325 | `1bf04e1d` | acc05/c3-byte-fence | success 3 | Covered by consolidated #339 PASS (ancestry) | ACC-05 C8/C9: founder activation sequence and commercial readiness reg |
| #326 | `82639ab3` | acc05/c3-byte-fence | success 3 | Covered by consolidated #339 PASS (ancestry) | ACC-05 C6: runtime role evidence tooling (draft) |
| #327 | `11277a25` | acc05/c3-byte-fence | success 3 | Covered by consolidated #339 PASS (ancestry) | ACC-05 C5: optional per-evaluator-kind evidence TTL map (draft) |
| #328 | `26d84696` | acc05/c3-byte-fence | success 3 | Covered by consolidated #339 PASS (ancestry) | ACC-05 C7: source-only readiness packet (draft) |
| #329 | `0a26f71b` | acc05/c3-byte-fence | success 3 | Covered by consolidated #339 PASS (ancestry) | ACC-05 A-03: source-only readiness packet (draft) |
| #330 | `2055d536` | acc05/c3-byte-fence | success 3 | Covered by consolidated #339 PASS (ancestry) | ACC-05 founder journey: connected credit and media delivery chain on P |
| #331 | `14294ae2` | acc05/c3-byte-fence | success 3 | Covered by consolidated #339 PASS (ancestry) | ACC-05: provisional BG-CI capability crosswalk (draft, docs only) |
| #332 | `48e117bc` | acc05/c3-byte-fence | success 3 | Covered by consolidated #339 PASS (ancestry) | BG-ACC05: open API PR reconciliation and integration plan (docs only) |
| #333 | `4976ec53` | acc05/c3-byte-fence | success 3 | PASS (independent) | BG-ACC05: consolidated isolated integration candidate (draft, not for  |
| #334 | `b1a72126` | acc05/integration-candidate | success 3 | PASS (independent) | BG-ACC05: #271 scanner-gating change for targeted review (draft) |
| #338 | `03f08d92` | acc05/integration-candidate | success 3 | PASS (independent re-review) | BG-ACC08: provision zero-balance credit account for verified Stripe cu |
| #339 | `65c57fa5` | acc05/integration-candidate | success 3 | PASS (independent, source-only) | BG-ACC08: consolidated founder candidate #333 + #334 + #338 (draft, is |

Class counts: incorporated 39 (accepted ancestors #333/#334/#338/#339 plus 35 earlier stacked drafts) · separate source-only correction 1 (#340) · future hardening 1 (#341) · Option B isolated 2 (#336, #337) · docs 1 (#335) · patch-equivalent carried 1 (#271) · held 1 (#272) · gated A0/A1 stack 3 (#270, #273, #276). Superseded: 0. Genuinely missing: 0 in API.

## 3. Attention list from the request
- **Accepted/consolidated:** #333, #334, #338, #339 PASS; #340 pending review; #341 stacked, pending review.
- **Acquisition:** #336/#337 isolated; #272 held (content in #336); #335 docs. WEB #90 (paid-beta, Option A baseline) and #96 (early-access, Option B) conflict in 5 files; resolution plan in `option-b/03-DUAL-CONTRACT-INTEGRATION-PLAN.md` (PR #337), not executed.
- **Creative intelligence (#275, #278, #279, #280, #283, #316, #327, #331):** all ancestors of #339 (incorporated). #280 is a DRAFT canon amendment inside #339 (Amendment A not in force). Their gaps are the open S2 items (roster, thresholds, licence resolver, prices), not missing source.
- **Operational acceptance (#270/#273/#276 not in #339; #325, #326, #328, #329 are ancestors):** the A0/A1 stack stays a gated package; readiness packets are incorporated.
- **Earlier recovery (#306–#324, #330, #310, #284, #307, #308):** ancestors; incorporated.

## 4. Safe preparation for future integration (source-only, none executed)
1. Next consolidated head after #340/#341 review: merge #340, then #341, onto #339 in a new isolated branch; rerun only the five execution-policy files, the acc09/acc10 suites and the container smoke; one hosted CI run.
2. Option B (#336/#337) after independent review, with the A-03 addendum; never automatic.
3. A0/A1 stack only after a founder unlock decision.
4. Closing or relabelling any historical PR needs an explicit founder/Codex decision per PR; this document recommends none.

## 5. WEB (8 open) — canonical state
| PR | Head | Base | CI | Files / commits vs main | Class |
|---|---|---|---|---|---|
| #90 | `b17e4b5b` | main | success 8 | 13 / 1 | Option A baseline: public form to existing paid-beta route. Conflicts with #96 |
| #95 | `98585c21` | main | success 6 | 11 / 4 | ancestor of #97 and #98 |
| #96 | `500c512c` | main | success 8 | 20 / 2 | Option B: early-access receipt (pairs API #272/#336). Conflicts with #90 |
| #97 | `0b4df0dc` | main | success 6 | 11 / 6 | contained in #98 |
| #98 | `07e702a7` | main | success 6 | 16 / 7 | pinned fail-closed campaign create; contains #95, #97 |
| #99 | `7dbd944c` | main | success 6 | 2 / 1 | Insights scope; in #100 and #101 |
| #100 | `780bf32f` | main | failure 6 (inherited premium-browser), success 17 | 3 / 5 | freeze; contains #99 |
| #101 | `9ecf0f8c` | `bg/accel/h-sweep-checkpoint` (#100) | success 18 | 4 / 6 | premium mocked browser correction; contains #99, #100 |

Independent review: none of these is recorded as an independent PASS in this document; Codex's candidate `45e807ba` (with `50774cd` and the visibility correction) is the reviewed artefact and is **not on GitHub**.

## 6. WEB candidate recovery result (C1)
Searched: every git repository on this machine (`/home/user/work/bizgenie-web`, `/home/user/work/bizgenie-api`, scratch clones, `/tmp/adv1b/*`), reflogs, `git fsck --lost-found`, all `*.bundle` and `*45e807b*` filenames, session transcripts, Google Drive, and the canonical WEB repository (REST 422 for both commits). `45e807ba…` and `50774cd` are genuinely unavailable here; the local WEB clone's HEAD is `07e702a` (#98). The original cannot be recovered by this session. **Nothing was reconstructed.**

### Bounded replacement WEB candidate proposal (NOT a substitute for the original)
- Base: `bg/accel/h-sweep-checkpoint` (#100) -> #101 `9ecf0f8c`, which already carries #99/#100 and the premium mocked-browser correction.
- Add #98 `07e702a7` (carries #95/#97) and #90 `b17e4b5b`: dry-run predicted textually clean (V2 §3). Keep #96 `500c512c` separate (conflicts with #90 in 5 files).
- Known-defect delta that would need NEW source: the quote/generate/confirm visibility correction (cause not established by me; it is Codex's lane). Estimated new surface: a small WEB change plus its tests.
- Differences from the original: unknown commits `45e807ba`/`50774cd` and the visibility fix would be re-authored, so none of the earlier independent evidence transfers.
- Independent review cost: a full exact-head review (ancestry, auth, tenant isolation, feature gates, browser run), not a delta review, plus a rerun of the connected Fonzo UI rehearsal. Recommended only if the original cannot be published by the 9 December cut-off.
