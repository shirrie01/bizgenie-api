#!/usr/bin/env bash
# Test stub for curl used by the A1/A2 smoke: deterministic status codes by method and path. Records argv; the authenticated call (-K -) is answered from auth-code/auth-body.
echo "$*" >> "$STUB_DIR/curl-argv.log"
out=""; auth=0; args=("$@"); for ((i=0;i<${#args[@]};i++)); do case "${args[$i]}" in -o) out="${args[$((i+1))]}";; -K) auth=1;; esac; done
if [ "$auth" = 1 ]; then cat > "$STUB_DIR/curl-stdin.log"; [ -n "$out" ] && cp "$STUB_DIR/auth-body" "$out"; printf '%s' "$(cat "$STUB_DIR/auth-code")"; exit 0; fi
all="$*"; PIN="${STUB_PINNED_CAMPAIGN:-}"
case "$all" in
 *"-X OPTIONS"*foreign*) printf 403;; *"-X OPTIONS"*) printf 204;;
 *"-X POST"*"/customer/workspace/bootstrap"*|*"-X POST"*"/customer/assets/uploads"*|*"-X POST"*"/customer/workspace/brands"*|*"-X POST"*"/customer/generation-quotes"*) printf 403;;
 *"-X POST"*"/customer/campaigns/00000000-0000-4000-8000-000000000000/content-items"*) printf 403;;
 *"-X POST"*"/customer/campaigns/$PIN/content-items"*) [ -n "$PIN" ] && printf 401 || printf 403;;
 *"-X POST"*"/customer/campaign-recommendations"*) printf 401;;
 *) printf 401;;
esac
