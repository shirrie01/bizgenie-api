# Approval packets (prepared, NOT approved, NOT executed)
| Packet | Needed for | Status |
|---|---|---|
| A-01 Cloud Run hardened-sandbox diagnostic | runtime evidence for sandboxed media | runtime approval packet: `A-01-runtime-approval-packet.md`; plan `docs/launch/BG_CLOUD_RUN_SANDBOX_DIAGNOSTIC_PLAN.md` (#281); **the USD 2 allowance is not approved**; digest to be produced by an approved build |
| A-02 Paid generation acceptance | one plate or audio/image acceptance | not approved; the GBP 25 allowance is **not approved**; each call needs its own approval |
| A-03 Migration application | quality records, intake extension, fingerprints, continuity, ledger | drafts only; application needs an approval per migration set with a disposable-PostgreSQL rehearsal result |
| A-07 Real-host sandbox filesystem diagnostic | fingerprint UID mapping and compositor umask on a real host | separate packet `A-07-real-host-sandbox-diagnostic-packet.md`; **not approved, not executed**; runs only inside an approved A-01 build |
| A-04 Merge of any PR to main | source closure | none authorised |
| A-05 Hosted activation | A2 | HOLD |
| A-06 Live Stripe / publication | commercial launch | not authorised |
Each packet, when requested, must contain: exact SHAs, tests and CI evidence, independent reviewer verdict, parameters, ceiling, identity and permissions, cleanup and rollback, acceptance criteria.
