# Lane C: Intake, Reference Studio, fingerprint (BG-ACCELERATION-01)

Branch `acc01-c-intake`, cut from `integration/acc-01` at `c8c10675`. Source only. Nothing here is wired, merged, deployed or migrated. Everything is default-off or additive. This document is the implementer's record; it is not an independent review.

## Deliverables

| Area | Files |
|---|---|
| C5 intake extension | `src/media-intake/rightsExtension.js` (new), `src/media-intake/service.js` (edited), `supabase/migrations/20261205090000_extend_customer_media_intakes.sql` (DRAFT) |
| Release guard | `src/reference-studio/referenceGuard.js` |
| Schemas | `src/reference-studio/schemas.js` (`creative-fingerprint.v1`, `continuity-manifest.v1`) |
| Tier-1 extraction | `src/reference-studio/fingerprintT1.js`, `src/reference-studio/sandboxPort.js` |
| Retention / deletion / takedown | `src/reference-studio/retentionPolicy.js` |
| Tests | `test/acc01-c-*.test.js`, `test/helpers/acc01-intake-fake.js` |

### 1. C5 intake extension
- Optional input fields `source_kind`, `rights_basis`, `use_scope`, `people_present`, `consent_ref`, `licence_ref`, `retention_class`, `expires_at`. `rights_confirmed: true` is still required.
- Coherence rules (rejected with `VALIDATION_ERROR` 400): `people_present: true` needs `consent_ref`; `rights_basis: licensed` needs `licence_ref`; `rights_basis: reference_only` cannot have `use_scope: brand_asset`; reference-only material cannot use retention class `brand`; `expires_at` must be an ISO datetime strictly in the future.
- Default: `rights_basis: reference_only` without `use_scope` stores `use_scope: reference_only`.
- Back-compatibility: with no C5 field the INSERT statement, parameters, idempotency hash and response are byte-for-byte what they were. New columns appear in the INSERT only when supplied, so code can ship before the migration is applied for requests that omit them. Response fields appear only when stored.
- Loader enforcement (C5): `referenceForGeneration` (and therefore `referenceForComposition`) now calls the release guard before reading any bytes. A `reference_only`, expired, consent-less or non-ready asset returns `RESOURCE_NOT_AVAILABLE` 404 (same code as every other denial; no oracle).
- Migration: eight nullable columns, check constraints mirroring the rules, no default, no data rewrite, RLS and grants untouched. The existing `guard_intake()` trigger compares every column except the lifecycle ones, so the recorded rights facts are immutable after insert. Rollback note is in the file (no down migration).

### 2. Release guard
`decideRelease / assertReleasable / partitionReleasable`: pure, fail closed. Destinations `generation_provider`, `analysis`, `tenant_member`, `other_tenant`. Denies on: any other-tenant destination; `reference_only` by scope OR rights basis to a provider; non-`ready` state (revoked, deleted, rejected, quarantined, initiated); expiry; people without consent to a provider; unknown enumerations, destinations, clock. Same-tenant `analysis` of reference-only assets is allowed (that is the point of reference-only intake).

### 3. Schemas
Strict zod schemas plus a recursive key screen refusing face, voice, biometric, embedding, transcript, lyrics, media, image, frame, thumbnail, bytes, base64, url, path, likeness names at any depth. Every feature carries `method`, `extractor_version`, `confidence` (deterministic and human-confirmed are 1; model estimates are below 1). The only free text is one quoted fragment of at most 160 characters. Manifest: contiguous scenes, constraints inherited only from earlier scenes, fictional characters only, at most three rights-checked product references per scene.

### 4. Tier-1 fingerprint
Pure parsers (ffprobe JSON, scene-cut metadata, 16x16 RGB sample strip for palette/luma, ebur128 loudness) tested on canned outputs captured from a synthetic lavfi clip. Execution: `writeImmutableCopy` then `probeHardened` then three ffmpeg passes (scenes, palette strip, loudness) under `buildSandboxArgs` + `prlimit`, outputs read through `readRegularOutput`. Failure codes: `FINGERPRINT_SANDBOX_UNAVAILABLE` (503), `FINGERPRINT_INPUT_INVALID`, `FINGERPRINT_INPUT_TOO_LONG` (422). `maxBytes` and `maxDurationSeconds` are required configuration (the reference-video cap is UNRESOLVED; no default). The scene threshold 0.3, 1 fps sampling and 4-level palette are recorded in `extractor.parameters`.

### 5. Retention policy
`createRetentionPolicy(config)` throws `RETENTION_POLICY_UNRESOLVED` for any missing value (class bases and durations, fingerprint rule, takedown response time). `expiryFor`, `isExpired`, `planDeletionCascade` (ordered: revoke, mark, delete bytes, derived objects, scene clips, manifests, fingerprints per rule, evidence last) and `createTakedownRequest` are pure. Test values are synthetic and are not proposals.

## Tests added
`acc01-c-intake-rights` (29: validation matrix, defaults, back-compat, loader), `acc01-c-reference-guard` (11), `acc01-c-intake-migration-source` (2), `acc01-c-reference-schemas` (9), `acc01-c-fingerprint-t1` (16, one skipped), `acc01-c-retention-policy` (5), `acc01-c-intake-rights.postgres` (5, gated).

## Skipped tests (stated plainly)
- `acc01-c-intake-rights.postgres.test.js`: skipped without `TEST_DATABASE_URL`. **Not executed by lane C.** It was written blind against the migration chain and may need small fixes on first run.
- Real-sandbox fingerprint test: skipped where `/usr/bin/bwrap` is unusable. The sprint sandbox has no bubblewrap, so the sandboxed tool path (bind modes, prlimit, uid mapping with `/out`) has **not** been run. I did run the exact ffmpeg argument lists unsandboxed once, by hand, to confirm they parse and produce the canned formats; that is not evidence for the sandbox.

## Deficiencies and open items
- Sandbox path unverified end to end (above). `probeHardened` only accepts MP4/mov input (forced `-format_whitelist mov`), which matches intake today (video/mp4 only). Images have no Tier-1 extractor.
- Fingerprint persistence (`creative_fingerprints` table), the Tier-2 model estimator, the keyframe similarity guard (threshold unapproved) and a takedown endpoint are not built. Fingerprints are returned as objects, not stored.
- Palette luma uses stored (non-linear) RGB with Rec.709 weights; "contrast" is twice the luma standard deviation, clamped. These are descriptive, not perceptual calibrations.
- Scene detection is the ffmpeg `scene` score at a fixed threshold; hard cuts only, dissolves may be missed. Counts above 2000 scenes are rejected.
- `people_present` and consent are attestations only; nothing verifies them. The guard blocks provider release without a `consent_ref`, but does not validate the reference.
- Licence expiry of `licence_ref` is not modelled beyond `expires_at`.
- The loader guard covers `referenceForGeneration`/`referenceForComposition`. The generic preview route (`preview`) still serves same-tenant reference-only assets to their own tenant (intentional; it is not a provider or cross-tenant release). Any other path that reads `media_assets` directly (for example in quotes/worker code) must call the guard.
- `retention_class` and `expires_at` are recorded but nothing yet enforces expiry (no sweeper); `physical_deletion` still reports `pending_retention_policy`.
- Reference-video size cap, retention values, takedown response time and fingerprint-retention rule remain UNRESOLVED founder decisions.

## Wiring notes for the integration captain (shared files; not edited here)
1. **Sandbox port swap**: when Lane A lands `src/media/hardenedSandbox.js` (C1), change only `src/reference-studio/sandboxPort.js` to re-export `buildArgs`-compatible equivalents. The T1 module calls `buildSandboxArgs({ inputs, outputDir, command })`, `probeHardened({ file })`, `writeImmutableCopy(dir, bytes, max)`, `readRegularOutput(file, max)`. If the C1 names differ, adapt inside the port, not the extractor.
2. **Generation path**: `src/generation-quotes/service.js` (reference bindings) and `jobs/worker` obtain reference bytes through `CustomerMediaIntakeService.referenceForGeneration`, which is now guarded. Where any shared code resolves reference assets another way (direct `media_assets` read, `supplied_assets`), call `assertReleasable({ asset, destination: { kind: 'generation_provider', tenant_id }, now })` from `src/reference-studio/referenceGuard.js` before bytes or signed URLs reach a provider adapter. Quote creation should also reject a `reference_only` asset in `supplied_assets` early with the same 404.
3. **Cross-tenant**: use `destination.kind = 'other_tenant'` (always denied) for any benchmark, dedup, shared-embedding or cross-customer feature.
4. **Migration order**: `20261205090000` must sort after `20261026130000_create_customer_media_intakes.sql`. It has no dependency on other lanes' drafts.
5. **Composition factory (C7)**: none exported yet. A `createReferenceStudioService(deps)` returning null when `REFERENCE_STUDIO_ENABLED` is off is the next step; it would take `{ intakeService, storage, retentionConfig, fingerprintConfig }`. No flag is read anywhere today.
6. **Retention config** must come from server-owned configuration and be validated with `createRetentionPolicy` at boot; startup should fail closed (feature off) while any value is unresolved.
7. Request-schema docs for `POST /customer/assets/uploads` (new optional fields) belong under `docs/contracts/acc-01/` (C8) if the captain wants them published.

## Lane C-2 security fixes (BG-ACCELERATION-01; implementer's record, not an independent review)

Branch `acc01-c2-security`. Responds to R2 findings M-C1, m-C2 and the unanchored sandbox-failure regex. Default-off/additive: a request that omits every C5 field produces the same INSERT, idempotency hash and response as before.

- **M-C1, insert**: `complete()` now stores `allowed_uses` through `allowedUsesForIntake`, which removes `image.generate.reference` and `video.generate.reference` unless the intake passes the provider-release test (not reference_only by scope or basis, not expired at completion time, people have consent, people_present declared). `campaign.preview` and other rights are untouched.
- **M-C1, defence in depth**: `RightsAwareMediaReferenceLoader` -> `findAuthorizedReference` (Postgres: LEFT JOIN `customer_media_intakes` plus `providerReleaseSql`; in-memory: `setIntake` double) and quote-time `rights()` apply the same predicate, bound to an injected clock (`expires_at > now`, strict, so the exact expiry instant is denied). Denial is the existing generic code (`MEDIA_ASSET_NOT_AVAILABLE` for the loader, `RESOURCE_NOT_AVAILABLE` 404 for quotes), so there is no existence oracle. The SQL reads C5 columns through `to_jsonb(i)->>'col'`, so it stays valid before the migration is applied (columns read as NULL). Allow-lists make unknown enumerations fail closed.
- **No intake row = not constrained by this predicate**: assets created by `customerReferenceImageService` (source_kind reference, no intake row) and generated assets keep today's behaviour. This is deliberate; requiring an intake row would break that existing path.
- **m-C2, omitted people_present (decision)**: once a request declares ANY rights fact, `people_present` must be declared too (VALIDATION_ERROR 400 otherwise), except for reference_only intakes, which are never released to a provider. The guard mirrors it: a stored row that declares rights facts but has `people_present` null is denied to a provider (`PEOPLE_UNDECLARED`), and the SQL twin agrees. Residual: a request that declares NO C5 field at all is the legacy shape and keeps legacy semantics (no consent signal exists for it). A product decision could make `people_present` mandatory for all new intakes, which would change the request contract; not done here.
- **Fingerprint runner**: the "tool unavailable" stderr test is anchored (nonzero exit and stderr is one `bwrap:`/`prlimit:` line), as in C1. Swapping the port to `hardenedSandbox.run()` (m-D5) is still the integration captain's wiring item.
- **Not covered**: `preview()` and `list()` still ignore `expires_at` (same-tenant only; no provider/cross-tenant release). There is still no expiry sweeper. Consent and licence references remain self-attested.

## CD-3 minors (BG-ACCELERATION-01; implementer's record, not an independent review)

Branch `acc01-cd3-minors`. Responds to R3 m-C2, m-C3 and m-D5 (lane C part).

- **m-D5 / m-C3, sandbox runner**: `src/reference-studio/sandboxPort.js` and `fingerprintT1.runPass` now run on `src/media/hardenedSandbox.js` `run()` / `buildArgs()`: argv[0] must be the bubblewrap binary (a host argv rejects and is reported as `unavailable`, no host process starts), the writable `/out` directory is watched (4 MiB, 8 entries) and the sandbox is killed when it outgrows that, and setup-failure stderr uses the anchored C1 classification. The hardening argv is byte-identical to before (literal pin in `test/acc01-c-fingerprint-t1.test.js`). The port has no local / unsandboxed mode; the injectable test port is refused when `NODE_ENV=production`. Residual (same as C1): a hostile input that prints exactly one `bwrap: ...` line first and exits non-zero can still force a retryable `unavailable`.
- **m-C2, requests with NO C5 rights field**: the request contract is unchanged. The generation release guard now states the behaviour explicitly. `decideRelease` returns `diagnostics: ['LEGACY_NO_RIGHTS_FIELDS']` on an allowed decision for such an intake. The config flag `MEDIA_RELEASE_REQUIRE_C5=true` (default OFF; only the literal string `true` enables it; read on every call) turns that case into a denial with reason `LEGACY_NO_RIGHTS_FIELDS`, and the SQL twin `providerReleaseSql(i, now, { requireC5 })` (loader, quote `rights()`) follows the same flag; `allowedUsesForIntake` therefore also withholds `*.generate.reference` for such intakes. Only provider release is affected (analysis and same-tenant destinations are unchanged). A row that declares any C5 fact, including `people_present` alone, is not legacy.
- **Enabling `MEDIA_RELEASE_REQUIRE_C5=true` needs a founder decision.** It makes every upload without rights facts unusable as a generation reference (customers must supply `rights_basis` / `people_present` etc.), and it changes behaviour for existing `ready` rows that have no rights facts (they stop being releasable). The default stays OFF so nothing changes until that decision is made. Assets with no intake row (`i.asset_id is null`, e.g. generated assets, `customerReferenceImageService`) are still not constrained by this predicate.

## C-4 expiry display and no-intake-row release (BG-ACCELERATION-01 Sweep 5; implementer's record, not an independent review)

Branch `acc01-c4-expiry`. Responds to the two open R3 items on lane C. Source only; the new migration is a DRAFT and was applied only to a throwaway PostgreSQL database in tests. No request contract changed; `MEDIA_RELEASE_REQUIRE_C5` is untouched (default OFF).

**(a) Expired assets in preview() and list().**
- One expiry predicate: `isExpired(expires_at, now)` in `referenceGuard.js` (strict: the exact expiry instant is expired; an unparseable value or clock counts as expired). `decideRelease` uses it; `expiredSql()` is the SQL twin (`expires_at <= now`); `providerReleaseSql` is now `not expiredSql(...)`.
- Customer display (`CustomerMediaIntakeService.list/get/complete` responses): an expired row is still shown but carries `expired: true`. The field appears only when true, so every other response is byte-identical.
- Preview delivery: `preview()` now runs `decideRelease` with destination `tenant_member`, so an expired asset gets the generic `RESOURCE_NOT_AVAILABLE` 404 (same as unknown/revoked, no oracle). Revoked/deleted/non-ready were already denied. Same-tenant `reference_only` assets stay previewable (the customer's own material; intentional, unchanged).
- Provider-usage listing: `list(actor, input, { usage: 'provider' })` (a service option, not a request parameter; the HTTP route still uses `display`) adds `providerReleaseSql` plus a generate right on `allowed_uses`, so expired, revoked, reference_only, consent-less and unknown rows are hidden.
- Repositories (in-memory and PostgreSQL): new `findForPreview({assetId,tenantId,projectId,now})` (null when expired/revoked/not ready) and `listReferences({tenantId,projectId,brandId,usage,requiredRight,now})` returning `{...asset, expired}` (display) or only releasable assets (provider). They have no HTTP caller today; the intake service has its own SQL. Parity is tested against `decideRelease`.

**(b) Assets with no `customer_media_intakes` row (R3 INFO-1).**
- Fail closed: for a `*.generate.reference` right, an asset with no intake row is releasable only when (1) `source_kind = 'generated'` (platform generated; the DB already ties it to a generation job), or (2) it carries `internal_release_path` in the approved allow-list (`platform_reference_ingest`; nothing sets it in production code today). Anything else is denied by `RightsAwareMediaReferenceLoader` / `findAuthorizedReference` with the existing `MEDIA_ASSET_NOT_AVAILABLE` (same error as a nonexistent asset). Other rights (`campaign.preview`) are not provider egress and are unchanged.
- The flag is the new nullable column `media_assets.internal_release_path` (DRAFT migration `20261206090000_add_media_asset_internal_release_path.sql`: check constraint, reference-only, and added to the immutability trigger). `MediaAssetSchema` accepts it; `create()` writes it only when supplied and SQL reads it via `to_jsonb(a)->>'internal_release_path'`, so code is valid before the migration is applied (reads NULL = not flagged = denied).
- Quote-time `rights()` already inner-joins the intake row, so a no-intake asset is not quotable whether or not it is flagged (kept; tested). `referenceForGeneration` reads the intake row first and 404s without one (tested). `providerReleaseSql` itself no longer treats a missing row as releasable; `releaseSql(a, i, now, right)` composes it with the no-intake rule for LEFT JOIN callers.
- `customerReferenceImageService` and its router are defined but mounted nowhere (grep of `src`, no `createApp` wiring). Its assets (generate rights, no intake row, no flag) are now denied by the loader. Mounted paths (intake upload -> `complete()` -> intake row) are unchanged. Do not flag that service's output as `platform_reference_ingest` without rights facts and a decision.
- Existing test fixtures that build intake-less reference assets with generate rights through the repository (`test/helpers/media-integration.js`, `test/media-recovery.test.js`, one control in `acc01-c2-rights-withhold`) now set `internal_release_path: 'platform_reference_ingest'`, simulating an approved internal path.

**Tests.** `test/acc01-c4-expiry-nointake.test.js` (10) and two new cases in `test/acc01-c-intake-rights.postgres.test.js` (loader/quote no-intake parity incl. the check constraint and trigger; display/provider/preview parity at the exact expiry instant for the SQL repository, the in-memory repository, `decideRelease` and the intake service).

**Not covered / deferred.** A platform-generated asset on a real database was not exercised (needs a generation job fixture); it is covered in memory and by the SQL text. `findForPreview`/`listReferences` are not wired to a route. There is still no expiry sweeper and no physical deletion. A founder decision is needed before any internal ingest path is allowed to set `internal_release_path`.
