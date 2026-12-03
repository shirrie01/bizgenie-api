# A-07 Real-host sandbox filesystem diagnostic packet (PREPARED, NOT APPROVED, NOT EXECUTED)

Status: **no approval exists and nothing in this packet has been run.** No Cloud Run (or any cloud) command has been executed. A0/A1 LOCKED; A2 HOLD; incremental spend GBP 0 until a founder approves this packet in writing. This packet is deliberately **separate** from A-01 (BG-ACC-02 priority 8): A-01 asks to build and run the hardened self-test and capability probe; A-07 asks only for the two filesystem verifications below. Either can be approved or declined without the other (see section 7 for the dependency).

## 1. What is being asked
Permission to run `scripts/pg17/diag-sandbox-fs.js` and the umask test files inside **the same diagnostic job executions** described by A-01 (one `gen2`, one `gen1`) to observe, on a real Cloud Run host, two behaviours that hosted CI has never exercised:
1. **Fingerprint output-directory UID mapping.** The Tier-1 fingerprint output directory is created `0700` (`mkdirExact(outDir, 0o700)`); the sandboxed process runs as uid 65534 via bubblewrap `--unshare-user --uid 65534`. The design relies on the user namespace mapping the service uid onto 65534. Defect: not yet observed under a real UID mapping.
2. **Compositor end-to-end umask behaviour.** `src/media/exactFs.js` sets exact modes after creation and never alters the process umask; Cloud Run's inherited umask is unknown. Defect: not yet observed under 077, 022, 000, 277.

## 2. Exact source (fill at approval time; do not run before)
Code commit: `<approved SHA>` (must contain `scripts/pg17/diag-sandbox-fs.js`, `test/sandbox-fs-umask.test.js`, `test/ffmpeg-hybrid-compositor.test.js`); the image digest comes from the A-01 approved build. Required before approval: hosted CI SUCCESS on that exact SHA, and an independent (Codex) verdict on the exact head.

## 3. Procedure (NOT EXECUTED)
Inside each of the two executions (gen2, gen1), after the A-01 probe and self-test:
1. `node scripts/pg17/diag-sandbox-fs.js` once per umask in `077 022 000 277`, each in a subshell with that real shell umask. It creates `fingerprint-out` (0700) and `compositor-out` (0777) under a 0700 `mkdtemp` root through the production helpers, runs `id -u; : > /out/probe.txt` in the production bubblewrap option set, reads back whether the file exists, and (root only) a negative control with a 0700 directory owned by another uid that must be DENIED. It removes its own temp root.
2. `node --test test/sandbox-fs-umask.test.js test/ffmpeg-hybrid-compositor.test.js`, filtered to `ok`/`not ok`/summary lines.
One-line loop appended to the A-01 container script before `compositor-tests-done`:
```text
for U in 077 022 000 277; do ( umask $U; echo "umask-run $U"; node scripts/pg17/diag-sandbox-fs.js | tr -d '\n '; echo " fs-exit $?"; node --test test/sandbox-fs-umask.test.js test/ffmpeg-hybrid-compositor.test.js 2>&1 | grep -E "^(ok|not ok|# (tests|pass|fail|skipped))" ); done
```
The `gcloud run jobs` commands are exactly those in `docs/launch/BG_CLOUD_RUN_SANDBOX_DIAGNOSTIC_PLAN.md` (#281) section 3; verify flags with `gcloud run jobs create --help` first. The only change is the longer `--args` string and, if needed, `--task-timeout=300s`.

## 4. Safety properties
No network, secret, database, service, traffic, revision or customer data: synthetic names only, output to stdout. No code change during the diagnostic; a failed write is recorded as a finding (id, stat, umask, exit code) and the remedy is a separate decision.

## 5. Acceptance criteria
- Pass: in at least one execution environment, `uid_inside` = 65534 and `WRITE_OK` for both the 0700 and 0777 directories; negative control `WRITE_DENIED` (or skipped as non-root); for every umask the helper modes are fingerprint dir `0700`, compositor dir `0777`, immutable file `0444`, temp root `0700`; the umask test file passes and the compositor test file reports the bubblewrap tests executed and passed (not skipped) wherever the fingerprint check passed; exit 0.
- `status: unavailable` / exit 2 on both environments is a valid fail-closed result (hosted media stays unavailable by design) and is recorded as evidence.
- A failure on the 0700 directory is a finding, not a fix-in-place.

## 6. Ceiling, cleanup, rollback
Ceiling is the A-01 ceiling, not additive: USD 0.50 for job executions, USD 2.00 including the image build; the added steps are an estimated 10 to 60 s of 1 vCPU per execution. No rerun beyond the ceiling without a new approval. Cleanup is A-01 section 6: capture logs, delete both jobs, verify `gcloud run jobs list` shows no `bg-sandbox-diag-*` and services unchanged, remove the service account and temporary permissions, keep digest and SHA in the evidence record.

## 7. Dependency and decision requested
A-07 needs an image build and a no-role identity, so it can only run under an approved A-01 (or an equivalent approved build). Section 5A of A-01 carries the same steps for convenience; **A-07 supersedes 5A as the separate approval**: A-01 may be approved without 5A. Decision: approve, amend or decline A-07 as written. Declining leaves both defects open and hosted media unavailable.
