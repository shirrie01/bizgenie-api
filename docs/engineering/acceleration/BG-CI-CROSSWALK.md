# BG-CI-01..18 crosswalk against the canonical register rows

Status: documentation only. A0/A1 LOCKED; A2 HOLD; GBP 0. Nothing here is accepted, deployed or activated by this document. No self-acceptance: "accepted" appears only where #191 records an independent PASS.

## 1. Canonical source and what it does and does not contain
- Canonical IDs/titles: Mission Control TASK_REGISTER rows 215–232 (sheet `1N4Yf4hgi5a-ZB_VXZ7WSteLyTVWsX14wxmESvCzMtcc`; recovery comment #191 `7409823788`). All 18 rows are status `APPROVED REQUIREMENT / AUDIT PENDING`. BG-CI-01 and BG-CI-02 are **Founder-first**; BG-CI-03..18 are **PHASED**.
- **The register rows hold only** ID, title, priority, status, owner role, evidence link and shared governance text. **Detailed per-requirement acceptance criteria are NOT in the register.** The "criteria basis" column below is therefore recovered by inference from the approved Canon/related evidence (`docs/launch/BG_CREATIVE_INTELLIGENCE_02_ARCHITECTURE.md` and accepted PR scopes) and every such item is marked **inferred**; unknowns are marked **UNKNOWN** and must be confirmed by the founder/Canon owner. This document does not invent criteria.
- Shared governance applying to every row (from the register): original adaptation only; permitted APIs/licensed data only; provenance, tenant isolation, consent, retention, rights and originality controls; verified vs attested vs estimated vs simulated evidence must be distinguished; no hidden scoring and no new publication block without Canon approval.
- The mapping is **many-to-many**: one BG-CI row maps to several X groups/files/PRs, and one X group serves several rows. X01–X18 (section 3) are supplementary capability groups, not substitutes for BG-CI IDs.

## 2. Canonical BG-CI-01..18 mapping
Heads verified 2026-12-04 (draft/open, none merged to main): #316 `7ce69ba8` (C4, **PASS**), #322 `f6307783`, #323 `b2510ec8`, #324 `bfbd93aa`, #325 `1bf04e1d`, #326 `82639ab3`, #327 `11277a25`, #328 `26d84696`, #329 `0a26f71b`, #330 `2055d536`. Only #316 (C4), #314 and the earlier accepted scopes (#324 text recovery, #325 docs, #327 TTL) have independent verdicts on record; the Day-3 corrections (#322, #323, #326, #328, #329) await Codex acceptance.

| BG-CI | Title (canonical) | Wave | Criteria basis (inferred / UNKNOWN) | Implementation (files) | PR heads | Tests | Independent verdict | Missing capability | Operational dependency | Founder-visible offline demo |
|---|---|---|---|---|---|---|---|---|---|---|
| 01 | Customer Reference Studio | Founder-first | inferred: customer supplies authorised references; guarded intake, fingerprint, treatment, tenant-scoped, retained per policy. UNKNOWN: exact accepted input types | `src/reference-studio/*`, `src/media-intake/*`, `src/treatment/*` (X01,X02,X03,X15,X16) | #316 | acc01 fingerprint, C4, reference guard | #316 PASS scoped to C4 composition and public projection | persistence of treatments, visual-similarity guard, richer URL intake | A-03 (schema/RLS), storage retention | reference upload to treatment card (synthetic) |
| 02 | Private Creative Benchmark Lab | Founder-first | inferred: private, rights-clean benchmark registry with rubrics/calibration, kept out of the public repo. UNKNOWN: registry schema, sample size | `src/quality-calibration/{benchmarkSchema,agreement,rubrics}.js`, `scripts/ci/private-media-scan.js` (X12,X17,X18) | #327 (TTL only) | acc02 calibration, private-media-scan | none for the registry | registry persistence/provenance, evaluator roster, `estimated_suitability` class | evaluator availability, private storage | scored benchmark list (synthetic labels) |
| 03 | Market Intelligence Radar | PHASED | UNKNOWN (no criteria recovered) | `src/performance-evidence/*`, `src/social-connectors/*` (X13,X14) | none | evidence tests (adjacent) | none | trend ingestion, aggregation, outputs | platform terms, licensed data | none |
| 04 | Authorised social discovery | PHASED | inferred: only via authorised connectors/permitted APIs | `src/social-connectors/*` (X13,X01) | none | connector tests | none | discovery flows, analytics ingestion | OAuth, platform approval | none |
| 05 | Advanced Content DNA extraction | PHASED | inferred: richer structural DNA than Tier-1 fingerprint | `src/reference-studio/fingerprintT1.js`, `src/creative-intelligence/dnaRead.js`, `src/treatment/treatmentToDna.js` (X02,X03) | #316 | acc01 fingerprint-t1, C4 | C4 #316 PASS (C4 composition and public projection only) | beyond Tier-1: pacing/scene/audio features | none | DNA card (synthetic) |
| 06 | Product/character continuity | PHASED | inferred: product/character stable across outputs | criterion `character_scene_continuity`; Veo reference-image support (X09) | none | provider tests | none | verified product-image customer path | paid real provider (gated) | none |
| 07 | Multi-scene storyboards | PHASED | UNKNOWN | `src/media/stillCompositor.js`, scene inspection (X06,X08,X11) | none | compositor tests | none | storyboard/scene model | sandbox runtime | none |
| 08 | Audio-driven production | PHASED | inferred: audio licence respected, audio-led timing | `src/audio-generation`, `src/media/{audioMix,audioLicence}.js` (X11) | none | audio tests | none | audio timeline, beat markers | audio licence rights | fixture audio mix |
| 09 | Scene-level quality inspection | PHASED | inferred: per-scene defects, evidence TTL | `src/media/scopedVideoInspection.js`, `src/quality/*`, `src/quality-calibration/defects.js` (X05,X08) | #327 | scoped-video-inspection, acc05 TTL (5) | #327 TTL PASS (scope: TTL only) | per-scene keyframes/model | sandbox | quality card (synthetic) |
| 10 | Selective repair/regeneration | PHASED | inferred: repair planned from defects with lineage | `src/quality-calibration/defects.js planRepair`, `parent_generation_id` (X10,X05) | none | calibration tests | none | scene-granular repair | none | none |
| 11 | Copyright/originality/consent | PHASED | inferred from register governance text: rights, consent, originality, retention | `src/reference-studio/{referenceGuard,retentionPolicy}.js`, `src/media/audioLicence.js` (X15,X03,X16) | #316 | referenceGuard, rights-withhold | none for X15 | consent records, similarity guard, retention enforcement | legal review | rights-withheld example |
| 12 | Creative performance benchmarking | PHASED | UNKNOWN | `src/quality-calibration/*`, `src/performance-evidence/*` (X12,X14,X07) | none | calibration tests | none | outcome-linked benchmarks | real outcome data | none |
| 13 | Marketing Gym integration | PHASED | UNKNOWN | `src/creative-intelligence/growth.js` (X07) | none | growth tests | none | integration with benchmark/learning | none | none |
| 14 | Learning Brain integration | PHASED | UNKNOWN | `learning-persistence`, `src/brand-brain` (X07,X04) | #324 (text recovery) | recovery tests | #324 PASS (scope: text recovery only) | learning loop wiring | none | Brand Brain in journey |
| 15 | Provider cost/efficiency | PHASED | inferred: capped, attributed, reconciled provider spend | `src/provider-spend/*`, `src/generation-quotes/*`, `costAllocationMonitor.js` (X07) | #314, #322, #323, #324 | provider-spend PG, cost-allocation, C3 write-receipt | #314 PASS; #322/#323 awaiting Codex | operator gates: bucket retention, billing evidence | cap/estimates, A-03 | spend and absorbed-cost view (synthetic) |
| 16 | Long-form production | PHASED | UNKNOWN | media pipeline (X06,X11) | none | none | none | long-form orchestration | cost cap, runtime | none |
| 17 | Multiple treatments from shared assets | PHASED | inferred: several original treatments from one asset set | `src/treatment/*`, `src/brand-brain` (X03,X02,X04) | #316 | treatment tests | #316 PASS scoped to C4 composition and public projection | multi-treatment fan-out | none | two treatments (synthetic) |
| 18 | Continuous creative improvement | PHASED | UNKNOWN | quality + learning (X05,X07,X12) | #327 | quality suites | none | feedback loop | real outcome data | none |

Class summary (not a verdict): accepted-scope only for the PASS items above; everything else is implemented-awaiting-review, partial, missing or operationally gated as shown. No BG-CI row is fully accepted.

## 3. Supplementary capability groups X01–X18 (NOT BG-CI IDs; positional correspondence with BG-CI-01..18 is NOT implied)
Classes: accepted / implemented awaiting review / partial / missing / operationally gated. PR heads were verified 2026-12-04 and are draft or open unless stated; none is merged to main.

| X | Capability | Implementation (files) | PR / head | Tests | Independent acceptance | Class | Remaining implementation | Operational dependency | Founder-visible offline demo |
|---|---|---|---|---|---|---|---|---|---|
| X01 | Reference ingestion (authorised upload, permitted URLs) | `src/media-intake/*`, `src/product-intelligence/urlPolicy.js` | draft stack, see §5 | upload-inspector, fonzo-workspace-intake PG | prior accepted baselines (not re-verified here) | partial | URL allow-list tied to platform terms; no media fetch | real malware scanner (only fake in tests); bucket policy | Fonzo intake test (synthetic) |
| X02 | Creative fingerprint and Content DNA | `src/reference-studio/fingerprintT1.js`, `src/creative-intelligence/dnaRead.js`, `src/treatment/treatmentToDna.js` | #316 `7ce69ba8` (C4 composition and public projection) | acc01-c-fingerprint-t1, C4 tests | C4 #316 PASS | partial (Tier-1 only; DNA extractor/taxonomy incomplete) | richer extractor, taxonomy version | sandbox host behaviour (A-01/A-07) | fingerprint on a synthetic clip |
| X03 | Original brand-specific treatments | `src/quality/creativeTreatment.js`, `src/treatment/*` | #316 | treatment tests | #316 PASS scoped to C4 composition and public projection | partial | persistence, visual similarity guard | none | treatment card in rehearsal |
| X04 | Brand Brain reuse | `src/brand-brain` | draft stack, see §5 | golden-journey PG | A1 scope accepted earlier | accepted (A1 scope) | brand asset library rights | none | Brand Brain in golden journey |
| X05 | Customer-visible quality assessment | `src/quality/*` (acceptance record, evidence TTL), `src/quality-calibration/{scoring,rubrics}.js` | #327 `11277a25` (per-kind TTL) | acc05-quality-ttl-by-kind (5), quality suites | none | implemented awaiting review (advisory only; blocking needs founder calibration) | customer-facing criteria display; thresholds/roster values | founder calibration, evaluator roster identities | quality record in rehearsal |
| X06 | Hybrid compositor | `src/media/stillCompositor.js`, `videoDecode.js` | on the draft stack (see §5) + #328 packet | ffmpeg-hybrid-compositor etc. | none for hosted runtime | operationally gated | scene-replacement mode | Cloud Run userns (A-01/A-07) | local fixture compose |
| X07 | Marketing Gym / learning / provider economics | `src/creative-intelligence/growth.js`, `learning-persistence`, `provider-spend`, `generation-quotes` | #323 `b2510ec8`, #324 `bfbd93aa`, #314 `f51d85a0` | cost-allocation, recovery, spend PG tests | #314 PASS; #323/#324 under Codex review | implemented awaiting review | reference-insight inputs | provider spend policy approvals | credit/spend in journey test |
| X08 | Scene-level inspection | `src/media/scopedVideoInspection.js` (whole-file) + `src/quality-calibration/defects.js` | draft stack, see §5 | scoped-video-inspection | none | partial | scene model, per-scene keyframes | sandbox | n/a |
| X09 | Continuity controls | criterion `character_scene_continuity`; Veo reference-image support | draft stack, see §5 | provider tests | none | partial (requires verification of customer path) | verification of product-image path | real provider (paid, gated) | n/a |
| X10 | Targeted repair / regeneration | `src/quality-calibration/defects.js planRepair`, `parent_generation_id` lineage | draft stack, see §5 | calibration tests | none | partial | scene-granular repair | none | n/a |
| X11 | Audio-led storyboards | `src/audio-generation` fixture provider, `src/media/audioMix.js`, `audioLicence.js` | draft stack, see §5 | audio tests | none | partial (storyboard-from-audio missing) | audio timeline, beat markers | audio licence rights | n/a |
| X12 | Private benchmark registry, rubrics, calibration | `src/quality-calibration/{benchmarkSchema,agreement,rubrics}.js` | draft stack, see §5 | acc02-c-calibration | none recorded | partial | registry persistence, provenance | evaluator roster, founder calibration | n/a |
| X13 | Authorised social discovery/ingestion | `src/social-connectors/*` | draft stack, see §5 | connector tests | none | operationally gated | analytics ingestion, platform terms | OAuth, platform approval | n/a |
| X14 | Evidence-class separation | `src/performance-evidence`, `measurementRegistry`, engagement labels | draft stack, see §5 | evidence tests | none | partial | `estimated_suitability` class, provenance | none | synthetic labels |
| X15 | Copyright/originality/consent/privacy/licensing/retention | `src/reference-studio/{referenceGuard,retentionPolicy}.js`, `src/media/audioLicence.js`, rights columns | draft stack, see §5 | referenceGuard, rights-withhold | none recorded | partial | likeness/consent, licence metadata | A-03 migration approval | rights-withhold test |
| X16 | Tenant isolation of reference assets | scope tuple, RLS, `assertPrivateSchema` | draft stack, see §5 | bg-cl-007 tests; C3 journey test (#330 `2055d536`) | tenant isolation connected PASS (Codex X2-C) | accepted (existing scope) | RLS tests for newer tables | A-03 target RLS evidence | foreign-tenant denial in journey test |
| X17 | Private media out of public repo | `scripts/ci/private-media-scan.js` | draft stack, see §5 | no-private-media-in-repo | none recorded | implemented awaiting review/unknown | n/a | none | n/a |
| X18 | Private Mission Control record | Mission Control sheet | n/a | n/a | n/a | existing | register sync by owner | owner | n/a |


## 4. Limits of this document
Inferred criteria are placeholders for the owner to confirm; UNKNOWN rows need Canon text. Classes were assigned from source presence and the PR scopes named; they are not independent verdicts. File/PR attributions are many-to-many judgements by the author and may be corrected by Codex review.

## 5. Per-path source verification (generated 2026-12-04 against origin/main `ad6ddc1acba02eb58eb4e2fb2d9a662bae87900b` and candidate #322 `f6307783`)
Corrects earlier "in main" labels: where a path is NOT on main, the entry below names the earliest open draft PR head that introduces it. "(not isolated)" = introduced in a stack base not itself an open PR.

| Path | On main | In #322 stack | Introduced by (earliest open draft head) |
|---|---|---|---|
| `docs/launch/BG_CREATIVE_INTELLIGENCE_02_ARCHITECTURE.md` | NO | yes | #283 `3cf1ae37` |
| `src/media/audioLicence.js` | NO | yes | #284 `a01ee70e` |
| `src/quality-calibration/defects.js` | NO | yes | #307 `538923ec` |
| `scripts/ci/private-media-scan.js` | NO | yes | #283 `3cf1ae37` |
| `src/creative-intelligence/dnaRead.js` | NO | yes | #306 `b7b34518` |
| `src/creative-intelligence/growth.js` | yes | yes | - |
| `src/generation-quotes/*` | yes | yes | - |
| `src/media-intake/*` | yes | yes | - |
| `src/media/audioMix.js` | NO | yes | #284 `a01ee70e` |
| `src/media/scopedVideoInspection.js` | yes | yes | - |
| `src/media/stillCompositor.js` | NO | yes | #284 `a01ee70e` |
| `src/performance-evidence/*` | yes | yes | - |
| `src/product-intelligence/urlPolicy.js` | yes | yes | - |
| `src/provider-spend/*` | yes | yes | - |
| `src/quality-calibration/*` | NO | yes | #307 `538923ec` |
| `src/quality/*` | NO | yes | #278 `ac7cb653` |
| `src/quality/creativeTreatment.js` | NO | yes | #278 `ac7cb653` |
| `src/reference-studio/*` | NO | yes | #284 `a01ee70e` |
| `src/reference-studio/fingerprintT1.js` | NO | yes | #284 `a01ee70e` |
| `src/social-connectors/*` | yes | yes | - |
| `src/treatment/*` | NO | yes | #284 `a01ee70e` |
| `src/treatment/treatmentToDna.js` | NO | yes | #284 `a01ee70e` |

Note: `src/quality-calibration/defects.js` is introduced by draft #307 (`538923ec`, FD-11 calibration library) and `scripts/ci/private-media-scan.js` by draft #283 (`3cf1ae37`); neither is on main. #316 acceptance covers only its own diff (C4 composition and public projection); it makes no claim about fingerprint implementation or Tier-1.
