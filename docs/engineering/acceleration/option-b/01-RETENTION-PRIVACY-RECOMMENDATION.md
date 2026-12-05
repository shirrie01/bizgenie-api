# Option B — retention and subject-deletion: evidence-backed recommendation (PROPOSAL, no period selected)

Status: source-only proposal. `EARLY_ACCESS_RETENTION_DAYS` has **no value chosen**; capture stays OFF. Decision owner: founder with legal/DPO advice.

## Evidence
- The ICO sets no fixed retention period for marketing/prospect lists. The controller must justify retention by purpose, review it periodically, and be able to show the justification (UK GDPR storage limitation, Art. 5(1)(e)).
- Record the intended erasure time limit per data category in the record of processing (Art. 30(1)(f)).
- Honouring an opt-out needs a minimal suppression record. That is a separate, justified purpose from the lead record.

## Recommendation (a framework, not a number)
1. Founder/legal state the purpose ("pre-launch early-access invitations, up to the 10/20 staged cap") and an end condition (e.g. "invitation round closed, or lead declined/unresponsive after N review cycles").
2. Pick a period from that purpose and record the rationale in the record of processing; set `EARLY_ACCESS_RETENTION_DAYS` only after that sign-off.
3. Add a periodic review date (suggest at each stage approval).
4. **Known gap:** purge and deletion remove the row entirely, so a person who opted out could be re-captured. A hashed suppression list is *not* built; it needs a founder/legal decision (and its own lawful-basis note) before any code.

## What the source now provides (this PR)
- `purge` (dry-run default; `--execute` records a `early_access_retention_runs` row of counts only).
- `retention-health` (exit 5 unless OK: `OVERDUE` = expired rows held more than 48h; `NO_RECENT_RUN`).
- Verified subject deletion: `request-deletion` (operator label + reference that must not contain an email) then `execute-deletion --request-id` (dry-run default). The ledger holds no personal data and is immutable once recorded; deleting the lead cascades to receipts and invitations.

## Purge scheduling (proposal only, nothing provisioned)
Daily run of `purge --execute` by a scheduler under the `bizgenie_early_access_ops` login, with `retention-health` alerting on non-zero exit. Scheduler choice, credentials and cadence require separate approval.

## Founder/legal decisions needed
Retention purpose and period; suppression-list approach; who verifies a deletion requester; whether retention days are reviewed per stage.
