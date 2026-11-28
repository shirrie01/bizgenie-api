# BG-RELEASE08 A0 — OCI delta assurance, controlled resume and A1/A2 reconciliation (28 Nov 2026)

STATUS: **EXECUTION HOLD.** Nothing here is run or approved. This is Claude's internal engineering assurance, **not independent review**, and it issues no approval record. It lives on the A1/A2 branch (#273) so the accepted A0 candidate (#270 head `d3383394eba9561173eed16866272906352f1916`) is not modified.

## 1. Which commands resolve registry digests, and which can mutate cloud

(The #191 correction report, comment 7244527367, first said preflight resolves images; that was corrected in place: it does **not**.)

| Command | Registry resolution (`a0-oci.sh`) | Cloud mutation |
|---|---|---|
| `a0-founder-run.sh preflight` | No | **None** (`diagnose-bridge` + `check-templates`: gcloud describe only) |
| `a0-deploy.sh check-templates`, `diagnose-bridge` | No | None |
| `a0-founder-run.sh run`, step 0 (`gcloud artifacts docker images describe` + `oci_resolve` for both refs) | **Yes** | None (read-only) |
| `a0-deploy.sh api` (`run` step 1) | Yes | **`gcloud run deploy --no-traffic --tag` only if tag `a0-dfd49116` is free.** With the tag on a verified revision it ADOPTS and deploys nothing |
| `a0-prepare.sh` (`run` step 2) | Yes (both refs) | None on cloud; writes private mode-600 files |
| `a0-deploy.sh bridge` (`run` step 3) | Yes | **`gcloud run deploy` of the bridge, tagged, `--no-traffic`** (replaces plain env from the validated file) |
| `a0-smoke.sh` (`run` step 4) | No (reads recorded state) | None on cloud; one authenticated GET to the tagged bridge URL with the founder's token |
| `a0-founder-run.sh shift` / `a0-deploy.sh shift-bridge` | Yes (re-resolves `BRIDGE_REF`) | **Bridge traffic shift only**, after typed revision confirmation |
| `a0-founder-run.sh rollback` | No | Bridge traffic back to `step7-c023184c` |

`run` is one monolithic command: after EV_TAG / EV_SCOPE / EV_ROLLBACK are pasted it continues through prepare, the no-traffic bridge deploy and smoke to CHECKPOINT 1 without another pause. The traffic shift is always a separate command.

## 2. Bounded OCI delta assurance — `d0d3463c` → `d3383394` (internal, not independent)

Reviewed: 12 files (`a0-oci.sh` new; deploy, prepare, smoke, run.main, bundle builder, generated runner; two fixtures; test file; doc; `.gitignore`).

**Verdict: PASS** (internal engineering assurance), with the residual risks below. No regression found in accepted work.

| Item | Result |
|---|---|
| Parent/child digest binding | Parent is the approved ref digest; runtime digest = hash-verified linux/amd64 child; every comparison against the revision uses exact equality with the runtime digest. A revision reporting the index digest, attestation digest or any other digest is refused (tested) |
| Byte-level hashing | `sha256sum` of the exact response bytes must equal the requested digest for parent and child (an extra byte or whitespace is refused; tested) |
| Unique linux/amd64 | Exactly one `os=linux, architecture=amd64`, no variant; zero, two, variant-only, windows, arm64-only are refused |
| Attestation descriptors | `unknown/unknown` entries are ignored if well formed; a malformed entry anywhere refuses the whole index |
| Malformed / unrelated / duplicate / nested / ambiguous | 21 malformed-index variants, nested-index child, non-image child, bad schema or media type, empty or oversized lists and duplicate digests are refused before any deploy or adoption (tested) |
| Auth / redirect / token | Token from `gcloud auth print-access-token` goes through curl's stdin config only (never argv), only to `europe-west1-docker.pkg.dev` over https; `curl -q` first, `--proto =https`, `--max-redirs 0`; 307/401/403/500 refuse; the token is never in output, argv, state or logs (tested, including the fresh-deploy path) |
| Adoption without redeploy | Index world: the existing tagged revision is adopted ("RESUMING … (no deploy)") with no `run deploy` call; a bad index with a free tag never reaches `run deploy` (tested) |
| Parent + runtime evidence | `apiParentDigest` / `bridgeParentDigest` in state; `parentDigest` / `apiParentDigest` in smoke evidence; the shift re-resolves `BRIDGE_REF` and requires both; a mismatched parent refuses the shift |
| Rollback, traffic isolation, environment, authentication, approvals | Rollback digests are still exact equality (`step7-c023184c`, `00029-wtc`); traffic, environment, authentication, destination and approval code is unchanged in the delta; the 78 prior tests plus 11 new pass |
| Runner | Rebuild is byte-identical; sha256 `c4091c64cc1c14bce0c878fc6ddf0944a5635b1b8bc9bb474aa7b9a19f1e7147` |
| Accidental artefacts | No `node_modules`, symlinks or dependency artefacts in the tree (`git ls-tree`: 0). One accidental symlink was committed and removed in `d3383394` |

Evidence: `test/release08-a0-scripts.test.js` **89/89** (the earlier report said 88; the 89th is the prepare test added after that count); 7/7 preserved independent assertions; 3 adversarial probes (fresh-deploy refusal; redirect and HTTP-error refusal with token confidentiality; token, host and flags on every registry request); full suite 1337 (1335 pass, 2 skipped, 0 fail); hosted CI run 46180612158 success on the exact head.

**Residual risks (none blocking):**
1. Production manifests were not replayed byte for byte (fixtures are synthetic but structurally equivalent; no registry access from here). The first live proof is the `run` step 0 output.
2. A single-image manifest's platform is not verified (it would need the config blob); only an index selects linux/amd64. If `BRIDGE_REF` is a single manifest of another architecture, Cloud Run would fail to start it but the resolver would not catch it.
3. API adoption verifies digest, Ready, tag and 0% traffic, not that the adopted revision's environment equals the serving template (pre-existing, accepted behaviour). Section 3.1 includes a read-only, names-only comparison to cover this before adoption.
4. Blocker B6 in `BG_RELEASE08_A0_BRIDGE_RECONCILIATION.md` ("do not rerun `run` after an API deploy") predates the adoption path and is stale for the tag-adoption case; the new path is tested.
5. Operator-supplied live evidence (#191 7244126240, 7244136713) was not independently verified.

**Independent review / founder decision.** Independent delta acceptance of `d3383394` is still outstanding (the historical Codex ACCEPT applies only to `d49a5917`; Codex is unavailable on the founder's plan). If independent review stays unavailable the founder must record an explicit exact-head risk acceptance, for example: *"I accept internal engineering assurance only for API #270 head `d3383394eba9561173eed16866272906352f1916` and runner sha256 `c4091c64cc1c14bce0c878fc6ddf0944a5635b1b8bc9bb474aa7b9a19f1e7147`, in place of independent review, for A0 execution; all other gates remain in force."* This is draft wording only; the founder, not Claude, records it. The acceptance for `d0d3463c` does not transfer.

## 3. Cloud Shell sequence (copy and paste; nothing here has been run)

The repository is public, so the exact commit can be fetched without credentials.

### 3.0 Fetch and verify the exact runner (read-only)

```bash
mkdir -p ~/a0 && cd ~/a0
curl -fsSL -o a0-founder-run.sh https://raw.githubusercontent.com/shirrie01/bizgenie-api/d3383394eba9561173eed16866272906352f1916/scripts/release08/a0-founder-run.sh
echo "c4091c64cc1c14bce0c878fc6ddf0944a5635b1b8bc9bb474aa7b9a19f1e7147  a0-founder-run.sh" | sha256sum -c -
```

It must print `a0-founder-run.sh: OK`. Anything else: STOP.

### 3.1 READ-ONLY diagnostics (no mutation)

Resolve both approved images with the verified resolver extracted from the verified runner:

```bash
cd ~/a0
sed -n '/^cat > "\$BG_A0_DIR\/a0-oci.sh" <<.BG_EMBED_END_a0_oci_sh.$/,/^BG_EMBED_END_a0_oci_sh$/p' a0-founder-run.sh | sed '1d;$d' > a0-oci.sh
. ./a0-oci.sh
R=europe-west1-docker.pkg.dev/bizgenie-backend/cloud-run-source-deploy
oci_resolve "$R/bizgenie-api@sha256:af4814e7eaef97a8f46925c6738492f8649ee14038d8e9705dbb72e03604d952"
oci_resolve "$R/bizgenie-studio-bridge@sha256:5cfdc9a2c4ba86676a1d1f365f3edc493cf039ea7829265e80f4a5a679b1667f"
```

Expected API line: `sha256:af4814e7… sha256:0e63cbcfda354db60367cc4c3044ea38b1c9f69e42b1c8395acebb5891c0713a`. The bridge line shows parent and runtime (equal if it is a single image). A `STOP:` line means do not continue.

API service, tag, traffic isolation and revision state:

```bash
P=bizgenie-backend; RG=europe-west1
gcloud run services describe bizgenie-api-staging --project=$P --region=$RG --format=json | jq '{serving:[.status.traffic[]|select((.percent//0)>0)|{revisionName,percent}], tags:[.status.traffic[]|select(.tag)|{revisionName,tag,percent:(.percent//0)}]}'
gcloud run revisions describe bizgenie-api-staging-00035-juq --project=$P --region=$RG --format=json | jq '{ready:[.status.conditions[]|select(.type=="Ready")|.status], imageDigest:.status.imageDigest, containers:[.status.containerStatuses[]?|.imageDigest]}'
```

Expect: serving is `bizgenie-api-staging-00029-wtc` at 100% only; exactly one tag `a0-dfd49116`, on `00035-juq` at 0; Ready `["True"]`; digests equal `…@sha256:0e63cbcf…713a`. Anything else: STOP.

Names-only environment comparison (00029 serving vs 00035). Differences must be limited to the two reviewed API template differences covered by EV_RECONCILIATION (#191 comment 7189924572). No values or secrets are printed:

```bash
cat > /tmp/envdiff.jq <<'JQ'
def m: [.spec.containers[0].env[]? | {key: .name, value: (if .valueFrom then {ref: .valueFrom} else {v: .value} end)}] | from_entries;
($a | m) as $x | ($b | m) as $y
| {only_in_serving: ($x | keys - ($y | keys)), only_in_new: ($y | keys - ($x | keys)), value_differs: [($x | keys[]) as $k | select($y | has($k)) | select($x[$k] != $y[$k]) | $k]}
JQ
A=$(gcloud run revisions describe bizgenie-api-staging-00029-wtc --project=$P --region=$RG --format=json)
B=$(gcloud run revisions describe bizgenie-api-staging-00035-juq --project=$P --region=$RG --format=json)
jq -n --argjson a "$A" --argjson b "$B" -f /tmp/envdiff.jq
```

Report the three lists (names only) in #191. Empty lists, or only the reviewed differences, are acceptable.

Runner preflight (read-only; it does not resolve images):

```bash
cd ~/a0 && bash a0-founder-run.sh preflight
```

Paste EV_RECONCILIATION `https://github.com/shirrie01/bizgenie-api/issues/191#issuecomment-7189924572` and EV_BRIDGE_RECONCILIATION `https://github.com/shirrie01/bizgenie-api/issues/191#issuecomment-7242973277` when asked, and post the output in #191.

### 3.2 STOP — gate before any mutation-capable command

Do not continue until ALL of these are recorded in #191: independent delta acceptance **or** the founder's exact-head risk acceptance (section 2); the section 3.1 outputs accepted; D1/D2/D6; distinct EV_SCOPE and EV_ROLLBACK comments; and the EV_TAG readback text prepared. Precondition: 3.1 showed tag `a0-dfd49116` on `00035-juq`. Otherwise `run` would deploy the API.

### 3.3 MUTATION-CAPABLE: `run` (adopts the API revision; creates a tagged NO-TRAFFIC bridge revision; never shifts traffic)

```bash
cd ~/a0 && bash a0-founder-run.sh run
```

Order: template check; step 0 resolves both images (read-only); the API step **adopts `00035-juq` without redeploying** and records the parent and runtime digests; it prints the readback to post in #191 and **prompts for EV_TAG, EV_SCOPE and EV_ROLLBACK**. This is the pause: if EV_TAG is not yet accepted, press Ctrl-C at that prompt (nothing further has run; rerunning adopts again). After all three are pasted it proceeds without another pause: private manifest (hidden prompts), bridge no-traffic tagged deploy, authenticated smoke (hidden token prompt), then CHECKPOINT 1 with traffic NOT shifted. Post the PASS lines and revision names (no values) in #191.

### 3.4 Separately authorised, MUTATION: typed bridge traffic shift

Only after the CHECKPOINT 1 output is accepted in #191 and the founder separately authorises the shift:

```bash
cd ~/a0 && bash a0-founder-run.sh shift
```

Type the bridge revision name when prompted. If anything looks wrong: `bash a0-founder-run.sh rollback`. The founder workspace-creation checkpoint (P1–P4) then applies; the scripts do nothing further.

## 4. A1/A2 (#273) reconciliation plan against #270 `d3383394`

Trial merge in a throwaway worktree (not committed): the textual merge is clean (`.gitignore` both add `node_modules`; no conflicts). After regenerating the profile bundle 10 of the 12 #273 tests pass; the 2 failures are the expected ones described in item 3. The generators (`derive-profile-smoke.py` single-match assertions and `build-profile-bundle.sh` library extraction) still hold.

| # | Required change | File(s) | Why |
|---|---|---|---|
| 1 | Merge or rebase #273 onto `d3383394` (after founder or independent acceptance of that head) | branch | stack on the corrected A0 |
| 2 | Regenerate `a0-lib.sh`, `profile-smoke.sh`, `profile-founder-run.sh` | generated | the library now sources `a0-oci.sh` (`resolve_ref`); smoke evidence adds parent digests |
| 3 | `profile-deploy.sh`: resolve `BRIDGE_REF` with `resolve_ref` for the deploy and compare the revision with the runtime digest; write `bridgeParentDigest` and carry `apiParentDigest` from the A0 state; the shift re-resolves and checks parent and runtime; the evidence check adds `.parentDigest` / `.apiParentDigest` | `profile-deploy.sh` | consistent digest semantics; profile smoke now requires those state fields |
| 4 | `build-profile-bundle.sh` embeds `a0-oci.sh` beside `a0-lib.sh`; `profile-run.main.sh` resolves both references in its first read-only step | bundle builder, main | `a0-lib.sh` sources `a0-oci.sh` from its own directory |
| 5 | Tests: content-addressed manifest fixtures (as in #270); `curl-profile-stub.sh` serves `$STUB_DIR/oci/<hex>`; add index parent/child cases for A1 and A2 deploy and shift | tests, fixtures | the existing profile tests use fabricated digests; the shared gcloud stub gains `auth print-access-token` through the merge |

Dependency map: A0 shift accepted → A1 prepare/run → A1 founder checkpoint → A2. #273 inherits only A0 library behaviour and adds no A0 mutation path. WEB #97 is unchanged: `apiCompatibility.js` stays **empty** until the real tagged API revision `00035-juq` (and its source SHA) is verified live and recorded with real #191 evidence in a separate reviewed change; no identity or approval is invented here. Analytics and GA4 work is outside A0 scope and untouched.

### 4.1 Reconciliation status (prepared locally on branch `bg-a1a2-reconcile`, NOT pushed)

All five items are implemented against `d3383394`: merge; regenerated `a0-lib.sh` / `profile-smoke.sh` / `profile-founder-run.sh`; `profile-deploy.sh` resolves `BRIDGE_REF` (parent + runtime), records `bridgeParentDigest` and `apiParentDigest` (refusing an A0 state without a valid approved API parent), re-resolves at shift and requires parent+runtime evidence; the profile bundle embeds `a0-oci.sh` and `run` resolves the bridge image read-only first; content-addressed fixtures, registry support in `curl-profile-stub.sh`, and 2 new OCI tests (A1 and A2: index bridge, bridge reporting the index digest, bad/missing index, missing A0 parent, evidence parent mismatch, re-resolving shift). Results: profile deploy 10/10, release08 trio 103/103, full suite 1351 (1349 pass, 2 skipped, 0 fail).

CI flake (`self-review: bridge environment exception…`, run 46186752841): not reproduced in 1 full run and 2 concurrent runs of the release08 files. The failing key (`BG_BRIDGE_FOUNDER_AUTH_USER_ID`) is alphabetically late in the required list, so every earlier name was present: the signature of a truncated or partially read env file, not of a logic change. No script writes that file in the test world and each world has its own temporary HOME. Unresolved; recapture the full log if it recurs.
