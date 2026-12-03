# BG-ACCELERATION-01 remaining defects and open gates (frozen candidate)

Candidate: `integration/acc-01` code head `7b8892b4d919968c02a0ef615f47b9bd29ce1d59` (hosted CI run 46986904346, both jobs success, event `pull_request`, head verified). Not independently accepted, not hosted-founder ready, not production ready. Owner column: **Claude** = may continue source-only without altering the frozen code head; **Codex** = Codex-owned file or decision; **Founder** = policy; **Approval** = needs an approval packet that is NOT granted.

| # | Defect / gate | Detail | Owner | Blocks |
|---|---|---|---|---|
| 1 | Duplicate provider calls after worker restart | A fresh orchestrator replaying a settled job re-runs the provider operation (providerCalls = 2). The ledger is protected (one reservation, one debit) but the provider is called again. Evidence: `test/acc-y-generation-ledger-idempotency.test.js`, `lanes/Y.md`. Needs a durable provider-operation record or an explicit decision that replay may re-call | Codex (orchestrator) + captain | paid generation |
| 2 | Canonical evidence vocabulary | C4 names (`provider_verified`, `customer_attested`, `estimated_suitability`, `simulated`) vs existing code labels (`PLATFORM_VERIFIED`, `CUSTOMER_ATTESTED`, `SIMULATED`). `src/performance-evidence/evidenceClassMap.js` (lane Y) maps three and fails closed on `estimated_suitability`; nothing consumes it | Founder decision, Codex wiring | intelligence launch |
| 3 | Analytics dictionary compatibility | Codex `metricDictionary.js` is rejected by the live connector check in `src/learning-persistence/service.js` (no `attributions`; units `currency`/`seconds`/`ratio`; version string). `platforms_supported` is empty for every metric so provider-verified is unreachable. Pinned by `test/acc-y-metric-dictionary-connector-incompat.test.js` | Codex | analytics wiring |
| 4 | Content DNA response contract | The read returns `{contract_version, dna, next_cursor}`; payload includes `generation_profile.provider_model` and `source_assets` (asset id, generation, sha256, mime, kind), none listed in `docs/contracts/acc-01/intelligence-read.json`, which also lacks response schemas and error codes. Allow-list pinned by `test/acc-y-content-dna-read-allowlist.test.js` | Codex | WEB contract |
| 5 | Fingerprint output-directory permissions | `fingerprintT1` output dir is 0700 while compositors use 0777; whether sandbox uid 65534 can write it depends on the bwrap uid mapping. Real-bwrap fingerprint test passed on the GitHub runner, which is not evidence for another host | Claude (verify on a real host needs A-01) | hosted media |
| 6 | Compositor end-to-end umask | Helpers and `writeImmutableCopy` are tested under umasks 077/022/000/277 with stat checks; compositor end-to-end not testable without bwrap locally (hosted CI runs real bwrap but with the runner's umask only) | Claude | hosted media |
| 7 | Unidentified intermittent test failure | Three separate full-suite runs each showed one failure that did not reproduce (my #282 run, lane B-2, lane X); test names not captured. Four clean repeat runs did not reproduce it (section "Flake capture") | Claude | CI trust |
| 8 | PG17 full migration rehearsal | **Rehearsed (source-level, disposable).** `npm run migrations:rehearse:pg17` on PostgreSQL 17.12: 44 migrations through `20261208090000`, chain sha256 `0dcbc330def37b32c4dec592c754dd7e98d9fa7a00fce02ae28e79a62bff39a6`, ok:true, 49 draft checks pass, covering code head `6b8765b84a2a77e7b124f42127251bac07f3e4f2`. It found a gap (truncate unguarded on the provenance and tombstone tables): the tombstone table is now guarded; the provenance table is NOT, because a guard breaks the PG integration tests' `TRUNCATE ... CASCADE` on `media_assets` (residual: a privileged role can truncate provenance). Nothing applied to any real database; Approval A-03 still gates apply | Claude / A-03 | none for source |
| 9 | Reference expiry sweeper | No physical expiry or deletion; expiry is enforced at read/release only | Claude (design) + Founder (retention values) | rights gate |
| 10 | Platform-generated provenance | Release of no-intake assets relies on `source_kind='generated'` or `internal_release_path` in an allow-list (`platform_reference_ingest`); nothing in production code sets the flag; generated-asset path unexercised on a real database | Founder (which ingest paths) + Claude | rights gate |
| 11 | Internal release-path authority | Who may set `internal_release_path`, under what review, and an immutability check beyond the draft trigger | Founder + Claude | rights gate |
| 12 | Production evaluator wiring | Quality service unwired; needs a trusted evaluator service holding a random 32-byte HMAC key; evaluator roster absent (identity shape-checked only) | Founder (roster) + captain | quality gate |
| 13 | Licence resolver wiring | `createStoredMetadataResolver({ load })` has no real `load`; only a stored-metadata resolver is accepted in production; roster, provider and prices unresolved | Founder + captain | audio |
| 14 | Evidence expiry | Signed quality evidence has no issued-at or expiry; the per-revision cap is an advisory-lock rule, not a DB constraint | Claude | quality gate |
| 15 | Quality policy | Thresholds, Canon Amendment B and blocking authorisation unresolved; gate default-off and advisory (`blocks:false`) | Founder | quality blocking |
| 16 | Runtime evidence | Cloud Run user-namespace support unknown; seccomp, pid/memory/disk limits are runtime requirements; `--json-status-fd` spoof-proofing deferred. Packet A-01 prepared, not approved (USD 2 not approved) | Approval | hosted media |
| 17 | Commercial | Credit prices and quote classes (C6) unresolved; live Stripe, webhooks, publication untested; GBP 25 not approved | Founder / Approval | commercial launch |
| 18 | `MEDIA_RELEASE_REQUIRE_C5` | Default OFF; requests with no C5 fields keep legacy release | Founder | rights gate |
| 19 | WEB #100 | Failing premium-browser x4 (inherited from pinned WEB main `18119b3f`) and Cloudflare Pages; not diagnosed | Codex | WEB acceptance |
| 20 | Codex E/G review conditions | R4 conditions E1-E5, G1-G3 on #290/#291 (closed additively by #299 where tests could be new files; Codex-owned fixes remain) | Codex | acceptance |
| 21 | Sandbox classification residual | A hostile tool printing exactly one leading `bwrap: ...` line with non-zero exit can force retryable `unavailable` | Claude (needs `--json-status-fd`, changes golden argv) | hosted media |
| 22 | Harness limits | Journey is SIMULATED: no PG/RLS, real pixels, Stripe, providers, WEB; calendar mutation M11 tests labelling only (no dispatcher) | Claude/Codex | assurance |
| 23 | Record hygiene | #191 comment denied for this connector (403); #290/#291 and all lane PRs show as "merged" into `integration/acc-01` (not main) as a side effect of integration merges | captain | records |

## Flake capture
Four consecutive full-suite runs on code head `7b8892b4` (local, no bubblewrap, no PostgreSQL) each gave 1626 pass, 0 fail, 11 skipped. The intermittent failure did **not** reproduce and remains **unidentified**: earlier single failures were seen once each in three separate sessions (before the failing test name was captured). It is not resolved; it is a known unknown. Suggested capture: run the suite in a loop on the hosted runner with `--test-reporter=tap` retained as an artifact, or under CPU contention locally.

## Source-only work that can continue without invalidating the frozen candidate
Rule: the frozen code head `7b8892b4` is not modified. Any further work goes on **new branches cut from it** (suggested `acc01-post-freeze/<topic>`), opened as draft PRs to a new integration branch `integration/acc-02` (not main), and is never merged into `integration/acc-01`. Documentation-only commits on `integration/acc-01` are allowed and must be labelled documentation-head.
1. Capture and fix the intermittent failure (defect 7): repeated-run harness, isolate test names, fix on a branch.
2. Rehearse all three draft migrations as a chain on a disposable PostgreSQL 17 if one can be provisioned inside the existing environment at no cost (defect 8); otherwise extend hosted CI to run `migrations:rehearse` against the PG17 service (captain workflow edit on the new branch).
3. Evidence expiry and a DB-level per-revision cap constraint (defect 14).
4. Reference expiry sweeper design plus a pure, tested sweeper function with no scheduler wired (defect 9).
5. `--json-status-fd` sentinel for sandbox setup-failure classification, with a deliberate golden-args update reviewed separately (defect 21).
6. Fingerprint output-directory mode decision backed by a real-bwrap test on the hosted runner under the actual uid mapping (defect 5), and a compositor umask test that runs in hosted CI (defect 6).
7. A durable provider-operation record design note for restart replay (defect 1); implementation is Codex's orchestrator.
8. More mutation coverage and a no-network/journey digest regression pin.
Not safe to continue without a decision or approval: anything in the Founder/Approval rows, any change to Codex-owned files, WEB, any merge, deployment, live migration, paid generation, Cloud Run or publication.

## Post-FD additions (integration/acc-02)
- Defect 7 (unidentified intermittent test failure): most likely the `video-inspection` abort test, which asserted process death immediately after abort; it now polls for up to 10 s. Fixed under CPU load, not proven to be the only flake.
- Quality records RLS `using(true)` risk: confirmed by lane D, still unfixed. Needs a founder-approved policy before apply.
- Lane B: evaluator roster ships EMPTY and unapproved; evidence TTL has no default; the real licence `load`, licence-type and media-type vocabularies, evidence HMAC key rotation and the per-revision record cap as a DB constraint remain open. `MEDIA_RELEASE_REQUIRE_C5` untouched (default OFF).
- Lane A: the retention executor and sweeper are not implemented (by design); the 30-day and 250 MB values remain proposals pending legal and capacity review.

## BG-ACC-02 closure status
- Quality-records `using(true)` RLS: **fixed in source** by draft `20261209090000` (tenant+project+brand scoped, fail closed) with scoped repository, real-PG and PG17 cross-tenant negative tests. Residual: scope is chosen by the trusted server; a compromised runtime login could pick another tenant (needs per-tenant role/JWT claim). Not applied anywhere (A-03).
- Provenance TRUNCATE: no trigger (it breaks legitimate `TRUNCATE ... CASCADE` cleanup); privilege audit proves API and runtime roles hold no TRUNCATE/UPDATE/DELETE. Residual: owner and superuser can truncate.
- Rollback notes corrected and exercised (20261204, 06, 07, 08, 09). Irreversible data-loss warnings recorded.
- Integration wiring prepared (`src/assurance/composition.js`, not mounted in `index.js`): roster closed (empty, unapproved), no TTL default, audio licence needs an injected stored-metadata loader (none exists), release stamper needs host verifiers (none exist), retention deletion never enabled. Real production wiring still needs founder-approved roster identities, TTL, licence store and verifiers.
- Upload: mounted route keeps its 32 MiB buffered ceiling; the 250 MB cap is a proposal and not operational (streaming path absent).
- PG16 loopback instance: not running; disposable data directory removed. `/var/tmp/pg-c4` exists in this container and was not created by this session, so it was left alone.
- Real-host diagnostic: A-07 packet prepared; defects (fingerprint UID mapping, compositor umask on a real host) remain open until approved and run.
- Still open: evidence HMAC key rotation, per-revision cap as a DB constraint, WEB/Codex items (FD-01/02, hosted Premium/preview), independent review of ACC-02.
