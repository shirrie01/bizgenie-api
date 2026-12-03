# Consolidated founder approval packets: A-01, A-03, A-07 (PREPARED, NONE APPROVED, NONE EXECUTED)

A0/A1 LOCKED. A2 HOLD. Incremental spend GBP 0 unless a packet is approved in writing. Each packet is independent; approving one does not approve another. Verified code head at preparation: `f87503890c7832229808731e687b244b0d46894b` (hosted CI 47077122694 SUCCESS). Any approval must name the exact head current at that time.

| | A-01 hardened sandbox on Cloud Run | A-03 migrations (6 drafts) | A-07 real-host filesystem diagnostic |
|---|---|---|---|
| Scope | build one image, 2 diagnostic jobs (gen2, gen1), self-test + capability probe + compositor tests | apply `20261204`..`20261209` in order | fingerprint 0700 dir UID mapping + compositor umask under 077/022/000/277, inside A-01 executions |
| Detail | `A-01-runtime-approval-packet.md`, plan #281 section 3 | `A-03-migration-application-packet.md` | `A-07-real-host-sandbox-diagnostic-packet.md` |
| Target | GCP project `bizgenie-backend`, `europe-west1`, Cloud Run jobs only | Stage 1 PG17 restore, then named production DB (founder to name) | same jobs as A-01 |
| Commands | `gcloud run jobs create/execute/delete` per #281 (unverified flags; review `--help` first); service account `bg-sandbox-diag` with no roles | `psql -v ON_ERROR_STOP=1 -f` per file, in order | appended loop in the A-01 `--args` |
| Cost / max exposure | expected ~USD 0.01; ceiling USD 0.50 executions, USD 2.00 incl. image build (list rates unverified) | GBP 0; restore/branch cost unknown, to be quoted; brief table locks | inside A-01 ceiling, not additive |
| Identities | one IAM change: create no-role service account; temporary build/run operator | one time-boxed DDL-capable operator | as A-01 |
| Preconditions | Codex verdict on exact head; CI green incl. real-bwrap step; founder names head | Codex verdict; CI; backup/PITR; applied-migration listing; maintenance window | A-01 approved; script in the built commit |
| Evidence | probe JSON, self-test exit, compositor test lines, digest and SHA | catalog queries, row counts, privilege audit, rehearsal on Stage 1 | uid_inside 65534, WRITE_OK, modes under 4 umasks |
| Stop | spend nears ceiling; any retry; any need for network, secret, customer data | any file error, unexpected unapplied migration, row-count change, lock beyond window | any unexpected write result: record, do not fix in place |
| Rollback / cleanup | delete both jobs, remove service account, verify `jobs list`/`services list` unchanged | reverse order per ROLLBACK NOTES (data-loss warnings), prefer restore | as A-01 |
| Residual risk | Cloud Run may refuse user namespaces; hosted media then stays unavailable by design | scope chosen by trusted server; owner can TRUNCATE; lock time unmeasured | result may be a finding needing a separate decision |

## Recommendations for founder decisions (proposals only; nothing here is approved, nothing is a production default)
### 1. Evaluator identities (FD-08; roster stays empty until you approve)
Engineering constraints already enforced: id unique per kind; `human` is identified by `role`, `model` by `model_id`, `deterministic` by `checker_version`; criteria limited by the immutable ceiling (`brand_fidelity`, `product_accuracy`, `commercial_creative_quality`, `originality`, `commercial_effectiveness` are human-only; the other five may use deterministic or human; a model alone is never sufficient); validity window checked at use and at `issued_at`.
Requirements to approve, not names (I cannot know them and will not invent them):
- **Human**: roles, not people (e.g. `brand_reviewer`, `rights_compliance_reviewer`, `product_claims_reviewer`), each with a named accountable owner recorded in `approved_by_ref`, no personal data in the roster, a separate role for `compliance_rights` and `approved_claims` from whoever produced the asset (separation of duties), and valid windows of at most 90 days with renewal by a new pinned roster.
- **Deterministic**: checkers by `checker_version` that exist in this repository and have tests (technical integrity, hash/probe checks, claims-list match), version bumped on any change.
- **Model**: none required for approval now; if later listed, only as advisory input beside a human, with the exact `model_id`+version and an evaluation record. Listing a model grants no criterion in the human-only set.
- Process: roster changes by pull request, founder approval reference, new `version` and `EVALUATOR_ROSTER_SHA256` pin; revoke by status `revoked` plus new pin.
### 2. Evidence TTLs by evidence class (FD-09)
The code takes ONE ceiling (`CREATIVE_QUALITY_EVIDENCE_TTL_SECONDS`, guard-rails 60 s to 7 d, no default). Proposal for you to approve or replace, with a follow-up to allow a per-evaluator-kind map (not built):
| Class | Proposed maximum lifetime | Reason |
|---|---|---|
| deterministic (hash, probe, rule checks bound to asset bytes) | 1 hour | cheap to re-run; stale results add no information |
| model (advisory) | 1 hour | non-repeatable judgements; short to limit drift |
| human review (scope-bound to one revision) | 24 hours | scarce; rights and claims decisions should not outlive the revision work session |
Until a per-kind map exists, the single value must be the **shortest class you accept (1 hour)**, because a longer single value would extend model and deterministic evidence. Evidence is also bound to one revision, so a new revision always needs fresh evidence. Approved values are yours; none is set in code or config.
### 3. Audio licence-store architecture (FD-07)
`createStoredMetadataResolver({ load })` already requires an injected loader; production refuses any other resolver and any fixture. Proposed shape: an append-only `audio_licences` table (tenant-independent library plus tenant-owned rows), keyed by `asset_sha256` and `proof_ref`, holding licence_type, licensor, term, territory, commercial_use, verification {status, verified_at, verifier_ref}, usage {media_types, derivative_rights, mix_rights, attribution}; written only by a verification step run by an identified human or provider-evidence check, never by the request that wants to use the audio; the loader is read-only, returns the exact resolved record, and is rate-limited; revoked or superseded licences are new rows, not edits; RLS follows the quality-records pattern (scoped settings, fail closed). Licence-type and media-type vocabularies remain provisional until you approve them; no provider or price is proposed. Needs its own migration (A-03 style) and approval.
### 4. Approved release-path verifiers (FD-05/FD-06)
Only `platform_reference_ingest` is approved. A verifier must return exactly `true` and be injected by server code. Proposed verifier requirements for that path: (a) the asset row was created by the platform ingest worker identity, not by a customer request; (b) the stored bytes' SHA-256 equals the ingest record and the rights fields satisfy the C5/C4 guard; (c) a matching `media_asset_release_provenance` row can be inserted in the same transaction (the deferred constraint then enforces it); (d) tenant, project and brand match the intake; (e) any thrown error or non-true result means denial. For `generated` assets: a generation-job verifier that confirms the same tenant, project, job and generation exist. No additional release path is proposed.

## HMAC key rotation
Bounded design: `design/HMAC_KEY_ROTATION.md`. Not implemented; needs your decision on the secret store and approval to build.
