# BG-ACCELERATION-01 evidence register (SOURCE-ONLY; not a launch clearance)

Scope: source and offline synthetic evidence only. A0/A1 LOCKED, A2 HOLD. Nothing here was deployed, migrated on a live database, run on Cloud Run, paid for, charged on Stripe or published. No PR is merged to main. The 67-82 engineering-day roadmap and BG-CI-01..18 remain open; this register does not declare them complete.

Integration candidate: `integration/acc-01` code head `fa6aa4b28e91b9da29dd8877f1f9d79775331f3c` (draft PR #284 to main, never to be merged without approval). Hosted CI run 46956164662: both jobs success. Local suite on that head: 1584 tests, 0 fail, 11 skipped (database- or sandbox-gated; hosted CI runs them with PostgreSQL 17 and real bubblewrap). Offline journey: PASS, SIMULATED, networkAttempts 0, publishedItems 0. Mutation table: 16/16 as documented.

"Reviewer verdict" below means a Claude fresh-context reviewer (R1a/R1b/R2/R3). **No Codex independent verdict exists for any item; Codex assurance is outstanding and is not claimed.**

| Workstream | PR | Exact source SHA | Hosted CI | Reviewer verdict | Remaining deficiencies |
|---|---|---|---|---|---|
| IC integration | #284 | `fa6aa4b2` | run 46956164662 success | none (composite) | draft only; shared-file wiring, PG17 migration rehearsal, Codex lanes E/F/G absent |
| Sandbox hardening fix | #282 | `8163cd0c` | success (both jobs) | R1b: conditions addressed | needs privileged Docker profile in CI; Cloud Run behaviour unknown |
| Leak guard | #283 | `3cf1ae37` | success (both jobs) | R1b: conditions addressed | cannot detect confidential plaintext (documented) |
| Compositor / hero | #275 / #279 | see lane A-2 | via #289 | R1a: conditions addressed in A-2 | seccomp, disk quota, `--json-status-fd` deferred |
| Lane A media sandbox | #287 | `a793c91c` | run 46897801718 success | none | clips audio dropped; memory cost unmeasured |
| Lane A-2 review fixes | #289 | `89574936` | run 46902464727 success | R3 (sandbox helper): ACCEPT | host pid/memory/disk/seccomp are runtime requirements |
| Lane B quality | #285 | `d2093db5` | run 46896743848 success | R2: accept-with-conditions | superseded by B-2/B-3 |
| Lane B-2 security | #294 | `7428b574` | run 46947273480 success | R3: accept-with-conditions | see B-3 |
| Lane B-3 minors | #296 | `8d88680d` | run 46953855232 success | none yet | no signed-evidence expiry; cap by advisory lock not constraint; not wired; no evaluator roster; thresholds/Amendment B unresolved |
| Lane C intake / reference | #288 | `23895fc8` | run 46898849813 success | R2: accept-with-conditions | superseded by C-2/CD-3 |
| Lane C-2 security | #295 | `f1d629f5` | run 46946173799 success | R3: ACCEPT | assets with no intake row unconstrained; no expiry sweeper; consent/licence refs self-attested |
| Lane CD-3 | #298 | `7c03ad26` | run 46953931150 success (real bwrap 4/4, fingerprint on real bwrap passed) | none yet | stored-metadata resolver loader unwired; single `bwrap:` line spoof residual; `MEDIA_RELEASE_REQUIRE_C5` default off (founder decision) |
| Lane D stills/audio | #286 | `81ba8017` | run 46897360212 success | R2: accept-with-conditions | superseded by D-2 |
| Lane D-2 security | #293 | `fe3d97ac` | runs 46947824348, 46947482026 success | R3: accept-with-conditions | licence resolver must read stored metadata; roster/provider/prices unresolved |
| Lane H journey | #292 | `56036d02` | run 46945615534 success | R3: simulated evidence only | SIMULATED; no PG/RLS, real sandbox, Stripe, providers, WEB |
| Lane H-2 assurance | #297 | `12125dae` | run 46953896539 success | none yet | calendar mutation tests labelling only; SQL/RLS not covered |

## Findings history (closed)
R2 majors M-C1 (reference_only release), M-B1 (forgeable evidence), M-B2 (unbounded strings), M-D1 (licence not bound to bytes): all CLOSED per R3, with regression tests and mutation coverage. Open minors are listed in the table.

## Not done / blocked (approval packets prepared, none approved)
- A-01 runtime sandbox diagnostic: `approvals/A-01-runtime-approval-packet.md`. USD 2 allowance NOT approved.
- A-02 paid generation (GBP 25): NOT approved. A-03 migrations (not applied; PG16 chain rehearsal ok, PG17 required). A-04 main merges, A-05 A2 activation, A-06 live Stripe/publication: not authorised.
- Codex lanes E (intelligence), F (WEB journey), G (commercial mocked): briefs only; not launched here; not duplicated.
- Unresolved founder decisions (CONTRACTS section 10): quality thresholds/Amendment B, evaluator roster, CTA types, retention values and reference size cap, platform list, audio providers/licences, quote classes and credit prices, `MEDIA_RELEASE_REQUIRE_C5`.
