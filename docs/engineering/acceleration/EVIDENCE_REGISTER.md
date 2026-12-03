# BG-ACCELERATION-01 evidence register (SOURCE-ONLY; not a launch clearance)

Scope: source and offline synthetic evidence only. A0/A1 LOCKED, A2 HOLD. Nothing here was deployed, migrated on a live database, run on Cloud Run, paid for, charged on Stripe or published. No PR is merged to main. The 67-82 engineering-day roadmap and BG-CI-01..18 remain open; this register does not declare them complete.

Integration candidate (Sweep 5 freeze): `integration/acc-01` **code head `7b8892b4d919968c02a0ef615f47b9bd29ce1d59`** (draft PR #284 to main, never to be merged without approval). Hosted CI run 46986904346 on that exact code head: both jobs success. The head after it is documentation-only (this register and the rehearsal pack) and carries no CI claim of its own. Previous checkpoint code head `fa6aa4b2` (run 46956164662). Local suite on the code head: 1637 tests, 0 fail, 11 skipped (database- or sandbox-gated; hosted CI runs them with PostgreSQL 17 and real bubblewrap). Offline journey: PASS, SIMULATED, networkAttempts 0, publishedItems 0. Mutation table: 16/16 as documented.

"Reviewer verdict" below means a Claude fresh-context reviewer (R1a/R1b/R2/R3). **No Codex independent verdict exists for any item; Codex assurance is outstanding and is not claimed.**

| Workstream | PR | Exact source SHA | Hosted CI | Reviewer verdict | Remaining deficiencies |
|---|---|---|---|---|---|
| IC integration | #284 | `fa6aa4b2` | run 46956164662 success | none (composite) | draft only; shared-file wiring, PG17 migration rehearsal, Codex lanes E/F/G absent |
| Sandbox hardening fix | #282 | `8163cd0c` | success (both jobs) | R1b: conditions addressed | needs privileged Docker profile in CI; Cloud Run behaviour unknown |
| Leak guard | #283 | `3cf1ae37` | success (both jobs) | R1b: conditions addressed | cannot detect confidential plaintext (documented) |
| Compositor / hero | #275 / #279 | see lane A-2 | via #289 | R1a: conditions addressed in A-2 | seccomp, disk quota, `--json-status-fd` deferred |
| Lane A media sandbox | #287 | `a793c91c` | run 46897801718 success | none | clips audio dropped; memory cost unmeasured |
| Lane A-2 review fixes | #289 | `89574936` | run 46902464727 success | R3 (sandbox helper): ACCEPT | host pid/memory/disk/seccomp are runtime requirements |
| Lane B quality | #285 | `d2093db5` | run 46896743848 success | R2: accept-with-conditions | superseded by B-2/B-3 |
| Lane B-2 security | #294 | `7428b574` | run 46947273480 success | R3: accept-with-conditions | see B-3 |
| Lane B-3 minors | #296 | `8d88680d` | run 46953855232 success | none yet | no signed-evidence expiry; cap by advisory lock not constraint; not wired; no evaluator roster; thresholds/Amendment B unresolved |
| Lane C intake / reference | #288 | `23895fc8` | run 46898849813 success | R2: accept-with-conditions | superseded by C-2/CD-3 |
| Lane C-2 security | #295 | `f1d629f5` | run 46946173799 success | R3: ACCEPT | assets with no intake row unconstrained; no expiry sweeper; consent/licence refs self-attested |
| Lane CD-3 | #298 | `7c03ad26` | run 46953931150 success (real bwrap 4/4, fingerprint on real bwrap passed) | none yet | stored-metadata resolver loader unwired; single `bwrap:` line spoof residual; `MEDIA_RELEASE_REQUIRE_C5` default off (founder decision) |
| Lane D stills/audio | #286 | `81ba8017` | run 46897360212 success | R2: accept-with-conditions | superseded by D-2 |
| Lane D-2 security | #293 | `fe3d97ac` | runs 46947824348, 46947482026 success | R3: accept-with-conditions | licence resolver must read stored metadata; roster/provider/prices unresolved |
| Lane H journey | #292 | `56036d02` | run 46945615534 success | R3: simulated evidence only | SIMULATED; no PG/RLS, real sandbox, Stripe, providers, WEB |
| Lane H-2 assurance | #297 | `12125dae` | run 46953896539 success | none yet | calendar mutation tests labelling only; SQL/RLS not covered |
| Codex lane E intelligence seams | #290 | `2a8dcf17` (Codex) | both jobs success | R4 (Claude): accept-with-conditions | second evidence vocabulary and no mapping wired; dictionary incompatible with live connector check (unwired); `platforms_supported` empty; content-DNA read returns fields the contract file omits; Codex acceptance pending |
| Codex lane G commercial journey | #291 | `1ad38c1b` (Codex) | both jobs success | R4 (Claude): accept-with-conditions | generation-ledger idempotency key not exercised by its own test (closed additively by #299); no generate-before-payment negative; Codex acceptance pending |
| Lane Y additive conditions | #299 | `473a8226` | dispatch run 46985082245 success | none yet | mapping unused; Codex decisions outstanding (vocabulary, dictionary wiring, contract schemas, provider re-call on replay) |
| Lane X umask and scan pre-read | #300 | `1945d01f` | dispatch run 46985457612 success | none yet | fingerprint output dir 0700 vs sandbox uid unverified on a real host; compositor umask end-to-end untested locally |
| Lane C-4 expiry and no-intake | #301 | `7406fed9` | dispatch run 46985929663 success | none yet | draft migration `20261206090000` not applied; nothing sets `internal_release_path`; no sweeper; new repo methods unrouted |
| WEB founder journey (separate repo) | WEB #100 | `780bf32f` (Codex) | **failing**: premium-browser x4 and Cloudflare Pages; the same four premium-browser jobs fail on pinned WEB main `18119b3f` | none | not merged here; not diagnosed (Codex-owned) |

## Findings history (closed)
R2 majors M-C1 (reference_only release), M-B1 (forgeable evidence), M-B2 (unbounded strings), M-D1 (licence not bound to bytes): all CLOSED per R3, with regression tests and mutation coverage. Open minors are listed in the table.

## Not done / blocked (approval packets prepared, none approved)
- A-01 runtime sandbox diagnostic: `approvals/A-01-runtime-approval-packet.md`. USD 2 allowance NOT approved.
- A-02 paid generation (GBP 25): NOT approved. A-03 migrations (not applied; PG16 chain rehearsal ok, PG17 required). A-04 main merges, A-05 A2 activation, A-06 live Stripe/publication: not authorised.
- Codex lanes E, F, G were delivered by Codex (#290, WEB #100, #291); this session did not duplicate them. Codex's allowance is exhausted until 23:47 UK, so no Codex review of Claude lanes exists yet.
- Unresolved founder decisions (CONTRACTS section 10): quality thresholds/Amendment B, evaluator roster, CTA types, retention values and reference size cap, platform list, audio providers/licences, quote classes and credit prices, `MEDIA_RELEASE_REQUIRE_C5`.

## Outstanding gates carried into the freeze
Exact-head independent (Codex) review of every lane; WEB #100 premium-browser and Cloudflare Pages failures; PostgreSQL 17 full migration rehearsal (drafts `20261204090000`, `20261205090000`, `20261206090000`); production evaluator and licence-resolver wiring; evidence expiry; reference expiry sweeper and ingest-path decision; Cloud Run runtime evidence (packet A-01); all founder policy decisions listed above.

## integration/acc-02 (post-freeze, FD lanes A–D merged)
- Frozen candidate unchanged: code 7b8892b4d919968c02a0ef615f47b9bd29ce1d59.
- acc-02 CODE head 6b8765b84a2a77e7b124f42127251bac07f3e4f2 (SUPERSEDED, hosted CI run 47006413949 FAILED: PG integration tests broke on a provenance truncate guard; corrected in the next code head recorded below): local `npm test` 1762 tests, 1750 pass, 0 fail, 12 skipped; journey PASS; 16/16 mutations; PG17.12 full-chain rehearsal ok:true (see REMAINING_DEFECTS 8). Hosted CI run 47006413949 on that head FAILED. Corrected code head is 338efd7454772ecd50387656a70477a2a2c173ab (PG17 rehearsal ok:true, chain sha c7cbe60b…, 49 checks); hosted CI run 47006910266 SUCCESS on that exact code head (all three jobs incl. PostgreSQL 17 migration rehearsal).
- Any later documentation-only commit carries no CI claim. Lane B-2 PR #304 head 884ac2ff (auto PR run 47004802405 success) is an ancestor of this head. No Codex verdict exists on these lanes; Claude reviews are not independent acceptance.

## BG-ACC-02 security closure (integration/acc-02, source only)
- Frozen ACC-01 and the prior acc-02 code head `338efd74` unchanged. New ACC-02 CODE head `f87503890c7832229808731e687b244b0d46894b`: hosted CI run 47077122694 SUCCESS (Node tests, Docker/Buildpack, PostgreSQL 17 migration rehearsal). An earlier head `b0bd12fd` failed hosted CI (run 47076233302) on a stale check name in `test/acc02-d-pg17-rehearsal.test.js`; fixed.
- Local with a disposable PG17 container: full `npm test` 2075 tests, 2066 pass, 0 fail, 9 skipped; journey PASS; 16/16 mutations; PG17.12 rehearsal ok:true with 54 draft checks over 45 migrations through `20261209090000`, chain sha256 `da0e8412e336a4c9be1e919c1365c51ddc97f0cee068bc36f8748822a63e5e09`.
- Detail and residual risks: `lanes/ACC02.md`. New separate packet: `approvals/A-07-real-host-sandbox-diagnostic-packet.md` (not approved, not executed).
- Documentation-only commits after the code head carry no CI claim. No Codex verdict exists on any of this.

## BG-ACC-02 final integration preparation
- Verified code head `f87503890c7832229808731e687b244b0d46894b` (CI 47077122694) and docs head `982babf39ffb20cc1bd789e8dc23071bdcb487d0` are preserved as ancestors. Frozen ACC-01 `7b8892b4…` unchanged.
- Draft PR [shirrie01/bizgenie-api#307](https://github.com/shirrie01/bizgenie-api/pull/307): head `integration/acc-02`, base `integration/acc-01` (frozen), draft, not merged, not to main.
- New code head `2cdf2bb3f19f563356d91a096f4868e6613f5af6` (assurance mount `src/assurance/mount.js` + `index.js`, mount tests, packets, design docs): hosted CI run 47078890926 SUCCESS, all 3 jobs incl. PG17. Local `npm test` 1781 tests, 1769 pass, 0 fail, 12 skipped (PG-gated tests skipped locally; they passed against PG17 on the previous head and in hosted CI).
- Documentation commits after `2cdf2bb3` carry no CI claim. No Codex verdict exists.
