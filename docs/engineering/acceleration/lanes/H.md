# Lane H: offline API founder-journey harness (BG-ACCELERATION-01, Sweep 3)

Branch `acc01-h-journey`, cut from `integration/acc-01` (5c39e5dc, lanes A, A-2, B, C, D merged). Source only: nothing merged, deployed, migrated or published; no provider, Stripe, database or network call. **Evidence class: SIMULATED.** This is the implementer's record, not an independent review.

## What it is
One deterministic, in-process walk of a synthetic founder through the real express app (`createApp`) with the production **in-memory** repositories behind it, plus fakes where a repository has no in-memory form. It needs no PostgreSQL, no bubblewrap and no network. It is **not** the PostgreSQL golden journey (`test:golden-journey`) and proves nothing about persistence, RLS, real sandboxing, hosted behaviour or the WEB leg.

## Deliverables
| File | Purpose |
|---|---|
| `test/acc01-founder-journey.test.js` | 21 tests: the 8-step journey, determinism, no-network proof, and the negative controls |
| `test/support/acc01-journey/journey.js` | The journey phases and `runFounderJourney()` (shared by the test and the runner) |
| `test/support/acc01-journey/world.js` | Wires `createApp` with in-memory repositories, two founders, token verifier with pre/post-refresh scope |
| `test/support/acc01-journey/{workspaceAuthorization,intakeWorld,billingWorld,qualityWorld,creativeWorld,determinism,noNetworkGuard}.js` | Adapters, fakes and the local no-network guard |
| `scripts/acc01-journey/offline.js` + `npm run journey:offline` | Prints one JSON evidence report; exit 0 only if every step passes, `networkAttempts` is 0 and `publishedItems` is 0 |

No production code under `src/` was added or changed. `package.json` gained only the `journey:offline` and (H-2) `journey:mutations` scripts. No other lane's file was edited.

## Journey steps (report ids: `onboarding`, `brand_product_intake`, `campaign`, `content_plan_items`, `treatment_dna_quality`, `mocked_payment_entitlement`, `still_carousel_composition`, `calendar_draft_schedule`)
1. Onboarding: bootstrap (idempotent), draft save/replay/stale, resume, incomplete-draft refusal, Brand Brain correction, confirmation.
2. Intake: an owned `brand_asset` and a `reference_only` asset with C5 fields through the real `CustomerMediaIntakeService` (initiate, upload, inspect, complete). Owned is released for generation; `reference_only` is refused (`RESOURCE_NOT_AVAILABLE` 404).
3. Campaign: goal recommendation (no invented evidence), campaign create, replay.
4. Content: read-only content plan, a customer-written text item and a planned image item (draft; no media).
5. Treatment to DNA (`treatmentToDna`) and advisory quality records (one deliberately failing criterion; recorded, never blocking).
6. MOCKED checkout and payment event activate the entitlement and grant monthly credits through the real ledger.
7. Carousel (3 slides) composed behind a credit reservation, debited once; compositor is a deterministic fake.
8. The text item goes review, preview, acknowledgement, approval, **schedule**; calendar shows `scheduled`, zero publications.

The report carries `evidenceClass: 'SIMULATED'`, `networkAttempts`, `publishedItems`, `stripeNetworkCalls`, `providerCalls`, per-step `ids` and `hashes`, and `journey_digest_sha256` (content hashes only; two runs are byte-identical on it).

## Mocked versus real
| Area | Real (production code) | Mocked / fake (test support only) |
|---|---|---|
| HTTP, auth, tenancy | `createApp`, customer routers, `AuthorizationService`, workspace/onboarding/brand-brain services | Token verifier (two synthetic users); `WorkspaceBackedAuthorizationRepository` derives tenants from the in-memory workspace repo; Brand Brain row seeded after bootstrap (see mismatch 1) |
| Campaigns, plan, calendar | `InMemoryCampaignRepository`, `InMemoryPreviewRegistry`, content-plan builder, calendar router | Deterministic clock and ids; brand snapshot capture re-implemented over the in-memory Brand Brain |
| Intake C5 | `CustomerMediaIntakeService`, `rightsExtension`, `referenceGuard` | In-memory stand-in for its SQL pool (understands only the statements the service issues) and object store; synthetic inspector; synthetic PNG-signature bytes |
| Treatment, DNA, quality | `treatmentToDna`, DNA schema, `createQualityService`, `InMemoryQualityRepository`, evidence digests | Synthetic **policy thresholds** (not approved; C3 thresholds UNRESOLVED); DNA held in a `Map` (no DNA persistence offline) |
| Stills and carousel | `CarouselAssembler`, `StillCompositor.validate` (storyboard rules), claims text policy from the real Brand Brain, manifest digests, `verifyCarousel` | Pixel step: deterministic fake compositor (no bwrap, no ffmpeg, no process). Real `StillCompositor` is only tested to fail closed when no sandbox is available |
| Billing | `BillingService`, `InMemoryBillingRepository` (event ledger, idempotency, reservation/debit/release), `activatePaidBetaStandardV1` | `MockCheckout` (session and "verified" payment event, replay-safe); synthetic policy `paid-beta-standard-v1` with fixture credit costs (**not** approved prices); `paidRun` reserve/produce/debit gate lives in test support |
| Network | none | Local guard denies and counts non-loopback socket, HTTP(S), fetch, DNS, UDP and non-node child processes; loopback is allowed for supertest and counted separately |

The existing `scripts/golden-journey/no-real-network.js` was not reused because it refuses to load without a disposable PostgreSQL target and does not count attempts.

## Negative tests (all in `test/acc01-founder-journey.test.js`)
`reference_only` refused for generation and composition (and cross-tenant `decideRelease` = `CROSS_TENANT`); flipping scope, missing consent/licence references and past expiry refused at intake; asset that expires after intake, consent-less row and revoked asset refused at release; no entitlement blocks generation (nothing produced, no ledger rows); entitled-but-unfunded and spent-down tenants blocked (`INSUFFICIENT_AVAILABLE_CREDITS`); replayed idempotency key and replayed payment event do not double-charge/grant, and a fresh key for the same generation is `DUPLICATE_FINANCIAL_EFFECT`; unapproved-claim composition releases its reservation; cross-tenant read/list/schedule/create/calendar/plan/ingest/release/spend all denied; calendar and publish routes do not exist, unapproved draft cannot be scheduled, repository shows zero publications and attempts; quality gate cannot block even with every criterion failing and a blocking-authorisation reference configured, and is default-off/fail-closed. A mutation check (disabling the `reference_only` branch of the release guard) turned 7 tests red; it was reverted.

## Contract mismatches found (not fixed; owners are other lanes or the captain)
1. `InMemoryCustomerWorkspaceRepository.bootstrapWorkspace` creates no Brand Brain row, but the PostgreSQL bootstrap does (version 1, approved). With the in-memory pair, `PUT /customer/workspace/brand-brain` fails with "not owned". The harness seeds the row. Fix belongs in `src/customer-workspace/*` or the in-memory brand-brain wiring.
2. `InMemoryCampaignRepository` has no `listPublicationHistory`; `GET .../publication-history` returns `CAMPAIGN_TEMPORARILY_UNAVAILABLE` offline. The harness reads the detail DTO and repository state instead.
3. The in-memory workspace repository and in-memory authorization repository are not linked (workspaces it creates are unknown to `AuthorizationService`). Needs an adapter (the harness has one) or a shared in-memory registry.
4. Media intake has no in-memory repository port; it is SQL-bound. A small repository interface would remove the statement-level fake.
5. Image content items cannot reach review offline: they need a resolved generated `media_asset` (`resolveMedia`). C6 says the carousel manifest is "ready to store with one campaign revision", but no route or repository command attaches a carousel manifest to a revision. The journey therefore schedules the **text** item and keeps the image item as a draft; the carousel manifest is held outside the campaign.
6. C6 provisional execution classes (`image.carousel`, `image.thumbnail`, `audio.*`) have no price in any commercial policy; the harness charges `image.normal` (fixture cost 2) for the carousel. Prices remain UNRESOLVED.
7. The quality service and DNA persistence are not wired to any route or revision command (lane B notes already say so); the harness calls them directly.
8. The product has no "draft schedule" state: `scheduled` is the lowest calendar commitment. Nothing publishes only because no `socialPublishingService` is wired and the in-memory repo has no dispatcher; if the captain wires a scheduler, this harness must be re-run with a publication-spy.
9. Intake asset ids come from `randomUUID` inside the service, so they are in the report but excluded from `journey_digest_sha256`. The customer-workspace service uses the real clock for Brand Brain timestamps (hash strips them).

## H-2: false-assurance gaps closed, and the mutation table

Source of the gaps: independent re-check R3 (scratchpad `reviews/R3-recheck-fixes.md`, "Lane H harness"). This is SIMULATED evidence; no independent review of H-2 is claimed.

Changes (tests/support/docs only; no `src/` file edited):
1. `brand_product_intake` now ingests reference_only assets that declare **every** other guard fact (`people_present:false`; and a twin with `people_present:true` + `consent_ref`; future expiry). The journey asserts `decideRelease(...).reason === 'REFERENCE_ONLY'` for both, and that the very same row with the reference_only markers flipped is releasable, so no other guard can be masking the branch.
2. `treatment_dna_quality` now submits evidence that would pass on every criterion but carries forged digests (old unkeyed SHA-256, HMAC under the wrong key, all-zero, absent) and asserts each is ineligible and flagged `EVIDENCE_INTEGRITY`; a keyed control with the same content is eligible. Removing the HMAC check turns the journey red.
3. `brand_product_intake` also proves **insert-time stripping** (reference_only `media_assets.allowed_uses` lacks every `*.generate.reference`; owned keeps it) and, separately, **read-time/loader denial** when `allowed_uses` wrongly advertises the right: both the real `referenceForGeneration` (forged row restored afterwards) and the real `RightsAwareMediaReferenceLoader` over `InMemoryMediaAssetRepository.setIntake` (denied with `MEDIA_ASSET_NOT_AVAILABLE`, zero bytes read; owned control is served).
4. New negative tests: stored row with rights facts but `people_present` null is refused (`PEOPLE_UNDECLARED`); per-revision evidence cap (`QUALITY_RECORD_LIMIT`, over-cap record not stored). `createWorld({ quality: { maxPerRevision } })` added for the latter.
5. `npm run journey:mutations` (`scripts/acc01-journey/mutations.js`): copies the tree to an OS temp dir (node_modules symlinked, `.git` excluded), checks the unmutated copy is green, applies ONE exact text replacement per guard (fails if it does not match exactly once), runs the named tests, expects red, restores and deletes the copy. The real tree is never written. Deterministic and offline (about 25 s). Mutations `M09a/M09b` are expected to survive (see below). `node scripts/acc01-journey/mutations.js M01 M05` runs a subset.

### Mutation table (throwaway copy; "before" = integration/acc-01 @ 3c89922 harness, "after" = H-2)

| ID | Guard disabled | Journey before H-2 | Journey after H-2 | Tests that went red after (examples) |
|---|---|---|---|---|
| M01 | `decideRelease` REFERENCE_ONLY branch | SURVIVED (masked by PEOPLE_UNDECLARED) | RED (9) | all journey steps + reference-only negative |
| M02 | expiry (`ASSET_EXPIRED`) | RED | RED (1) | asset that expires after intake |
| M03 | consent (`CONSENT_MISSING`) | RED | RED (1) | consent-less people asset |
| M04 | people undeclared (`PEOPLE_UNDECLARED`) | SURVIVED | RED (1) | stored row with null `people_present` (new) |
| M05 | evidence HMAC integrity check | SURVIVED | RED (2) | journey `treatment_dna_quality` (forged evidence) |
| M06 | per-revision evidence cap | SURVIVED | RED (1) | evidence record cap test (new) |
| M07 | audio licence <-> asset SHA-256 binding | not reachable from the journey | not reachable; `test/audio-pipeline.test.js` goes RED (4) | licence binds to bytes and resolver (M-D1) |
| M08 | carousel text policy refusal | RED | RED (1) | refused composition releases its reservation |
| M09 | tenant isolation: trusted-scope pin + membership both removed | RED | RED (1) | second founder cannot read/list/schedule/create |
| M09a | trusted-scope pin alone | n/a | survives (expected) | membership check still denies: redundant layers |
| M09b | membership check alone | n/a | survives (expected) | trusted-scope pin still denies: redundant layers |
| M10 | idempotency replay / no double charge | RED | RED (1) | replayed key does not double-charge |
| M11 | calendar presents scheduled as published | RED | RED (3) | calendar step + calendar-never-publishes negative |
| M12 | insert-time stripping (`allowedUsesForIntake`) | SURVIVED | RED (9) | `brand_product_intake` stripping checks |
| M13 | read-time release check in `referenceForGeneration` | RED | RED (10) | forged-`allowed_uses` check + expiry/consent negatives |
| M14 | loader-level intake check (`findAuthorizedReference`) | SURVIVED | RED (9) | real loader denial check |

Honest limits: M11 mutates how the calendar projection labels a scheduled entry; it does not model a dispatcher that actually posts (none is wired; see deviation 8 above). M09 shows tenant isolation in this world is two independent layers, so a single-layer regression would not be seen by the journey alone. Mutations are single text replacements in the in-memory/pure code paths the journey exercises; SQL twins, RLS, PG and a real sandbox are still not covered here.

## Skipped tests
None. No test in this lane is gated on a database or on bubblewrap.

## Deficiencies
- SIMULATED only: no PostgreSQL, RLS, migrations, real sandbox, real pixels, hosted Cloud Run, WEB leg, real Stripe/webhook signature path, social connector or paid provider is exercised.
- `paidRun` re-invokes `produce` on a replayed key (it does not re-charge); output replay is not memoised.
- The loopback sockets used by supertest are permitted by the guard (27 per run); the proof is "no non-loopback attempt", not "no socket".
- Fixture thresholds, policy ids and credit costs are synthetic and must not be read as product decisions (C3, C6, Section 10 remain UNRESOLVED).
- The harness has not been independently reviewed (no R1/R2/Codex verdict).
