# Calibration protocol (provisional, for founder review)

Scope: how humans calibrate the rubrics. Nothing here approves a threshold. **Threshold acceptance is a SEPARATE, later, founder-approved step** that needs its own approval record; until then bands are labels and no result may block publication.

## Research budget note
GBP 10-20 and 10-20 minutes are targets only, no spend authorised. Calibration work uses existing authorised material and the offline library; nothing is purchased or transferred.

## Anchor sets
- An anchor set is a small panel of authorised assets per category chosen to cover each provisional band, with agreed reference scores and written rationale per criterion.
- Anchor media, names, scores and any identifying hashes or file names are held in the PRIVATE register (Mission Control), never in this repository. The public repo holds only the abstract schema in `benchmarkSchema.js`: an opaque `pvt:` reference, category, rubric version, status, score status (`scored_privately` or `unscored`), rater count and the rule acknowledgement.
- Only authorised media with sufficient evidence may be used. Rule: **rescore only where authorised media and sufficient evidence are available**.
- Status values: `provisional_manual` (human-scored, uncalibrated; the default), `calibrated` (only after agreement targets are met and the founder records approval), `retired`.

## Blind rating procedure
1. The coordinator assigns each rater a randomised order of assets; ratings are made independently.
2. Raters see the asset and the rubric only: no other rater's scores, no model scores, no provenance that reveals which anchor band an asset belongs to.
3. Each rater enters per-criterion scores with evidence refs (timestamps, frame refs, inspection refs). A criterion with no evidence is left blank, never guessed.
4. Gates are rated by a separate gatekeeper (below) and are not averaged away.
5. Include repeats: a random subset is rated again after a delay by the same rater to measure repeatability.
6. After all ratings are locked, the coordinator runs `agreement()` and `repeatability()`; discussion of flagged criteria happens only after locking, and revised scores are new superseding records (history kept).

## Roles
- Rater: scores criteria blind; at least 2, three recommended per asset.
- Gatekeeper: evaluates the five gates with evidence; may be a rights/compliance owner; cannot be overruled by score.
- Calibration coordinator: assigns assets, runs statistics, holds the private register.
- Founder: sole approver of any threshold, of `calibrated` status, and of any enforcement.

## Tracking provisional benchmark scores
Each benchmark asset has one abstract entry (schema above) in the public repo at most as a count of statuses, and the real scores in the private register. Entries start `provisional_manual`. Re-scoring creates a new superseding record; earlier records are kept.

## Out of scope here
Threshold values, pass/fail cut-offs, blocking, customer-visible scores (Canon Amendment B remains the prerequisite), model-based judges as sole evaluators, and any spend.
