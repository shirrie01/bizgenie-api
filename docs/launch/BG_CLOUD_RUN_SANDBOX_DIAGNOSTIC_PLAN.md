# Cloud Run hardened-sandbox diagnostic — PREPARED, NOT AUTHORISED, NOT EXECUTED (2 Dec 2026)

Purpose: measure, on the real Cloud Run execution environment, whether the hardened (bubblewrap) isolation required by the media inspector and the hybrid compositor can be established, and if not, exactly which step fails. **No unsandboxed fallback is introduced or tested.** One isolated, non-serving Cloud Run **Job** (no URL, no ingress, no traffic, no database, no secrets) running synthetic media generated inside the container. Everything below is a specification; provisioning requires a separate founder approval covering: the image build, the dedicated identity, and the job. A0/A1 locked, A2 HOLD.

## 1. Fixed parameters
| Item | Value |
|---|---|
| Project / region | `bizgenie-backend` / `europe-west1` (same as the staging services; no other region) |
| Workload type | Cloud Run **Job** (not a Service): no endpoint, no ingress, no traffic split, nothing to shift |
| Name | `bg-sandbox-diag-<yyyymmdd>-gen2` and `bg-sandbox-diag-<yyyymmdd>-gen1` (two jobs, run one after the other, so both execution environments are measured) |
| Image | `europe-west1-docker.pkg.dev/bizgenie-backend/cloud-run-source-deploy/bizgenie-api@sha256:<DIGEST>` — **the digest does not exist yet**: the image must contain the corrected sandbox code (PR #282), the probe (PR #281) and the compositor tests (PR #275/#279), none of which is on `main`, so no existing image can run this. The digest is produced by an approved build from a named commit and recorded **before** job creation. Rules: digest reference only (never a tag); the operator verifies the digest equals the build output; the build commit SHA, `ffmpeg` 7:5.1.9-0+deb12u1 and `bubblewrap` 0.8.0-2+deb12u1 (from the pinned toolchain file) are recorded with it |
| Execution identity | a **new dedicated service account with no roles** (`bg-sandbox-diag@bizgenie-backend.iam.gserviceaccount.com`); creating it is an IAM change and needs approval. Do **not** reuse the runtime account (`bizgenie-staging-runtime`), which has database/storage reach |
| Permissions required | for the job identity: none (the container reads no secret, database or bucket; it writes only to stdout). For the Cloud Run service agent: the existing Artifact Registry read it already has. For the operator who runs the commands: permission to create/run/delete Cloud Run jobs and read their logs, plus `iam.serviceAccounts.actAs` on the dedicated account |
| Resources | 1 vCPU, 1 GiB memory (ffmpeg encodes one 4 s 720x1280 clip), 1 task, parallelism 1 |
| Timeout / retries | task timeout 180 s; **max retries 0**; no re-execution on failure |
| Network | default egress; no VPC connector; the sandbox itself unshares the network namespace; the job needs no outbound access |
| Secrets / environment | none; only `VIDEO_INSPECTION_ISOLATION=bubblewrap` (explicit), no `local` mode anywhere |
| Maximum estimated spend | Cloud Run job compute for 1 vCPU and 1 GiB over at most 180 s per execution, two executions: order of USD 0.01 even at unverified list rates of about USD 0.000018 per vCPU-second and USD 0.000002 per GiB-second (**unverified**); Artifact Registry storage and Cloud Build for the image are separate and small. **Hard ceiling to state in the approval: USD 0.50 for the job executions, USD 2.00 including the image build**; no paid generation, no provider call |
| Data | synthetic only: ffmpeg `testsrc2` clips created inside the container; no customer, Fonzo or benchmark media; nothing uploaded or downloaded |

## 2. What the container runs (stdout only; all steps informational so one failure does not hide the next)
```text
sh -c 'node scripts/staging/sandbox-capability-probe.js; echo "probe-exit $?";
       node scripts/staging/toolchain-selftest.js; echo "selftest-exit $?";
       node --test test/ffmpeg-hybrid-compositor.test.js 2>&1 | grep -E "^(ok|not ok|# (tests|pass|fail|skipped))"; echo "compositor-tests-done"'
```
The probe prints a ladder of bubblewrap configurations ending with the exact production option set, then the real tools inside it (including the `/etc/alternatives` bind), with only fixed bubblewrap messages. The self-test exercises the real hardened inspector and decoder. The compositor tests include the bubblewrap-mode composition and the separate hardened output verification (#275), which are **not skipped** only if the sandbox works.

## 3. Exact commands (to be reviewed with `gcloud run jobs create --help` first; flags unverified offline; nothing here has been run)
```bash
PROJECT=bizgenie-backend; REGION=europe-west1; SA=bg-sandbox-diag@bizgenie-backend.iam.gserviceaccount.com
IMAGE=europe-west1-docker.pkg.dev/bizgenie-backend/cloud-run-source-deploy/bizgenie-api@sha256:<DIGEST>   # must be a digest
for ENV in gen2 gen1; do
  JOB=bg-sandbox-diag-$(date -u +%Y%m%d)-$ENV
  gcloud run jobs create "$JOB" --project=$PROJECT --region=$REGION --image="$IMAGE" --service-account="$SA" \
    --tasks=1 --parallelism=1 --max-retries=0 --task-timeout=180s --cpu=1 --memory=1Gi --execution-environment=$ENV \
    --set-env-vars=VIDEO_INSPECTION_ISOLATION=bubblewrap --command=sh --args="-c,<the script above on one line>"
  gcloud run jobs execute "$JOB" --project=$PROJECT --region=$REGION --wait
  gcloud logging read "resource.type=cloud_run_job AND resource.labels.job_name=$JOB" --project=$PROJECT --limit=200 --format='value(textPayload)' > "diag-$ENV.log"
done
```
## 4. Acceptance criteria
- Both executions complete (success or the exact failure is captured); exit status recorded; **no retry occurred** (execution count equals task count).
- Per environment: the probe JSON reports `first_failing_step` and `production_set_works`; the self-test exit code is **0** (hardened works) or **2** (refused, fail closed); the compositor tests report whether the bubblewrap-mode tests ran or were skipped.
- **Pass for hosted media acceptance:** self-test exit 0, probe `production_set_works: true` with all tool steps OK, and the two bubblewrap-mode compositor tests executed and passed, on at least one execution environment, with the exact digest and commit recorded.
- **Fail (valid outcome):** record the first failing step and message; the decision on a different runtime is separate. **No fallback to local isolation is accepted** and none is configured.
- Logs contain no secrets or customer data (none exist in the container); the job has no URL.

## 5. Cleanup and rollback
1. Capture the logs (above), then `gcloud run jobs delete "$JOB" --project=$PROJECT --region=$REGION --quiet` for both jobs.
2. Verify read-only: `gcloud run jobs list --project=$PROJECT --region=$REGION` shows no `bg-sandbox-diag-*`; `gcloud run services list` is unchanged; no traffic or revision was touched.
3. Remove the dedicated service account (or disable it) and revoke the operator's temporary permissions; verify with a read-only IAM readback that no binding remains.
4. Keep the image digest and commit SHA in the evidence record; delete the image only if the founder instructs.
5. Rollback is deletion: nothing serves traffic, nothing was changed in any existing service.
## 6. Approvals needed (none given)
(a) build of the named commit into the registry and recording of its digest; (b) creation of the dedicated identity (IAM change); (c) creation and execution of the two jobs within the stated ceiling; (d) permission to read the job logs. Each is separate and none is implied by this document.
