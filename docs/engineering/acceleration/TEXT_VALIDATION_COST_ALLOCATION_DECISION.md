# Decision note — provider cost of text output rejected by local validation

Status: **founder commercial decision required; nothing here is approved or implemented.** Separate from the accepted #314 technical delta. No change to customer credit policy is proposed without approval.

## Observed behaviour (source fact)
`test/acc04-c2-image-text-dispatch.test.js` ("output that fails validation releases…"): the text provider's strategy call returned output, local validation then rejected it. The marker is `accepted`, the customer reservation is released, no debit is recorded, and replay never re-dispatches. The provider incurred real expense that no customer paid for.

## Why it is a commercial, not a source, question
- Releasing is customer-friendly and matches earlier behaviour; the code is not wrong, but the *cost* is unbudgeted.
- Charging the customer for output they never received contradicts the existing refund-on-failure posture; no automatic charge is proposed.
- Retrying would incur further provider spend.

## Options for the founder
| Option | Customer effect | Provider cost | Control needed |
|---|---|---|---|
| A. Absorb as internal loss | none | borne by BizGenie | record per-job internal-loss ledger entry; daily/monthly cap; fail closed when cap reached |
| B. Bounded free retry | none | bounded extra | max retries per job, must not redispatch the original marker; new job id and marker per retry |
| C. Charge a reduced credit class | partial debit | partly recovered | needs approved credit policy and quote text |
| D. Block further text generation after N validation failures per tenant | friction | capped | threshold set by founder |

Recommendation (proposal only): A with a cap, plus D as a safety stop, because it keeps customer policy unchanged. Data needed first: observed validation-failure rate from synthetic or founder-run tests; provider cost per text job.

## Out of scope here
No code change, no credit-policy change, no spend. Related: a *truncated* provider reply (`GenerationIncompleteError`) with a ledger configured holds the reservation (ambiguous) rather than releasing — also a policy question of the same family.
