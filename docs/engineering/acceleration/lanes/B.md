# Lane B — Quality / treatment / DNA (BG-ACCELERATION-01)

Branch `acc01-b-quality`, cut from `integration/acc-01` (c8c10675). Source only: nothing merged to a shared branch, nothing deployed, no migration applied, no provider call, no secret. All new behaviour is default-off; creative-quality **blocking is not implemented and not representable**.

## Deliverables

1. **#278 merged** (`origin/bg-creative-quality-gate-01`, ac7cb653) with no conflicts: `src/quality/creativeAcceptance.js`, `creativeTreatment.js`, `test/creative-quality-gate.test.js`, Fonzo ad brief doc (unchanged, carried in by the merge).
2. **C2 taxonomy** in `src/creative-intelligence/schema.js`: `bg-dna-taxonomy.v1` enumerations (hook, narrative, engagement trigger, CTA), provenance enumeration, `treatment_ref {sha256, version}`, and `DnaPlanRecord` (verified_against_output true only with `human_confirmed`; `treatment_plan` requires `treatment_ref`). `DnaInput` (customer request path) only adds the enumeration check when `classification_version` is `bg-dna-taxonomy.v1`; every other version keeps free-text labels and `plan()` is unchanged, so generation-quotes and bg022 journey tests are untouched.
3. **Adapter** `src/treatment/treatmentToDna.js`: pure; valid #278 treatment -> `treatment_plan` DNA with `treatment_ref = sha256(canonical treatment)`, version `creative-treatment.v1`. Hook/context/value/closure_cta come from the treatment; `engagement_trigger` is null and the four type labels are `unknown` unless the caller passes an explicit taxonomy-valid classification (labels are not invented). Invalid treatment, bad classification or any error returns `null`.
4. **C3**
   - Evaluator identity (`{kind, id, role | model_id | checker_version}`) validated by `validEvaluatorIdentity`; it is inside the evidence and therefore inside `evidenceDigest`. `evaluate()` accepts the legacy bare-string evaluator unless `requireEvaluatorIdentity: true` (the service always sets it).
   - `src/quality/policyConfig.js`: `CREATIVE_QUALITY_GATE_ENABLED` (exact `'true'` only), `CREATIVE_QUALITY_POLICY_VERSION`, `CREATIVE_QUALITY_POLICY_SHA256`, `CREATIVE_QUALITY_BLOCKING_AUTHORISED` (reference, default absent). `resolveTrustedPolicy` throws `QualityConfigError` for a missing pin, invalid policy, version mismatch or digest mismatch.
   - `src/quality/service.js` `createQualityService(deps)`: null when off; fail-closed at construction when enabled with a bad pin/policy; `assess()` returns per-criterion status, reasons, evaluator identity, verdict and score; no aggregate; `blocks` is always `false`; records are append-only and idempotent on `(revision_id, record_sha256)`.
   - `src/quality/repository.js`: `InMemoryQualityRepository` and `PostgresQualityRepository` (full-tuple scoped reads).
   - Draft migration `supabase/migrations/20261204090000_create_creative_quality_records.sql`: composite FK to `campaign_revisions`, RLS enabled and forced, `advisory boolean check(advisory)`, append-only trigger, runtime role `bizgenie_creative_quality_runtime` (select, insert only), no grants to anon/authenticated/service_role, rollback note in the header. **Not applied.**

## Tests added

- `test/treatment-to-dna.test.js` (7): valid mapping, deterministic output, invalid treatment yields nothing, adapter purity/no write surface, taxonomy accept/reject, provenance and verified rules, back-compat with `plan()`.
- `test/quality-service.test.js` (12): flag off returns null, fail-closed pin/policy/digest handling, policy never read from customer input, advisory output shape, `isPublicationEligible` false never blocks (with and without a blocking reference), missing/edited digest refused, evaluator identity binding and ceilings, legacy string behaviour, record idempotency and tenant scoping.
- `test/creative-quality-migration-source.test.js` (1): static checks of the draft SQL.
- `test/creative-quality.postgres.integration.test.js` (4): inserts/idempotency, cross-tenant FK denial, append-only and privilege checks, RLS forced.
- `test/helpers/synthetic-treatment.js`: neutral synthetic fixture (no customer or brand content).
- Existing `test/creative-quality-gate.test.js` (10) still passes unchanged.

## Skipped tests

`test/creative-quality.postgres.integration.test.js` is gated on `TEST_DATABASE_URL` (disposable loopback PostgreSQL) and **skips** in the hosted unit job and in the lane sandbox. It creates its own throwaway database and role and a minimal `campaign_revisions` stand-in carrying the real owner unique key. I ran it once against a local, disposable PostgreSQL **16** instance (4 of 4 pass); it has not run on PostgreSQL 17 and not against the full migration chain.

## Remaining deficiencies (candid)

- No blocking path exists. Quality thresholds, Amendment B, the evaluator authority roster and commercial CTA types remain UNRESOLVED; no numeric threshold is introduced (`policyTemplate()` is still invalid until approved).
- The service is not wired into any route, worker or `index.js` (captain's files). No server-side policy file loader exists: the policy object must be supplied by the host.
- The migration stands alone: it was not run against the full migration chain, and the captain must fix ordering. RLS policies use `using(true)` for the runtime role; tenant isolation relies on the composite FK plus the repository's full-tuple predicates, not on a per-row session setting.
- The adapter cannot derive hook/narrative/trigger/CTA types from a treatment (no source field); they are `unknown` unless a caller or human supplies them. `treatment_ref.version` is a constant because the #278 treatment has no version field.
- Evaluator identity is structurally validated only: nothing checks that an `id`, `role`, `model_id` or `checker_version` belongs to an approved roster.
- `docs/product/*` and Amendment A were read but not changed; this lane has not been independently reviewed (R1/R2 and Codex verdicts are pending).
