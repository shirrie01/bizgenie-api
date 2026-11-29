#!/usr/bin/env python3
"""Derive scripts/release08/profile-smoke.sh from the reviewed a0-smoke.sh. Everything security-critical (traffic validation, canonical destination identity, curl -q and flags, digest binding, mandatory
authenticated read, evidence invalidation and binding) is carried over BYTE FOR BYTE; only the profile parameters and the profile-specific checks are replaced. Every replacement must match exactly once."""
import sys
src = open(sys.argv[1]).read()
def sub(old, new):
    global src
    if src.count(old) != 1: sys.exit("derive: expected exactly one match for: " + old[:80])
    src = src.replace(old, new)
sub('# BG-RELEASE08 A0 smoke checks (v2)', '# BG-RELEASE08 A1/A2 smoke checks (derived from a0-smoke.sh by derive-profile-smoke.py; do not edit). Usage: profile-smoke.sh A1|A2.  A0 smoke checks (v2)')
sub('P=bizgenie-backend; R=europe-west1; TAG=a0-dfd49116; BRIDGE_SVC=bizgenie-studio-bridge-staging\nPRIV="$HOME/.bg-private"; STATE="$PRIV/a0-state.json"; EVID="$PRIV/a0-smoke-evidence.json"; HP=${EXPECT_PROJECT_H:-b321c195}\n',
    'PROFILE=${1:-}; case "$PROFILE" in A1) LC=a1;; A2) LC=a2;; *) echo "usage: profile-smoke.sh A1|A2" >&2; exit 1;; esac\nP=bizgenie-backend; R=europe-west1; TAG="$LC-dfd49116"; BRIDGE_SVC=bizgenie-studio-bridge-staging\nPRIV="$HOME/.bg-private"; STATE="$PRIV/$LC-state.json"; EVID="$PRIV/$LC-smoke-evidence.json"\n')
sub('[ ! -e "$PRIV/a0-indeterminate.json" ]', '[ ! -e "$PRIV/$LC-indeterminate.json" ]')
sub('die "state file missing: run a0-deploy.sh api and bridge first"', 'die "state file missing: run the profile bridge step first"')
sub('BASE_BRIDGE_REV=bizgenie-studio-bridge-staging-step7-c023184c\n', 'BASE_BRIDGE_REV=$(jq -r \'.baseBridgeRevision // ""\' "$STATE"); [ -n "$BASE_BRIDGE_REV" ] || die "the state records no baseline bridge revision"\nHP=$(jq -r \'.fonzoProjectH // ""\' "$STATE"); [[ "$HP" =~ ^[0-9a-f]{8}$ ]] && [ "$HP" != b321c195 ] || die "the state lacks the Fonzo project fingerprint (or it is the protected Fairway one)"\nCAMPAIGN_ID=$(jq -r \'.campaignId // ""\' "$STATE"); if [ "$PROFILE" = A2 ]; then [[ "$CAMPAIGN_ID" =~ ^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$ ]] || die "the state lacks the pinned campaign id"; fi\n')
TOKEN_CHECK = r'''seg_json() { local s=${1//-/+}; s=${s//_//}; while [ $(( ${#s} % 4 )) -ne 0 ]; do s+==; done; printf %s "$s" | base64 -d 2>/dev/null | jq -e "$2" >/dev/null 2>&1; }
# Fail closed on a malformed token BEFORE it is placed in a curl config line (a quote, backslash, newline or space could add curl directives): fixed reasons only, nothing sent, no evidence.
BADT=; addt() { BADT="$BADT $1"; }
[ -n "$T" ] || addt empty; [ "${#T}" -le 8192 ] || addt too_long; [[ "$T" =~ [[:space:]] ]] && addt has_whitespace; [[ "$T" == *\"* || "$T" == *\'* || "$T" == *\\* ]] && addt has_quote_or_backslash; [[ "$T" =~ ^[Bb]earer ]] && addt starts_with_Bearer
NONPRINT='[^ -~]'; LC_ALL=C; [[ "$T" =~ $NONPRINT ]] && addt non_ascii_or_control
[[ "$T" =~ ^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$ ]] || addt not_three_base64url_parts
if [ -z "$BADT" ]; then IFS=. read -r S1 S2 S3 <<<"$T"; seg_json "$S1" 'type == "object" and (.alg | type == "string" and length > 0)' || addt header_not_json_object_with_alg; seg_json "$S2" 'type == "object"' || addt payload_not_json_object; fi
[ -z "$BADT" ] || { unset T; die "token shape check FAILED ($BADT ): the token was NOT sent anywhere; no evidence written, traffic cannot shift"; }'''
sub('for t in gcloud jq curl sha256sum; do', 'for t in gcloud jq curl sha256sum base64; do')
EMPTY_TOKEN = '[ -n "$T" ] || die "the authenticated tagged-bridge read is mandatory: no evidence written, traffic cannot shift"'
sub(EMPTY_TOKEN, EMPTY_TOKEN + '\n' + TOKEN_CHECK)
sub('does not point at the deployed A0 revision', 'does not point at the deployed profile revision')
sub('the A0 revision already receives traffic', 'the profile revision already receives traffic')
# profile-specific checks replace the A0 route checks (lines "chk ..." up to the token prompt)
a = src.index('chk "preflight before auth (204)"'); b = src.index('read -rs -p "Founder session token')
checks = '''chk "preflight before auth (204)"                         204 "$(code -X OPTIONS "$URL/customer/workspace/brands" -H "Origin: $ORIGIN" -H 'Access-Control-Request-Method: POST' -H 'Access-Control-Request-Headers: authorization,content-type')"
chk "foreign origin refused (403)"                        403 "$(code -X OPTIONS "$URL/customer/workspace" -H 'Origin: https://foreign.test' -H 'Access-Control-Request-Method: GET')"
chk "no token on a read (401)"                            401 "$(code "$URL/customer/workspace" -H "Origin: $ORIGIN")"
# With founder onboarding enabled the bridge ADMITS the bootstrap route to authentication for the pinned founder identity only (service.js founderWrite): an unauthenticated request is therefore 401, any other identity 403, and the API makes the call a no-op for a founder who already has workspaces. Proven by test/studio-bridge-a1-route-gates.test.js.
chk "generic bootstrap admitted only to the founder identity: unauthenticated request reaches auth (401, not 403)" 401 "$(code -X POST "$URL/customer/workspace/bootstrap" -H "Origin: $ORIGIN" -H 'Content-Type: application/json' -d '{}')"
chk "campaign/asset writes stay closed (403)"             403 "$(code -X POST "$URL/customer/assets/uploads" -H "Origin: $ORIGIN" -H 'Content-Type: application/json' -d '{}')"
chk "additional workspace creation stays closed (403)"    403 "$(code -X POST "$URL/customer/workspace/brands" -H "Origin: $ORIGIN" -H 'Content-Type: application/json' -d '{}')"
chk "generation quotes stay closed (403)"                 403 "$(code -X POST "$URL/customer/generation-quotes" -H "Origin: $ORIGIN" -H 'Content-Type: application/json' -d '{}')"
if [ "$PROFILE" = A1 ]; then
  chk "unpinned campaign draft path stays closed (403)"     403 "$(code -X POST "$URL/customer/campaigns/00000000-0000-4000-8000-000000000000/content-items" -H "Origin: $ORIGIN" -H 'Content-Type: application/json' -d '{}')"
else # A2: the draft route is admitted to authentication for any campaign id; the campaign pin is enforced AFTER authentication (404), so an unauthenticated probe cannot tell pinned from unpinned
  chk "unpinned campaign draft path: unauthenticated request reaches auth (401); the pin is enforced after authentication" 401 "$(code -X POST "$URL/customer/campaigns/00000000-0000-4000-8000-000000000000/content-items" -H "Origin: $ORIGIN" -H 'Content-Type: application/json' -d '{}')"
fi
chk "founder campaign root permission ACTIVE: unauthenticated request reaches auth (401, not 403)" 401 "$(code -X POST "$URL/customer/campaigns" -H "Origin: $ORIGIN" -H 'Content-Type: application/json' -d '{}')"
chk "founder recommendations permission ACTIVE: unauthenticated request reaches auth (401, not 403)" 401 "$(code -X POST "$URL/customer/campaign-recommendations" -H "Origin: $ORIGIN" -H 'Content-Type: application/json' -d '{}')"
if [ "$PROFILE" = A2 ]; then
  chk "founder draft workflow ACTIVE for the pinned campaign: unauthenticated request reaches auth (401, not 403)" 401 "$(code -X POST "$URL/customer/campaigns/$CAMPAIGN_ID/content-items" -H "Origin: $ORIGIN" -H 'Content-Type: application/json' -d '{}')"
fi
'''
src = src[:a] + checks + src[b:]
sub('recorded Fairway project fingerprint (nothing is printed)', 'recorded Fonzo project fingerprint (nothing is printed)')
sub('chk "authenticated response carries the recorded Fairway project fingerprint"', 'chk "authenticated response carries the recorded Fonzo project fingerprint"')
sub('echo "A0 SMOKE: PASS (evidence written, valid 60 minutes)"', 'echo "$PROFILE SMOKE: PASS (evidence written, valid 60 minutes)"')
sub('echo "A0 SMOKE: FAIL: do not shift traffic"', 'echo "$PROFILE SMOKE: FAIL: do not shift traffic"')
open(sys.argv[2], 'w').write(src)
