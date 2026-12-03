# A-01 Runtime approval packet — hardened media sandbox on Cloud Run (PREPARED, NOT APPROVED, NOT EXECUTED)

Status: **no approval exists.** The USD 2 diagnostic allowance and the GBP 25 paid-generation allowance are **not approved** by BG-ACCELERATION-01. A0/A1 LOCKED; A2 HOLD. Nothing in this packet has been run. This packet exists so a founder decision can be made in one read.

## 1. What is being asked
Permission to (a) build one named source commit into the registry and record its digest, (b) create one dedicated no-role service account, (c) create and execute two Cloud Run jobs (hardened self-test; capability probe) within the ceiling in `docs/launch/BG_CLOUD_RUN_SANDBOX_DIAGNOSTIC_PLAN.md` (#281), then (d) delete both jobs and the identity. No service, traffic, revision, secret or database is touched.

## 2. Exact source to be built (fill at approval time)
| Item | Value |
|---|---|
| Commit | the integration head at approval time (`integration/acc-02`, which carries the frozen `integration/acc-01` code head `7b8892b4` plus later lanes; will move; the `integration/acc-01` head `5c39e5dc4f6e4c33d0f1d751b513271c78e7038b` named earlier is superseded) |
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

## 5A. Added verification steps (BG-ACC-01-FD lane D; PREPARED, NOT EXECUTED, no Cloud Run command has been run)
> BG-ACC-02: these steps are now also prepared as a SEPARATE approval, `A-07-real-host-sandbox-diagnostic-packet.md`, which supersedes this section as an approval request. A-01 can be approved without 5A.
Both steps run **inside the same two diagnostic job executions** (gen2 and gen1) after the existing probe, self-test and compositor tests. They add no execution, no service, no network, no secret and no data: synthetic names only, output to stdout. The script is `scripts/pg17/diag-sandbox-fs.js` (it must be in the approved build commit; it is read-only with respect to everything except its own `mkdtemp` directory, which it removes).

### 5A.1 Fingerprint output-directory UID mapping (real bubblewrap mapping, inside the container)
Why: the Tier-1 fingerprint pass directory is created `0700` (`src/reference-studio/fingerprintT1.js`, `mkdirExact(outDir, 0o700)`) and the compositors create theirs `0777`; the sandboxed process runs as uid 65534 via `--unshare-user --uid 65534`. The design relies on the user namespace mapping the service uid onto 65534 so that a `0700` directory owned by the service uid is writable inside the sandbox. That is proven by argv tests and by hosted CI only where bubblewrap is usable; it has **never been observed on Cloud Run**.
Steps (all inside the container, one execution environment at a time):
1. Create `fingerprint-out` with mode `0700` and `compositor-out` with mode `0777` through the production helpers (`mkdirExact`), under a `0700` temp root.
2. Run `/usr/bin/sh -c 'id -u; : > /out/probe.txt'` in the production bubblewrap option set (`buildArgs` with the directory bound writable at `/out`), once per directory, and read back whether the file exists on the host side.
3. Negative control (only if the container user is root): `chown 12345:12345` a third `0700` directory and repeat; the write must be denied (proves the first result is about ownership mapping, not about a permissive filesystem).
Expected results: `uid_inside` is `65534` for both directories; `WRITE_OK` and the probe file present for both `0700` and `0777` directories; negative control `WRITE_DENIED`; if namespaces are refused the helper reports `status: unavailable` and exits **2** (fail closed, valid evidence, nothing is weakened).

### 5A.2 Compositor umask verification
Why: `mkdir`/`open` modes are AND-ed with `~umask`; at umask 022 a `0777` output directory becomes `0755` and is not writable by uid 65534; at 077/277 a `0700` directory or `0444` copy can end up unusable. `src/media/exactFs.js` sets the exact mode after creation and never changes the process umask. Cloud Run's inherited umask is not known.
Steps: for each umask `077`, `022`, `000`, `277` run, in a subshell with that real shell umask (so children inherit it): (a) `scripts/pg17/diag-sandbox-fs.js` and (b) `node --test test/sandbox-fs-umask.test.js test/ffmpeg-hybrid-compositor.test.js`, filtered to the summary lines.
Expected results: for every umask `helper_modes` = fingerprint dir `0700`, compositor dir `0777`, immutable file `0444`, temp root `0700`; both sandbox writes `ok` as uid 65534; the umask test file passes; the compositor test file reports the bubblewrap-mode tests as executed and passed (not skipped) wherever 5A.1 passed.

### 5A.3 Exact commands (NOT EXECUTED; same placeholders and review rule as section 3 / plan #281; verify flags with `gcloud run jobs create --help` first)
The container command (`sh -c`, one line in `--args`) is the plan #281 script with this block appended before `compositor-tests-done`:
```text
for U in 077 022 000 277; do ( umask $U; echo "umask-run $U"; node scripts/pg17/diag-sandbox-fs.js | tr -d '\n '; echo " fs-exit $?"; node --test test/sandbox-fs-umask.test.js test/ffmpeg-hybrid-compositor.test.js 2>&1 | grep -E "^(ok|not ok|# (tests|pass|fail|skipped))" ); done
```
The `gcloud run jobs create/execute/logging read/delete` commands are exactly those in section 3 of `docs/launch/BG_CLOUD_RUN_SANDBOX_DIAGNOSTIC_PLAN.md` (`--set-env-vars=VIDEO_INSPECTION_ISOLATION=bubblewrap`, `--tasks=1 --parallelism=1 --max-retries=0 --task-timeout=180s`, 1 vCPU / 1 GiB, one job per `gen2` / `gen1`); nothing is added to them except the longer `--args` string. If the longer script risks the 180 s timeout, raise `--task-timeout` to `300s` in the approval (still inside the ceiling below).

### 5A.4 Acceptance criteria for 5A
- Pass: in at least one execution environment, 5A.1 `uid_inside 65534` and both writes `ok`, negative control denied (or skipped as non-root), and 5A.2 identical modes and `ok` writes under all four umasks, exit 0 each time.
- A failed write on the `0700` directory is a **finding**, not something to fix on the spot: record `id`, `stat`, `umask` and the exit code; the options (service writes `0777` fingerprint dir, or chowns, or a different mapping) are a separate decision and no code is changed during the diagnostic.
- `unavailable`/exit 2 on both environments is a valid result (hosted media stays unavailable by design).

### 5A.5 Ceiling and cleanup for 5A
Ceiling is unchanged and shared: USD 0.50 for the job executions and USD 2.00 including the image build (section 4). The added steps add an estimated 10 to 60 s of 1 vCPU per execution (expected order of fractions of a cent, unverified list rates). No new execution is allowed; if the 5A steps need a rerun that exceeds the ceiling, stop and ask. Cleanup is section 6 unchanged; the script already removes its own temp directory, and nothing persists outside the container.

## 6. Cleanup and rollback
Capture logs; delete both jobs; read-only verify `gcloud run jobs list` shows no `bg-sandbox-diag-*` and `gcloud run services list` is unchanged; remove or disable the service account and revoke temporary operator permissions; keep digest + SHA in the evidence record.

## 7. Related, separate packets (each needs its own approval; none requested)
A-02 paid generation acceptance; A-03 migrations (`20261204090000_create_creative_quality_records.sql`, `20261205090000_extend_customer_media_intakes.sql`, `20261206090000_add_media_asset_internal_release_path.sql` and any later lane drafts: the full chain was rehearsed on a disposable local PostgreSQL 17 by `npm run migrations:rehearse:pg17` and in the hosted CI job `PostgreSQL 17 migration rehearsal`; see `docs/engineering/acceleration/PG17_REHEARSAL.md` for exactly which files and heads each result covers and the open findings); A-04 any merge to main; A-05 hosted activation; A-06 live Stripe/publication.

## 8. Decision requested (founder)
Approve, amend or decline A-01 as written. Declining leaves hosted media UNAVAILABLE by design; the source package is unaffected.
