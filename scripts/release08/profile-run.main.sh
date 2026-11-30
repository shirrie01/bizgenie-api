# ---- BG-RELEASE08 A1/A2 consolidated founder run (Cloud Shell). Usage: profile-founder-run.sh A1|A2 preflight | prepare | run | shift | rollback
# Reuses the A0 mechanics. NOTHING here changes the API service, the database, secrets or IAM; it only builds a private profile and stages a tagged NO-TRAFFIC bridge revision, smoke-tests it, and (after typed
# confirmation) shifts bridge traffic, with verified rollback. Images are the accepted E1 references. Stops at every approval boundary.
set -euo pipefail
export BRIDGE_REF='europe-west1-docker.pkg.dev/bizgenie-backend/cloud-run-source-deploy/bizgenie-studio-bridge@sha256:5cfdc9a2c4ba86676a1d1f365f3edc493cf039ea7829265e80f4a5a679b1667f'
API_SHA=dfd49116a0fe6bde11dbc25ca4599a03b8046999; P=bizgenie-backend; R=europe-west1; BRIDGE_SVC=bizgenie-studio-bridge-staging
PROFILE=${1:-}; CMD=${2:-run}; case "$PROFILE" in A1) LC=a1; PREV=a0;; A2) LC=a2; PREV=a1;; *) echo "STOP: usage: profile-founder-run.sh A1|A2 preflight|prepare|run|smoke|campaign-check|campaign-create|campaign-archive-marker|shift|rollback" >&2; exit 1;; esac
PRIV="$HOME/.bg-private"; say() { printf '\n######## %s\n' "$*"; }; die() { echo "STOP: $*" >&2; exit 1; }
for t in gcloud jq curl node sha256sum; do command -v "$t" >/dev/null 2>&1 || die "missing tool: $t"; done
[ -n "$(gcloud auth list --filter=status:ACTIVE --format='value(account)' 2>/dev/null | head -1)" ] || die "no active gcloud account"
DEPLOY=(bash "$BG_A0_DIR/profile-deploy.sh" "$PROFILE"); export BG_LIB="$BG_A0_DIR/a0-lib.sh"
ask() { local v; read -rs -p "$1 (hidden): " v; echo >&2; printf %s "$v"; }; askv() { local v; read -r -p "$1: " v; printf %s "$v"; }
h8() { printf %s "$1" | sha256sum | cut -c1-8; }
case "$CMD" in
 preflight)
  say "$PROFILE read-only: the previous stage must be serving, with the bridge template equal to it (changes nothing)"
  "${DEPLOY[@]}" check-templates; echo "Log: $BG_A0_LOG";;
 prepare)
  say "$PROFILE private profile (hidden prompts; validated offline by the accepted validators; nothing is deployed)"
  PSTATE="$PRIV/$PREV-state.json"; [ -s "$PSTATE" ] && [ -s "$PRIV/a0-state.json" ] || die "the previous stage state is missing: complete and shift $PREV first"
  umask 077; STATE="$PRIV/$LC-state.json"; [ -s "$STATE" ] || echo '{}' > "$STATE"
  BASE=$(jq -r .bridgeRevision "$PSTATE"); BREV=$(gcloud run revisions describe "$BASE" --project="$P" --region="$R" --format=json) || die "cannot read the serving previous-stage revision"
  SERVING_ENV=$(jq -c '[.spec.containers[0].env[]? | select(.value != null) | {key:.name, value:.value}] | from_entries' <<<"$BREV") || die "cannot read the serving environment"; export SERVING_ENV
  echo "Evidence: new #191 comment URLs, distinct, none reused from A0 (the existing accepted R1/R2 evidence is reused only where asked):"
  export REF_APPROVAL=$(askv "NEW approval comment for this stage (covers founder onboarding, recommendations and campaign root)") REF_SCOPE=$(askv "NEW independent Fonzo scope readback comment") REF_ROLLBACK=$(askv "NEW rollback readback comment (the previous-stage revision and digest)")
  export REF_TAG=$(jq -r '.evTag // ""' "$PRIV/a0-state.json") REF_PROVENANCE=$(askv "existing E1 build/provenance evidence comment") REF_POOL=$(askv "existing accepted database-pool evidence comment (R1-02)") REF_AUTH=$(askv "existing accepted Auth-admin provisioner evidence comment (R1-02a)")
  export REF_CAMPAIGN_BINDING=$(askv "existing accepted campaign binding evidence comment (R2)") REF_CAMPAIGN_REPOSITORY=$(askv "existing accepted campaign repository evidence comment (R2)")
  export TENANT_ID=$(ask "Fonzo tenant id (the founder owner tenant)") PROJECT_ID=$(ask "Fonzo project id") BRAND_ID=$(ask "Fonzo brand id")
  # Accepted A0 fingerprints (#191 7257364613): founder-owner tenant 7129d2ba, Fonzo project 1e34d928, Fonzo brand b65f0d4f. The entered scope must hash to exactly these; nothing is written otherwise.
  [ "$(h8 "$TENANT_ID")" = "${EXPECT_TENANT_H:-7129d2ba}" ] && [ "$(h8 "$PROJECT_ID")" = "${EXPECT_FONZO_PROJECT_H:-1e34d928}" ] && [ "$(h8 "$BRAND_ID")" = "${EXPECT_FONZO_BRAND_H:-b65f0d4f}" ] || die "the entered tenant/project/brand do not match the accepted Fonzo fingerprints: nothing was written"
  export SRC_SHA="$API_SHA" IMAGE="$BRIDGE_REF" PROFILE
  if [ "$PROFILE" = A1 ]; then
    export C_NAME=$(askv "Campaign name") C_GOAL=$(askv "Campaign goal") C_TZ=$(askv "Display timezone (IANA, e.g. Europe/London)")
    INPUT=$(jq -n 'env as $e | {profile:$e.PROFILE, serving:{environment:($e.SERVING_ENV|fromjson)}, sourceSha:$e.SRC_SHA, image:$e.IMAGE, fonzo:{tenant_id:$e.TENANT_ID,project_id:$e.PROJECT_ID,brand_id:$e.BRAND_ID},
      campaignBody:{tenant_id:$e.TENANT_ID,project_id:$e.PROJECT_ID,brand_id:$e.BRAND_ID,name:$e.C_NAME,goal:$e.C_GOAL,display_timezone:$e.C_TZ,idempotency_key:"bg-r2-founder-campaign-v1"},
      refs:{approval:$e.REF_APPROVAL,scope:$e.REF_SCOPE,rollback:$e.REF_ROLLBACK,tag:$e.REF_TAG,pool:$e.REF_POOL,auth:$e.REF_AUTH,campaignBinding:$e.REF_CAMPAIGN_BINDING,campaignRepository:$e.REF_CAMPAIGN_REPOSITORY,provenance:$e.REF_PROVENANCE}}')
  else
    A1S="$PRIV/a1-state.json"; [ "$(jq -r '.fonzoProjectH // ""' "$A1S")" = "$(h8 "$PROJECT_ID")" ] && [ "$(jq -r '.fonzoBrandH // ""' "$A1S")" = "$(h8 "$BRAND_ID")" ] && [ "$(jq -r '.fonzoTenantH // ""' "$A1S")" = "$(h8 "$TENANT_ID")" ] || die "the Fonzo scope differs from the one prepared at A1"
    export CAMPAIGN_ID=$(ask "The campaign id returned by the A1 campaign creation (UUID)") A1_SHA=$(jq -r '.bodySha256 // ""' "$A1S")
    export REF_DRAFT=$(askv "NEW approval comment for the draft workflow, review, approval, calendar and copy editing") REF_DRAFT_BINDING=$(askv "NEW independent draft campaign binding readback comment") REF_DRAFT_POOL=$(askv "existing accepted draft-workflow database-pool evidence comment") REF_DRAFT_ROLLBACK=$(askv "NEW draft rollback readback comment")
    INPUT=$(jq -n 'env as $e | {profile:$e.PROFILE, serving:{environment:($e.SERVING_ENV|fromjson)}, sourceSha:$e.SRC_SHA, image:$e.IMAGE, fonzo:{tenant_id:$e.TENANT_ID,project_id:$e.PROJECT_ID,brand_id:$e.BRAND_ID}, campaignId:$e.CAMPAIGN_ID, a1BodySha256:$e.A1_SHA,
      refs:{approval:$e.REF_APPROVAL,scope:$e.REF_SCOPE,rollback:$e.REF_ROLLBACK,tag:$e.REF_TAG,pool:$e.REF_POOL,auth:$e.REF_AUTH,campaignBinding:$e.REF_CAMPAIGN_BINDING,campaignRepository:$e.REF_CAMPAIGN_REPOSITORY,provenance:$e.REF_PROVENANCE,draft:$e.REF_DRAFT,draftBinding:$e.REF_DRAFT_BINDING,draftPool:$e.REF_DRAFT_POOL,draftRollback:$e.REF_DRAFT_ROLLBACK}}')
  fi
  unset TENANT_ID PROJECT_ID BRAND_ID C_NAME C_GOAL SERVING_ENV
  SRC=${BG_SRC_DIR:-}; if [ -z "$SRC" ]; then W=$(mktemp -d); trap 'rm -rf "$W"' EXIT; git clone --quiet --no-checkout https://github.com/shirrie01/bizgenie-api.git "$W/repo"; [ "$(git -C "$W/repo" rev-parse "$API_SHA^{commit}")" = "$API_SHA" ] || die "SHA readback mismatch"
    mkdir "$W/src"; git -C "$W/repo" archive "$API_SHA" | tar -x -C "$W/src"; ( cd "$W/src" && npm ci --omit=dev --no-audit --no-fund --silent ) || die "npm ci failed"; SRC="$W/src"; mkdir -p "$SRC/scripts/release08"; cp "$BG_A0_DIR/profile-prepare.js" "$SRC/scripts/release08/profile-prepare.js"; fi
  OUTJ=$(printf '%s' "$INPUT" | node "$SRC/scripts/release08/profile-prepare.js" "$PRIV/$LC-bridge-env.yaml" "$PRIV/$LC-manifest.json") || die "the profile was refused by the accepted validators (reason above; no values printed)"
  echo "$OUTJ"; f=$(jq -c .fingerprints <<<"$OUTJ"); TMP=$(mktemp); jq --argjson f "$f" '. + {fonzoTenantH:$f.tenant, fonzoProjectH:$f.project, fonzoBrandH:$f.brand, bodyH8:$f.body}' "$STATE" > "$TMP" && mv "$TMP" "$STATE"
  if [ "$PROFILE" = A1 ]; then BS=$(jq -r '.environment.BG_BRIDGE_FOUNDER_CAMPAIGN_BODY_SHA256' "$PRIV/$LC-manifest.json"); TMP=$(mktemp); jq --arg b "$BS" '. + {bodySha256:$b}' "$STATE" > "$TMP" && mv "$TMP" "$STATE"
  else TMP=$(mktemp); jq --arg c "$CAMPAIGN_ID" '. + {campaignId:$c}' "$STATE" > "$TMP" && mv "$TMP" "$STATE"; fi
  chmod 600 "$STATE" "$PRIV/$LC-bridge-env.yaml" "$PRIV/$LC-manifest.json"; unset CAMPAIGN_ID INPUT
  echo "Private profile written (mode 600): $PRIV/$LC-bridge-env.yaml and $LC-manifest.json. NOTHING deployed. Next: bash profile-founder-run.sh $PROFILE run  (after exporting the same new evidence references).";;
 run)
  say "$PROFILE read-only template check, then a tagged NO-TRAFFIC bridge revision and the mandatory smoke"
  export EV_PROFILE_APPROVAL=$(askv "EV_PROFILE_APPROVAL (the NEW approval comment)") EV_PROFILE_SCOPE=$(askv "EV_PROFILE_SCOPE") EV_PROFILE_ROLLBACK=$(askv "EV_PROFILE_ROLLBACK")
  if [ "$PROFILE" = A2 ]; then export EV_DRAFT_APPROVAL=$(askv "EV_DRAFT_APPROVAL") EV_DRAFT_BINDING=$(askv "EV_DRAFT_BINDING") EV_DRAFT_ROLLBACK=$(askv "EV_DRAFT_ROLLBACK"); fi
  . "$BG_A0_DIR/a0-oci.sh"; res=$(oci_resolve "$BRIDGE_REF") || die "the approved bridge image does not resolve to a verified runtime digest (read-only; nothing deployed)"; echo "bridge image: approved ${res% *} runtime ${res#* }"
  "${DEPLOY[@]}" check-templates; "${DEPLOY[@]}" bridge
  bash "$BG_A0_DIR/profile-smoke.sh" "$PROFILE"
  say "CHECKPOINT — traffic has NOT shifted"; echo "Review the PASS lines, then:   bash profile-founder-run.sh $PROFILE shift"; echo "Log: $BG_A0_LOG";;
 campaign-check|campaign-create|campaign-archive-marker)
  [ "$PROFILE" = A1 ] || die "the pinned founder campaign request exists only at A1"
  [ -s "$PRIV/a1-state.json" ] || die "the A1 state is missing: run the A1 prepare step first"
  case "$CMD" in
   campaign-archive-marker)
    say "A1 deliberate archival of the failed-attempt marker (needs a founder approval comment; content and SHA-256 are preserved; nothing is sent anywhere)"
    export A1_ARCHIVE_APPROVAL_URL=$(askv "Founder approval comment URL in #191 that authorises archiving the marker") A1_ARCHIVE_CONFIRM_SHA8=$(askv "First 8 hex characters of the marker SHA-256 (shown by campaign-check)")
    export A1_ARCHIVE_MARKER=$(askv "Marker to archive: legacy (a1-fonzo-campaign-attempt.json) or current (a1-campaign-create-attempt.json)")
    rc=0; node "$BG_A0_DIR/a1-campaign-create.js" archive || rc=$?; echo "Log: $BG_A0_LOG"; exit "$rc";;
  esac
  MODE=${CMD#campaign-}
  say "A1 pinned founder campaign ($MODE): 1) independent read-only live verification, 2) body loaded from the private file (nothing re-entered), 3) at most ONE request, never retried; only sanitised outcomes are printed"
  "${DEPLOY[@]}" verify-live
  export A1_BASE_URL=https://bizgenie-studio-bridge-staging-g3z4wwvftq-ew.a.run.app
  if [ "$MODE" = create ]; then export A1_APPROVAL_URL=$(askv "Founder approval comment URL in #191 for THIS attempt"); fi
  rc=0; T=$(ask "Founder session token") node "$BG_A0_DIR/a1-campaign-create.js" "$MODE" || rc=$?
  unset A1_APPROVAL_URL A1_BASE_URL
  echo "Log: $BG_A0_LOG"; exit "$rc";;
 smoke)
  say "$PROFILE smoke only, against the EXISTING tagged no-traffic revision (no template check, no deployment): the smoke re-verifies destination, digest, traffic, Fonzo scope and writes fresh evidence only if every check passes"
  [ -s "$PRIV/$LC-state.json" ] && [ -n "$(jq -r '.bridgeRevision // ""' "$PRIV/$LC-state.json")" ] || die "no deployed $PROFILE revision is recorded in the state: nothing to smoke"
  bash "$BG_A0_DIR/profile-smoke.sh" "$PROFILE"
  say "CHECKPOINT — traffic has NOT shifted"; echo "Review the PASS lines, then:   bash profile-founder-run.sh $PROFILE shift"; echo "Log: $BG_A0_LOG";;
 shift)
  say "$PROFILE traffic shift — independently re-verifies revision, digest, profile evidence and fresh smoke evidence"
  jq -r '"accepting bridge revision: \(.bridgeRevision)"' "$PRIV/$LC-state.json"; export PROFILE_CONFIRM_REVISION=$(askv "Type the bridge revision name to accept it")
  "${DEPLOY[@]}" shift-bridge
  if [ "$PROFILE" = A1 ]; then say "A1 DONE — founder checkpoint"; echo "Now (in Studio or by the pinned request): save Fonzo Brand Brain and onboarding, request one recommendation, create ONE campaign with the pinned body. Record the campaign id privately and read it back independently before A2."
  else say "A2 DONE — founder checkpoint"; echo "Now create content items, edit copy, review, approve and schedule in Studio for the pinned campaign. No intake, social or generation is enabled."; fi
  echo "If anything looks wrong:   bash profile-founder-run.sh $PROFILE rollback";;
 rollback) "${DEPLOY[@]}" rollback-bridge;;
 *) die "usage: profile-founder-run.sh A1|A2 preflight|prepare|run|smoke|campaign-check|campaign-create|campaign-archive-marker|shift|rollback";;
esac
