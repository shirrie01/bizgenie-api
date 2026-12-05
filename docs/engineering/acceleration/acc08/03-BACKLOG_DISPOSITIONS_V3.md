# Historical backlog dispositions V3 (BG-ACC08, 2026-12-05)

Evidence-backed; no PR is closed, merged or marked superseded by this document. 'Incorporated' = head commit is an ancestor of #333 `4976ec53…` (`git merge-base --is-ancestor`). Supplements `BACKLOG_RECONCILIATION.md` and `BACKLOG_RECONCILIATION_V2.md`.

## 1. Open API PRs (45)

Classes: incorporated 36 (incl. #332, #333) · separate accepted candidate 1 (#334) · docs 1 (#335) · patch-equivalent/carried 1 (#271) · held/carried 1 (#272) · separate gated A0/A1 stack 3 (#270,#273,#276) · Option B review pending 2 (#336,#337). Genuinely unfinished (open work, not yet accepted): #336/#337 (review), #272 (disposition), A0/A1 stack (founder unlock). Deferred: #280 Amendment A. Superseded: 0 (none claimed).

| PR | Head | Class | Next action |
|---|---|---|---|
| #268 | `101930e2` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #270 | `d3383394` | Separate gated (A0 deployment tooling) | Hold open; moves with #273/#276; founder A0/A1 unlock decision |
| #271 | `72be72cd` | Patch-equivalent carried by #334 (2 of 3 commits patch-equivalent; 3rd differs only by the excluded node_modules symlink) | Keep open until #334 is integrated and Codex confirms parity; explicit close decision |
| #272 | `fa0d2706` | Separate / held; content carried by #336 (re-versioned 47th migration) | Keep open; founder disposition after #336 independent acceptance |
| #273 | `66ef6e9e` | Separate gated (A1 profile, stacked on #270) | Moves with #270 |
| #275 | `288de680` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #276 | `459999ef` | Separate gated (A1 campaign runner, stacked on #273) | Moves with #270; stack merges cleanly onto #333, 116/116 |
| #278 | `ac7cb653` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #279 | `1d4d43db` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #280 | `8f348b68` | Incorporated in #333 as DRAFT (docs); Amendment A not in force | Keep open; founder approval of Amendment A |
| #281 | `565358e6` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #282 | `8163cd0c` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #283 | `3cf1ae37` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #284 | `a01ee70e` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #306 | `b7b34518` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #307 | `538923ec` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #308 | `57fac4ad` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #310 | `8909bd66` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #311 | `3bd82364` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #312 | `5b3c4274` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #313 | `2c89721f` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #314 | `f51d85a0` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #315 | `e42730d8` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #316 | `7ce69ba8` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #317 | `ebe5cd88` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #318 | `90540bc6` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #319 | `fa3fda3a` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #320 | `ec13308e` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #321 | `94ee214e` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #322 | `f6307783` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #323 | `b2510ec8` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #324 | `bfbd93aa` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #325 | `1bf04e1d` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #326 | `82639ab3` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #327 | `11277a25` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #328 | `26d84696` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #329 | `0a26f71b` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #330 | `2055d536` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #331 | `14294ae2` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #332 | `48e117bc` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #333 | `4976ec53` | Incorporated in #333 (ancestor) | None; no action; kept open as lineage until founder/Codex decides on closure |
| #334 | `b1a72126` | Accepted separate candidate (source PASS) | Integrate with next consolidated run (approval needed) |
| #335 | `b4c82598` | Documentation (CI green) | Fold with #334 successor |
| #336 | `1c986b79` | Option B isolated candidate; review pending | Independent review; not in founder rehearsal |
| #337 | `d7021d06` | Option B gap closure (draft, CI 3/3) | Independent review with #336 |

## 2. Closed-unmerged API PRs (26) — not in main
Head is not an ancestor of main or of #333 for any of the 26. Evidence by `git cherry` (patch-id) against #333 and file-path presence: stack members #208–#215 are fully patch-matched (0 unmatched commits vs #333, except #207 with 1). The remaining stack tips carry commits not patch-identical to #333, but **every non-doc file they touched exists in #333** (in later reworked form: reference ingestion, preview delivery, social connectors incl. LinkedIn/TikTok, workspace onboarding, calendar projection); that is **path-level evidence only, not proof of equivalence**, so none is declared superseded. Only #231 (BG-017C-07 read-only pool diagnostic proposal, 3 files absent from #333, docs/proposal) has content with no counterpart.

| PR | Closed | Unmatched commits vs #333 | Disposition |
|---|---|---|---|
| #231 | 2026-11-13 | 4 | Deferred: proposal docs not in #333; revive only if the pool diagnostic is requested |
| #230 | 2026-11-13 | 30 | Closed historical stack member; touched files exist in #333 (reworked); not declared superseded |
| #229 | 2026-11-13 | 30 | Closed historical stack member; touched files exist in #333 (reworked); not declared superseded |
| #228 | 2026-11-13 | 30 | Closed historical stack member; touched files exist in #333 (reworked); not declared superseded |
| #227 | 2026-11-13 | 25 | Closed historical; social OAuth connectors exist in #333 (`src/social-connectors`) in reworked form; confirm parity before any revival |
| #226 | 2026-11-13 | 28 | Closed historical stack member; touched files exist in #333 (reworked); not declared superseded |
| #225 | 2026-11-13 | 25 | Closed historical stack member; touched files exist in #333 (reworked); not declared superseded |
| #224 | 2026-11-13 | 25 | Closed historical; social OAuth connectors exist in #333 (`src/social-connectors`) in reworked form; confirm parity before any revival |
| #223 | 2026-11-13 | 25 | Closed historical stack member; touched files exist in #333 (reworked); not declared superseded |
| #222 | 2026-11-13 | 25 | Closed historical stack member; touched files exist in #333 (reworked); not declared superseded |
| #221 | 2026-11-13 | 25 | Closed historical stack member; touched files exist in #333 (reworked); not declared superseded |
| #220 | 2026-11-13 | 26 | Closed historical stack member; touched files exist in #333 (reworked); not declared superseded |
| #219 | 2026-11-13 | 13 | Closed historical stack member; touched files exist in #333 (reworked); not declared superseded |
| #218 | 2026-11-13 | 11 | Closed historical stack member; touched files exist in #333 (reworked); not declared superseded |
| #217 | 2026-11-13 | 7 | Closed historical stack member; touched files exist in #333 (reworked); not declared superseded |
| #216 | 2026-11-13 | 4 | Closed historical stack member; touched files exist in #333 (reworked); not declared superseded |
| #215 | 2026-11-13 | 0 | Patch-equivalent to content in #333 (all commits matched) |
| #214 | 2026-11-13 | 0 | Patch-equivalent to content in #333 (all commits matched) |
| #213 | 2026-11-13 | 0 | Patch-equivalent to content in #333 (all commits matched) |
| #212 | 2026-11-12 | 0 | Patch-equivalent to content in #333 (all commits matched) |
| #211 | 2026-11-12 | 0 | Patch-equivalent to content in #333 (all commits matched) |
| #210 | 2026-11-12 | 0 | Patch-equivalent to content in #333 (all commits matched) |
| #209 | 2026-11-12 | 0 | Patch-equivalent to content in #333 (all commits matched) |
| #208 | 2026-11-12 | 0 | Patch-equivalent to content in #333 (all commits matched) |
| #207 | 2026-11-12 | 1 | Closed historical stack member; touched files exist in #333 (reworked); not declared superseded |
| #189 | 2026-11-13 | 6 | Closed historical; hybrid reference ingestion exists in #333 in reworked form; confirm parity |

Distinct unmatched commits across the stack tips: 41 (union). Recommended: one Codex spot-check of parity for the social OAuth (#224/#227) and Hybrid UGC (#189) work before the founder decides whether any is genuinely unfinished; until then they are **deferred, not superseded**.

## 3. WEB (8 open drafts) — unchanged from V2 §3
#90 and #96 conflict (Option A vs B); #95⊂#97⊂#98; #99⊂#100⊂#101. Candidate `45e807ba` not accessible; not reconstructed.
