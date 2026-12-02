# Founder rehearsal pack — BG-ACCELERATION-01 (offline, SOURCE-ONLY, SIMULATED)

This pack lets the founder see the offline founder journey run and read exactly what it does and does not prove. It is **not** a release acceptance, not a launch clearance and not evidence of any hosted, paid, live-database or customer-facing behaviour. A0/A1 LOCKED. A2 HOLD. No main merge, deployment, live migration, Cloud Run resource, paid generation, live Stripe charge or publication has occurred or is authorised.

## 1. Evidence vocabulary (read this first)
- **Code-head CI**: hosted CI on the commit whose source is under test. This is the only CI result that evidences code behaviour.
- **Documentation-head**: a later commit that changes only documents (this pack, the evidence register). It has not necessarily had its own CI run; the code-head result is carried forward only because the diff is documents-only. The freeze table below always names both heads.
- **Claude fresh-context review** is an additional lane, not Codex acceptance. **No Codex independent verdict exists** for the Claude lanes; Codex lanes E/G (API #290/#291) and WEB F (#100) were authored by Codex and have had only Claude fresh-context review (R4) in this session. Codex review is unavailable until its allowance returns (23:47 UK).
- Everything below the "Real vs mocked" table is **SIMULATED** unless stated.

## 2. Candidate freeze table (filled at freeze; see EVIDENCE_REGISTER.md for per-PR rows)
| Item | Value |
|---|---|
| Integration branch | `integration/acc-01` (draft PR #284, never merged to main) |
| Code head under test | recorded in section 7 at freeze |
| Code-head hosted CI | recorded in section 7 at freeze |
| Documentation head | recorded in section 7 at freeze |
| API lanes merged | A, A-2, B, B-2, B-3, C, C-2, CD-3, D, D-2, H, H-2 (Claude); E #290 and G #291 (Codex, merged for integration testing only) |
| WEB | #100 head `780bf32f` is a separate repository and PR, **not merged here**. Its hosted CI shows premium-browser and Cloudflare Pages failing; the same four premium-browser jobs already fail on the pinned WEB main `18119b3f`, so they are inherited, not introduced by #100 (not diagnosed here: WEB is Codex-owned) |

## 3. Run it (offline, no network, no database, no Docker, no Stripe)
```bash
npm ci
npm run journey:offline          # 8-step simulated founder journey; prints a JSON evidence report; exit 0 only if all hold
node --test test/acc01-founder-journey.test.js   # 23 tests: journey plus negative tests
npm run journey:mutations        # disables 16 guards one at a time in a throwaway copy; expects the tests to go red
```
Expected report fields: `schema: acc01-offline-journey.v1`, `status: PASS`, `evidenceClass: SIMULATED`, `networkAttempts: 0`, `publishedItems: 0`, `providerCalls: 0`, `stripeNetworkCalls: 0`, 8 steps PASS, a deterministic `journey_digest_sha256` (identical across runs). Loopback connections (about 27) are in-process HTTP between the test client and the app; the guard denies and counts every non-loopback attempt.

## 4. What the journey shows (steps)
1. Onboarding and Brand Brain confirmation. 2. Brand/product intake with rights fields; a `reference_only` asset is stored but refused for generation. 3. Campaign creation. 4. Content plan and items. 5. Treatment to Content-DNA with an advisory quality record (never blocks). 6. Mocked checkout, entitlement and credits. 7. Carousel composition behind a credit reservation (pixel step is a deterministic fake). 8. Scheduling as calendar entries with **zero** publications.

## 5. Real vs mocked
| Area | Real code exercised | Mocked or simulated |
|---|---|---|
| HTTP app, auth, tenancy, campaigns, calendar | `createApp`, routers, `AuthorizationService`, in-memory repos | token verifier (2 synthetic users), clock/ids |
| Intake rights (C5) and release guard | `CustomerMediaIntakeService`, rights extension, release guard, loader | SQL pool and object store stand-in; synthetic bytes |
| Quality / DNA | adapter, advisory service with keyed HMAC evidence | synthetic thresholds (not approved), DNA in a Map |
| Carousel | assembler, claims policy, manifest digests | pixel step (no bwrap, ffmpeg, process) |
| Billing | `BillingService`, event ledger | mock checkout; synthetic credit costs (not prices) |
| Network | none | local guard denies non-loopback |

## 6. What this does NOT evidence (gates preserved)
- **Runtime**: no Cloud Run, no hosted media sandbox beyond the GitHub runner (real bubblewrap passes there; Cloud Run user-namespace support is unknown). Packet A-01 prepared, **not approved**; USD 2 allowance not approved.
- **Migrations**: drafts only (`20261204090000`, `20261205090000`); chain rehearsed on PostgreSQL 16 only; PG17 rehearsal outstanding; nothing applied live.
- **Rights**: consent and licence references are self-attested; expiry in preview/list and assets without an intake row are now enforced in source (lane C-4, #301); the enabling migration is a draft; `MEDIA_RELEASE_REQUIRE_C5` is OFF pending a founder decision.
- **Quality**: advisory only, `blocks:false`. Thresholds, evaluator roster and Canon Amendment B unresolved; evidence has no expiry; not wired to routes.
- **Commercial**: credit prices, quote classes, live Stripe, webhooks, publication connectors not exercised. GBP 25 allowance not approved.
- **Providers/audio**: provider, licence roster and stored-metadata resolver unwired.
- **WEB**: see section 2; no WEB leg runs in this API harness.
- **Independent assurance**: no Codex verdict on Claude lanes; no exact-head acceptance.

## 7. Freeze record
| Field | Value |
|---|---|
| Code head under test | `7b8892b4d919968c02a0ef615f47b9bd29ce1d59` |
| Code-head hosted CI | run 46986904346, both jobs success |
| Local suite on code head | 1637 tests, 0 fail, 11 skipped (database/sandbox-gated, covered by hosted CI) |
| Offline journey | PASS, SIMULATED, networkAttempts 0, publishedItems 0, providerCalls 0 |
| Mutations | 16/16 as documented |
| Documentation head | the commit that adds this record; documents only, no CI claim of its own |
| Previous checkpoint code head | `fa6aa4b2` (run 46956164662) |
| Codex PRs in the candidate | #290 `2a8dcf17`, #291 `1ad38c1b` (merged for integration testing; Codex acceptance pending) |
| WEB | #100 `780bf32f` not merged; failing checks inherited from pinned WEB main |
| Independent review | Claude fresh-context only (R1a, R1b, R2, R3, R4); no Codex verdict on Claude lanes |
