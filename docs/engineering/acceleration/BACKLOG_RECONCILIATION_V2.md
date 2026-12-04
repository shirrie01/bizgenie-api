# Historical backlog reconciliation V2 (BG-ACC06, 2026-12-04) — API refresh, WEB inventory, dispositions

Supplements `BACKLOG_RECONCILIATION.md` and `INTEGRATION_MANIFEST.md` (does not replace them). Source-only. A0/A1 LOCKED. A2 HOLD. £0. No PR is closed, merged or marked superseded by this document.

## 1. Accepted baselines preserved
- API #333 `4976ec531808fb819bcf8e38cb94b2c4636e481d`: independent source PASS (#191 comment 7412836323); hosted run 47341223407 3/3. Not re-run.
- API #334 `b1a72126ed7efb3b0c906e2f1a47b28bdbc3e46e`: independent source PASS, separate candidate.
- WEB `45e807ba089a57323edf1dd696e59391ff470bc8`: Codex local browser PASS; **independent integration review outstanding**. See §3.

## 2. API inventory refresh (snapshot: 42 open API drafts = the 39 earlier + #332, #333, #334)
Ancestry against #333 (`git merge-base --is-ancestor`): **36 ancestors** (the 34 manifest inclusions, #332 and #333 itself); **6 not in #333**: #334, #270, #271, #272, #273, #276 (all verified present and intact on their branches). Counts by class: incorporated in #333 36; separate accepted candidate 1 (#334); operationally gated 3 (#270→#273→#276); outstanding source change 2 (#271 carried by #334; #272 held). Superseded 0, unresolved 0. Per-PR heads, base, CI, purpose and verdict-line pointers remain in `BACKLOG_RECONCILIATION.md` §2 (unchanged heads except #323 `b2510ec8`, #331 `14294ae2`, #332 `48e117bc`).

### 2.1 #334 → #333 integration recommendation
- Dry-run merge of #334 into #333: **clean, no conflicts**. Net change 4 files: `src/media-intake/service.js` (1 line: scanner failure/deadline → `INSPECTION_UNAVAILABLE`), `docs/launch/BG_COMMERCIAL_LAUNCH_CLOSURE_02.md`, `test/media-intake-scanner-gating.test.js`, `test/launch-catalogue-configuration.test.js`.
- Affected tests run on the merged tree (changed dependency: `service.js`): 18 media-intake/inspector-related files 136 pass/0 fail/1 skipped; `generation-quotes.integration` 72/72 and `fonzo-acceptance.postgres` 5/5 on disposable PG17. Broad suites not repeated.
- Patch-equivalence with #271: two of the three #334 commits are patch-equivalent to #271 commits (`d508bd9`≈`eb703bc`, `b1a72126`≈`72be72cd`); the third differs only because the `node_modules` symlink is excluded.
- **Recommendation:** integrate #334 into a successor of #333 only together with the next consolidated CI run (one hosted run for all pending integrations, to avoid duplicate CI). Keep #271 open until Codex confirms #334 carries its intended content; then #271 may be closed by an explicit founder/Codex decision — not silently.

### 2.2 Disposition recommendations (decisions are the founder's)
| PR | State | Recommendation | Dependency / owner | Next action |
|---|---|---|---|---|
| #270 | A0 deployment tooling (24 commits); not in #333; absent source verified | **Hold open, separate gated package.** Do not integrate into the API candidate. Not superseded by C8: C8 is a sequence document, #270 is executable tooling | A0/A1 unlock decision; founder / ChatGPT | Founder decides: retain as lineage vs unlock when A0 is requested |
| #273 | A1 profile scripts/runbooks stacked on #270 | As #270 (must move together) | as #270 | as #270 |
| #276 | A1 campaign runner stacked on #273 | As #270. Evidence: stack #270→#273→#276 merges cleanly onto #333 and its five test files pass 116/116 (no network) | as #270 | as #270 |
| #271 | Scanner-gating source | Carried by #334 (source PASS). Close only after #334 is integrated and Codex confirms content parity | Codex review; founder | Integrate #334 with the next consolidated run |
| #272 | Early-access intake + 47th migration `20261126140000` + `index.js` hooks | **Hold out.** Needs founder scope decision (350 pre-launch sign-ups and staged 10/20 invitations depend on it); migration is out of order against the A-03 46-file chain, so adopting it needs a revised manifest, restored-copy rehearsal and separate migration gate. WEB #96 (website early-access receipt) is the paired customer surface | Founder scope; A-03 revision; Codex WEB | Founder: approve scope or defer; if approved Claude prepares manifest revision |
| #280 | Canon reconciliation + Canon Amendment A **DRAFT** (docs) | Already in #333 as draft; keep open; Amendment A is not in force until founder approves | Founder/Canon | Founder approval or amendment |

## 3. WEB inventory (`shirrie01/bizgenie-web`, main `18119b3f`; 8 open drafts verified by API listing)
| PR | Head | Base | Hosted checks | Ancestry / overlap | Verdict-line mentions in #191 | Notes |
|---|---|---|---|---|---|---|
| #90 | `b17e4b5b` | main | 8 success | conflicts with #96 (`site/assets/site.js`, `site/config.mjs`, QA) | none found | public lead-capture reconciliation; in Codex candidate |
| #95 | `98585c21` | main | 6 success | ancestor of #97 and #98 | 7204872982, 7242451783, 7242604005 | opt-in release profile |
| #96 | `500c512c` | main | 8 success | conflicts with #90 | 7204872982, 7205088849 | early-access website receipt; paired with API #272; not mentioned in Codex's candidate description (#90/#98) |
| #97 | `0b4df0dc` | main | 6 success | ⊂ #98 | 7242950775 | stage-aware gate |
| #98 | `07e702a7` | main | 6 success | contains #95, #97 | 7295052113, 7324490270 | pinned fail-closed campaign create; in Codex candidate |
| #99 | `7dbd944c` | main | 6 success | ⊂ #100 ⊂ #101 | 7355090342, 7360638983 | Insights workspace scope |
| #100 | `780bf32f` | main | 17 success, 6 failure | ⊂ #101 | 7355711216, 7360638983, 7373337127 | freeze; failing premium-browser checks inherited from main (earlier record) |
| #101 | `9ecf0f8c` | #100 | 18 success | contains #99, #100 | 7389784056, 7394503169, 7409442019 | premium mocked browser correction; Codex owns |
Stacks: #95⊂#97⊂#98 and #99⊂#100⊂#101; #90 and #96 independent but mutually conflicting. Predictive only (not a review): merging #98 and #90 onto #101 is textually clean; #96 onto #101 is clean but conflicts with #90.

**Independent WEB acceptance of `45e807ba` — BLOCKED, not reviewed.** The candidate commit and the base correction `50774cd` are **not on GitHub** (API lookups return "No commit found"); no bundle exists in this environment. Per instruction I have not reconstructed the candidate. Required transfer: a `git bundle` of `45e807ba` (with `50774cd`, #90 and #98 history), or a push of those exact commits to a non-PR review branch in `bizgenie-web` with Codex's/founder's authorisation (this session was told not to push WEB). On receipt I will verify ancestry, #90/#98 integration, the `50774cd` correction, auth, tenant isolation, website intake and measurement defaults, feature gates and browser evidence, and return an exact-head verdict.

## 4. Founder-first vs phased (canonical BG-CI) — unchanged from `BG-CI-CROSSWALK.md`
Founder-first: BG-CI-01 Customer Reference Studio; BG-CI-02 Private Creative Benchmark Lab. PHASED, explicitly tracked: BG-CI-03–18. Remaining founder-first gaps (from the crosswalk): treatment persistence and visual-similarity guard (01); benchmark registry persistence, evaluator roster and `estimated_suitability` (02). Retained commercial plan items: Fonzo internal campaign, personalised demonstrations (WEB/founder content; no API requirement stated), 350 pre-launch sign-ups (waitlist count unverified; depends on #272/#96 scope), staged 10/20 early-access invitations (cohort limit of 10 enforced; no "20" stage in source), first-paying-customer plan (commercial readiness stage 11).
