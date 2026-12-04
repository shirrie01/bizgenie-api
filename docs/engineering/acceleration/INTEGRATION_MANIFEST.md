# Integrated candidate manifest (BG-ACC05 isolated integration)

Source head (pre-manifest, all source/tests/docs below): `288474978bda573aa86ffcda6fab35d98bb9c74b`. The published integrated head is this plus the commit that adds this manifest (docs only). No merge to main; A0/A1 LOCKED; A2 HOLD; £0.

Baseline: #322 `f6307783a49fdbb12fcd5bb645fb3869dca63643` (corrected C3, Codex PASS). Merge order: #324, #325, #327, #328, #329, #326, #323 (resolved), #330, #331, #316, #317 (resolved), #332, #280, #268. Every included PR head is verified as an ancestor of the source head (`git merge-base --is-ancestor`), so ancestry is preserved exactly; no squash, no rebase.

| PR | Head | Status | Disposition |
|---|---|---|---|
| #331 | `14294ae2` | INCLUDED | Included; canonical BG-CI-01–18 mapping preserved |
| #330 | `2055d536` | INCLUDED | Included; journey fixture adapted to the corrected #322 write receipt |
| #329 | `0a26f71b` | INCLUDED | Included via ancestry |
| #328 | `26d84696` | INCLUDED | Included via ancestry |
| #327 | `11277a25` | INCLUDED | Included via ancestry |
| #326 | `82639ab3` | INCLUDED | Included via ancestry |
| #325 | `1bf04e1d` | INCLUDED | Included via ancestry |
| #324 | `bfbd93aa` | INCLUDED | Included via ancestry |
| #323 | `b2510ec8` | INCLUDED | Included; doc and test regions unioned with #324 |
| #322 | `f6307783` | INCLUDED | Baseline (parent chain) |
| #321 | `94ee214e` | INCLUDED | Included via ancestry |
| #320 | `ec13308e` | INCLUDED | Included via ancestry |
| #319 | `fa3fda3a` | INCLUDED | Included via ancestry |
| #318 | `90540bc6` | INCLUDED | Included via ancestry |
| #317 | `ebe5cd88` | INCLUDED | Included; A-03 checklist conflict resolved by keeping #329 text + #317 schema inventory appendix incl. release-registry check |
| #316 | `7ce69ba8` | INCLUDED | Included; accepted C4 wiring |
| #315 | `e42730d8` | INCLUDED | Included via ancestry |
| #314 | `f51d85a0` | INCLUDED | Included via ancestry |
| #313 | `2c89721f` | INCLUDED | Included via ancestry |
| #312 | `5b3c4274` | INCLUDED | Included via ancestry |
| #311 | `3bd82364` | INCLUDED | Included via ancestry |
| #310 | `8909bd66` | INCLUDED | Included via ancestry |
| #308 | `57fac4ad` | INCLUDED | Included via ancestry |
| #307 | `538923ec` | INCLUDED | Included via ancestry |
| #306 | `b7b34518` | INCLUDED | Included via ancestry |
| #284 | `a01ee70e` | INCLUDED | Included via ancestry |
| #283 | `3cf1ae37` | INCLUDED | Included via ancestry |
| #282 | `8163cd0c` | INCLUDED | Included via ancestry |
| #281 | `565358e6` | INCLUDED | Included via ancestry |
| #280 | `8f348b68` | INCLUDED | Included as DRAFT proposal only (Canon Amendment A stays a draft; not approved Canon) |
| #279 | `1d4d43db` | INCLUDED | Included via ancestry |
| #278 | `ac7cb653` | INCLUDED | Included via ancestry |
| #276 | `459999ef` | EXCLUDED | Operationally gated package (stacked on #273); stays separate |
| #275 | `288de680` | INCLUDED | Included via ancestry |
| #273 | `66ef6e9e` | EXCLUDED | Operationally gated package (stacked on #270); stays separate |
| #272 | `fa0d2706` | EXCLUDED | Early-access intake + 47th migration; held out pending founder scope approval |
| #271 | `72be72cd` | EXCLUDED | Scanner-gating change prepared on separate branch acc05/scanner-gating-271 `b1a72126` for targeted review; node_modules symlink excluded |
| #270 | `d3383394` | EXCLUDED | Operationally gated package (A0/A1 LOCKED); stays separate |
| #268 | `101930e2` | INCLUDED | Included (docs only) |

Counts: included 34, excluded 5 of the 39 PRs open at snapshot (plus #332 created today, included).

## Conflict resolutions and findings
- #323 vs #324: both added to `COST_ALLOCATION_IMPLEMENTATION.md` and a region of `test/generation-quotes.integration.test.js`; kept both (doc concatenated under a separator; both test blocks kept). generation-quotes integration: 72/72.
- #317 vs #329: #329 checklist kept as the main document; #317 schema inventory appended as Appendix A, retaining the corrected release-registry table names (`media_release_paths`, `media_asset_release_provenance`, `reference_deletion_tombstones`). Both requirement sets apply; the stricter governs.
- **#330 finding:** #330 was authored on the pre-correction #322 head. On the corrected baseline its journey test fails closed (503) because its synthetic asset pointer has no write receipt. The fixture now supplies `storage_generation` and `provider_operation`; the test is otherwise unchanged and passes 2/2. This is evidence the receipt requirement works for fixtures; it does not weaken it.
- #316 merged cleanly. #331 and #332 documents merged cleanly.

## Migration manifest
46 files in `supabase/migrations` (main: 39). No included PR adds a migration beyond those; #272's extra migration (`20261126140000_create_early_access_interest.sql`) is NOT included. Chain/hashes per A-03 preserved. Nothing applied anywhere.

## Source completeness check against the historical backlog
- All 39 open API drafts accounted for: 34 included, 5 excluded with reason (above). No lost source: every excluded PR is preserved on its own branch and disposition recorded; #271 is prepared on a separate review branch.
- WEB (8 open drafts, Codex-owned) is outside this repository and not verified here.
- Merged/closed historical PRs and unreferenced branches were not enumerated beyond ancestry of open PRs; Codex/ChatGPT should confirm none is missing.

## Local verification on the source head (not a substitute for the hosted run)
- `npm test` with no database: 1898 tests, 0 failed, 12 skipped.
- 27 database-dependent test files on disposable PG17, run one at a time: 0 failed, 365 passed.
- Hosted combined CI (Node 22 tests, Docker/Buildpack artifact checks, PostgreSQL 17 migration rehearsal) runs once on the stable published head; result recorded on #191.
