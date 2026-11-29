# BG-RELEASE08 A1 — activation runbook for the existing Fonzo workspace (29 Nov 2026)

STATUS: **PREPARED, NOT EXECUTED.** Founder approved A1 *preparation* only (#191 comment 7257384683). Activation needs a separate founder approval. Nothing in this document is run, merged or approved by itself. Engineering assurance for the A1 runner is internal (not independent review).

## 1. Starting state (accepted A0, #191 comment 7257364613 — not reopened)

| Item | Value |
|---|---|
| API #270 accepted head / source | `d3383394eba9561173eed16866272906352f1916` / `dfd49116a0fe6bde11dbc25ca4599a03b8046999` |
| API | `00029-wtc` serves 100%; tagged `00035-juq` (`a0-dfd49116`) at 0%; **A1 never touches the API service** |
| Bridge | `00006-def` serves 100% (A0 profile, the A1 rollback target); `step7-c023184c` retained at 0% |
| Identity-return route | The A0 bridge forwards to the **tagged** API URL `https://a0-dfd49116---<API host>` pinned to revision `00035-juq` (`BG_BRIDGE_TARGET_URL`, `BG_BRIDGE_REVISION`). A1 keeps this route unchanged: the profile builder copies those settings from the serving A0 revision and the template check refuses drift. Earlier text that assumes any other route is superseded by the live A0 state |
| Fonzo workspace | created with `fonzo.workspace.v1`; fingerprints tenant `7129d2ba`, project `1e34d928`, brand `b65f0d4f`; Fairway project `b321c195`, brand `01e15c41`, founder `d5a6f5ec` |
| Credits | 100 available, 0 reserved, 0 spent. No paid generation |

## 2. What A1 enables (bridge only; everything else stays closed)

Opens: founder onboarding (Brand Brain), founder recommendations, founder campaign root — pinned to the Fonzo tuple, owner-tenant auth user and ONE campaign body hash. Stays closed (asserted by the builder, the env validator and the smoke): generic writes, workspace bootstrap, additional workspace, draft workflow, copy editing, asset intake, social connections and dispatch, video, generation confirmation, Stripe. The builder refuses a profile in which any of those appear or in which the Fonzo project/brand equals Fairway.

## 3. Operator sequence

All commands run in Cloud Shell. `A1_COMMIT` and `A1_RUNNER_SHA` are the values published in the engineering report on #191 (the commit cannot contain its own hash); verify them before use.

### 3.0 Fetch and verify the runner (read-only)
```bash
mkdir -p ~/a1 && cd ~/a1
curl -fsSL -o profile-founder-run.sh "https://raw.githubusercontent.com/shirrie01/bizgenie-api/${A1_COMMIT}/scripts/release08/profile-founder-run.sh"
echo "${A1_RUNNER_SHA}  profile-founder-run.sh" | sha256sum -c -
```
Must print `profile-founder-run.sh: OK`; anything else: STOP.

### 3.1 Read-only preflight (no mutation, no registry write, no file written except the log)
```bash
P=bizgenie-backend; RG=europe-west1
jq -c '{bridgeRevision,bridgeDigest,apiRevision,apiDigest,apiParentDigest,evTag}' ~/.bg-private/a0-state.json
gcloud run services describe bizgenie-studio-bridge-staging --project=$P --region=$RG --format=json | jq -c '{serving:[.status.traffic[]|select((.percent//0)>0)|{revisionName,percent}],tags:[.status.traffic[]|select(.tag)|{revisionName,tag}]}'
gcloud run services describe bizgenie-api-staging --project=$P --region=$RG --format=json | jq -c '{serving:[.status.traffic[]|select((.percent//0)>0)|{revisionName,percent}],tags:[.status.traffic[]|select(.tag)|{revisionName,tag}]}'
cd ~/a1 && bash profile-founder-run.sh A1 preflight
```
Expect: state `bridgeRevision` = `bizgenie-studio-bridge-staging-00006-def`; bridge serving `00006-def` 100% only; API serving `00029-wtc` 100% only with tag `a0-dfd49116` on `00035-juq`; preflight ends `TEMPLATE CHECK: PASS`. Any difference: STOP and report.

### 3.2 Approval records required (none exists yet; nothing may be invented or reused from A0)
New, distinct #191 comments recorded by the founder/ChatGPT, then supplied to the runner:
1. `EV_PROFILE_APPROVAL` — founder approval of A1 activation (onboarding, recommendations, campaign root; the exact campaign text and its hash8 from 3.3).
2. `EV_PROFILE_SCOPE` — independent readback of the Fonzo scope fingerprints (hash8 only).
3. `EV_PROFILE_ROLLBACK` — rollback readback: previous-stage revision `00006-def` and its recorded runtime digest.
Existing accepted evidence reused where the prompt says so (the operator supplies the URLs; the runner only validates their form): E1 build/provenance, R1-02 database pool, R1-02a Auth provisioner, R2 campaign binding, R2 campaign repository. The A0 `EV_TAG` is read from the A0 state. The runner refuses any reuse of the A0 comments or a duplicate.

### 3.3 Prepare — Fonzo scope validation and campaign body (local files only; nothing deployed)
```bash
cd ~/a1 && bash profile-founder-run.sh A1 prepare
```
Hidden prompts: Fonzo tenant, project and brand ids. They must hash to exactly `7129d2ba` / `1e34d928` / `b65f0d4f` or the runner stops before writing anything; the builder additionally requires the tenant to equal the owner tenant and the project/brand to differ from Fairway. Then the campaign name, goal and timezone. **The campaign body is pinned**: the bridge accepts only a campaign-create request whose canonical body (Fonzo ids, `name`, `goal`, `display_timezone`, `idempotency_key` = `bg-r2-founder-campaign-v1`) hashes to the pinned value, so the founder must later enter exactly this name, goal and timezone in Studio. The runner prints only the 8-character body hash (`bodyH8`); record the exact text and `bodyH8` with the approval. Optional independent check of the full hash: write the same body JSON to a private file and run `node scripts/staging/hash-founder-campaign-body.js <file>` from the repository at `dfd49116` (emits the digest only). Outputs: mode-600 `~/.bg-private/a1-bridge-env.yaml`, `a1-manifest.json`, `a1-state.json`. The accepted offline validator `validate-founder-campaign-release.js` runs inside this step; a refusal prints a reason without values.

### 3.4 Tagged no-traffic deployment and authenticated smoke (mutation-capable; separately approved)
```bash
cd ~/a1 && bash profile-founder-run.sh A1 run
```
Prompts for the three new evidence URLs, resolves the approved bridge image read-only (parent and runtime digest), checks the template, deploys a tagged **no-traffic** bridge revision `a1-dfd49116` with exactly the validated env file (replaced, not inherited), and runs the profile smoke. The smoke asserts: preflight 204, foreign origin 403, no token 401, uploads/additional-workspace/generation closed 403, unpinned campaign-draft path closed 403 (A1), bootstrap admitted to authentication only for the pinned founder identity (unauthenticated 401: founder onboarding legitimately moves this route from 403 to 401; other identities stay 403 and the API makes it a no-op for a founder with existing workspaces — proven by `test/studio-bridge-a1-route-gates.test.js`), recommendations and campaign-root permissions ACTIVE (401 without a token), the authenticated `GET /customer/workspace` 200 on the tagged URL carrying the Fonzo project fingerprint, and the canonical destination checks. Stops at CHECKPOINT with traffic unshifted. The token prompt validates JWT shape before any request. If the authenticated read fails, run the reviewed read-only auth diagnostic (#191) before any retry; do not shift.

### 3.4a Smoke-only continuation against an existing deployed A1 revision (no deployment, no template check)
Use after a smoke failure that was corrected in the runner, or to repeat the smoke. It requires the A1 state written by the bridge step and re-verifies destination, runtime digest, traffic, Fonzo scope and the tag before the token prompt; evidence is written only if every check passes. The token is shape-checked (three base64url parts, JSON header with `alg`, JSON payload) before it is placed in any curl configuration; otherwise it stops with fixed reasons and sends nothing.
```bash
cd ~/a1 && bash profile-founder-run.sh A1 smoke
```

### 3.5 Traffic shift (separate founder approval; typed confirmation)
```bash
cd ~/a1 && bash profile-founder-run.sh A1 shift
```
Type the new bridge revision name. Re-verifies revision, runtime and parent digests, profile evidence, fresh smoke evidence, six closed and three open flags on the live revision, and the review reference, then moves bridge traffic only. A failed or unverifiable shift is rolled back automatically with an exact readback (INDETERMINATE lock otherwise).

### 3.6 Rollback to the accepted A0 bridge `00006-def`
```bash
cd ~/a1 && bash profile-founder-run.sh A1 rollback
```
Restores `00006-def` to 100% with an exact baseline readback after verifying its recorded runtime digest. Never deletes revisions or moves tags.

### 3.7 Founder checkpoint (after the shift)
Studio: save the Fonzo Brand Brain, request one recommendation, create ONE campaign using exactly the approved text. Record the campaign id for A2. Fairway data and receipts are never written by A1; second-identity isolation remains mandatory before public admission and is not done here.

## 4. Gates and dependencies

| Gate | Needed before |
|---|---|
| Founder activation approval + 3 new evidence comments (3.2) | 3.3/3.4 |
| ChatGPT review of this runner (internal assurance only) | 3.4 |
| Separate founder shift approval | 3.5 |
| **WEB (genuine, narrow):** campaign creation and content-plan controls in Studio are hidden until `apiCompatibility.js` has a reviewed entry for API `dfd49116…` / `00035-juq` listing capabilities `founderCampaignRoot` + `contentPlan` **and** bridge evidence for them (WEB #97 `stage=a1`). Real bridge evidence exists only after 3.5, so the order is: shift → record evidence in #191 → reviewed manifest change → manifest-gated WEB build and deployment (needs WEB #95/#97 merge approvals) | Studio campaign creation (3.7) |
| Not blocked by WEB | The bridge activation itself (3.0–3.6); Brand Brain and recommendation requests do not appear in the WEB feature-gate list (`featureGate.js` FEATURES), so they are not manifest-gated by this mechanism (whether the currently deployed Studio build exposes them is a WEB deployment question, not verified here) |

The staging manifest stays EMPTY until that real evidence exists; no identity or approval is assumed.

## 5. Estimated operator time
3.0–3.1 about 10 minutes; 3.2 (comments) about 15 minutes of founder/ChatGPT time; 3.3 about 10; 3.4 about 15 (deploy and smoke); 3.5 about 5; 3.7 about 15 once WEB is ready. Roughly 60–75 minutes of hands-on time, excluding WEB review and merges.
