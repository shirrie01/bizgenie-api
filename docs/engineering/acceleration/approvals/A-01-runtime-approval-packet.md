# A-01 Runtime approval packet — hardened media sandbox on Cloud Run (PREPARED, NOT APPROVED, NOT EXECUTED)

Status: **no approval exists.** The USD 2 diagnostic allowance and the GBP 25 paid-generation allowance are **not approved** by BG-ACCELERATION-01. A0/A1 LOCKED; A2 HOLD. Nothing in this packet has been run. This packet exists so a founder decision can be made in one read.

## 1. What is being asked
Permission to (a) build one named source commit into the registry and record its digest, (b) create one dedicated no-role service account, (c) create and execute two Cloud Run jobs (hardened self-test; capability probe) within the ceiling in `docs/launch/BG_CLOUD_RUN_SANDBOX_DIAGNOSTIC_PLAN.md` (#281), then (d) delete both jobs and the identity. No service, traffic, revision, secret or database is touched.

## 2. Exact source to be built (fill at approval time)
| Item | Value |
|---|---|
| Commit | the `integration/acc-01` head at approval time (currently `5c39e5dc4f6e4c33d0f1d751b513271c78e7038b`; will move) |
| Independent verdict required first | Codex assurance on lanes A, A-2, B, C, D (PRs #285-#289) and #282/#283: **outstanding** |
| CI required | hosted run green on the exact head, including the `REQUIRE_REAL_SANDBOX=1` real-bubblewrap step |
| Digest | does not exist; produced by the approved build only |

## 3. What the runtime must provide (from `HOST_REQUIREMENTS` in `src/media/hardenedSandbox.js`)
1. User namespaces permitted for bubblewrap; the hardened self-test passes only under a Docker profile that allows it (CI measured: `systempaths=unconfined`/privileged). **Open question for the diagnostic: does Cloud Run (gen2) allow it?** If not, hosted media stays `unavailable` (fails closed) and a different isolation design is needed; no weakening is proposed.
2. Container pid and memory limits (not provided by the helper; `RLIMIT_NPROC` is per host UID).
3. A disk quota or size-limited filesystem under `os.tmpdir()` (the output watcher is a 200 ms poll, not a quota).
4. A seccomp profile at the container level (no bwrap `--seccomp` filter is passed; deferred, would change the golden argv).
5. Read-only `/usr`, `/lib`, `/lib64`, `/etc/alternatives` present in the image.

## 4. Parameters, identity, ceiling
Unchanged from #281: project `bizgenie-backend`, region `europe-west1`, 1 vCPU / 1 GiB, <=180 s per execution, two executions, dedicated service account **with no roles**, maximum spend USD 2 (expected order USD 0.01). Creating the account is an IAM change and needs its own approval.

## 5. Acceptance criteria
- Pass: self-test exit 0; probe `production_set_works: true` with every tool step OK; the real-bubblewrap tests (`test/hardened-sandbox-real.test.js` with `REQUIRE_REAL_SANDBOX=1`) executed and passed on that runtime.
- Fail-closed result is also valid evidence: if namespaces are denied, record it; no fallback is added.
- Anything that needs a network, secret, paid provider or customer data is out of scope.

## 6. Cleanup and rollback
Capture logs; delete both jobs; read-only verify `gcloud run jobs list` shows no `bg-sandbox-diag-*` and `gcloud run services list` is unchanged; remove or disable the service account and revoke temporary operator permissions; keep digest + SHA in the evidence record.

## 7. Related, separate packets (each needs its own approval; none requested)
A-02 paid generation acceptance; A-03 migrations (`20261204090000_create_creative_quality_records.sql`, `20261205090000_extend_customer_media_intakes.sql`: both applied together to a disposable PostgreSQL 16 chain by `npm run migrations:rehearse -- --allow-older` on 5c39e5dc with ok=true; a PG17 rehearsal is still required by the script's own rule); A-04 any merge to main; A-05 hosted activation; A-06 live Stripe/publication.

## 8. Decision requested (founder)
Approve, amend or decline A-01 as written. Declining leaves hosted media UNAVAILABLE by design; the source package is unaffected.
