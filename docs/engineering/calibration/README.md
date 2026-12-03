# FD-11 creative quality calibration (BG-ACC-01-FD-20261202, lane C)

Status: SOURCE-ONLY, **calibration only**. FD-11 is approved for calibration, NOT threshold enforcement. Nothing in `src/quality-calibration/` is wired to a route, a job or a publication decision. The quality gate in `src/quality/` stays advisory and default-off. No migration, no network, no spend, no media.

## What exists
| Module | Purpose |
|---|---|
| `rubrics.js` | Versioned registry (`calibration-rubrics.v1`) of rubrics for text, image, carousel, ugc, short_form_video, long_form_advertising. Weights sum to 100 per category. Bands, anchors and evidence requirements are in the same object. The whole object is pinned by `RUBRIC_CONFIG_DIGEST` (canonical SHA-256); editing without re-pinning throws at load. |
| `scoring.js` | `scoreAsset()`: per-criterion score `0..max` with evidence refs; otherwise `null`. |
| `gates.js` | Five non-overridable gates. |
| `agreement.js` | Multi-rater statistics, Krippendorff alpha (interval), repeat-run variance, uncertainty interval. |
| `defects.js` | Scene defect model, deterministic selective repair plan, append-only re-evaluation ledger. |
| `benchmarkSchema.js` | Abstract schema for tracking provisional benchmark scores (no data). |
| `mapping.js` | Mapping to `src/quality` criteria (read-only) and the BG-CI traceability stub. |

## Video framework (weights sum 100)
Visual quality and realism 15; Product and brand accuracy 15; Commercial persuasion 15; Character and scene continuity 10; Storytelling and audience retention 10; Audio, voice and lip-sync 10; Originality and creativity 10; Platform and audience suitability 5; Editing, pacing and transitions 5; Technical delivery quality 5. Long-form advertising uses the same ten criteria with an extra evidence requirement (full-length timeline ref). Other category weights are in `rubrics.js` and are proposals for calibration, not approved values.

## Provisional bands (labels only, lower-bound semantics)
0-69 unacceptable; 70-79 draft; 80-89 professional; 90-94 premium; 95-100 exceptional. A fractional total stays in the lower band until it reaches the next minimum (89.9 is professional). Bands are never a pass/fail threshold.

## Scoring rules
1. A criterion score is accepted only if finite, within `0..max` (max = weight, never clamped) and accompanied by at least `min_evidence_refs` (1) well-formed evidence refs. Otherwise the score is `null` with a reason (`SCORE_MISSING`, `SCORE_INVALID`, `EVIDENCE_MISSING`). Nothing is imputed.
2. If any criterion is null the total is `incomplete`: `total: null`, `coverage_fraction` (covered weight / 100) and `score_range {min, max}` where min is the earned points and max adds all uncovered weight. No band.
3. Documented policy flag `allow_extrapolated_estimate: true` (explicit, off by default) adds `estimate` labelled `extrapolated_from_covered_weight`. It is not a total and never earns a band.
4. Gates (rights, consent, factual_accuracy, approved_product_claims, security): each needs `status` plus evidence refs to count as pass. Any fail gives `gate_status: fail`; any unevaluated gives `unknown`. The band is withheld in both cases. There is no override, waiver or offset parameter and unknown options are ignored. A perfect score cannot compensate for a gate.

## Agreement and repeatability
- Per criterion: n, mean, sample stdev (n-1), mean and max absolute pairwise difference.
- Minimum raters 2 (configurable upward only), 3 recommended. Fewer raters give `INSUFFICIENT_RATERS` and no total estimate.
- Disagreement flag: max pairwise gap greater than 20% of the criterion maximum.
- Krippendorff alpha (interval metric) over criteria as units, scores normalised by criterion max; missing values allowed; `null` when undefined (no pairable values or zero variance). Interpretation guidance is a calibration question for the founder, not coded.
- Uncertainty interval on the total (only when every criterion has enough raters): total = sum of per-criterion means; SE = sqrt(sum var_c / n_c), independence between criteria assumed; Student t 95% two-sided with df = min n - 1 (normal 1.96 beyond df 30); clipped to 0..100. This is an approximation for small samples and is reported with its method string.
- Repeatability: per-criterion and total sample variance and stdev over repeated runs of the same evaluator on the same asset; minimum 2 runs.

## Scene defects, selective repair, re-evaluation
- Defect: `scene_id`, `start_s`, `end_s`, `criterion`, `severity` (minor, major, critical), `evidence_ref`.
- `planRepair()` regenerates only scenes with major/critical defects (minor only if `repair_minor`), preserves every other scene, lists criteria to re-evaluate (defect criteria, plus continuity when preserved scenes surround a regenerated one), re-evaluates all gates for regenerated scenes, honours `max_attempts` (default 2, ceiling 3; exhausted scenes go to `escalate_manual`). Output is order-independent and carries a plan digest. It is cost-agnostic: no cost or spend field exists and it authorises nothing (regeneration authority remains `authoriseRegeneration` in `src/quality`, unchanged).
- Re-evaluation records form an append-only hash-chained ledger. A new record supersedes an earlier one by reference; nothing is deleted or edited; a record can be superseded once (no forks); `verifyHistory` detects tampering.

## Mapping to `src/quality` (read-only)
`mapping.js` maps each video criterion and gate to the ten existing advisory criteria. `validateMapping()` checks every target exists in `src/quality/creativeAcceptance` `CRITERIA` through a read-only require. The `security` gate has no counterpart there (calibration-only). Lane B owns `src/quality`; it is not edited.

## Traceability to BG-CI-01..18
See `TRACEABILITY.md`.
