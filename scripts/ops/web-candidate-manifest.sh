#!/usr/bin/env bash
# Checksummed, read-only manifest of a WEB candidate commit in a local bizgenie-web checkout. Makes no network call, pushes nothing, changes no ref.
# usage: [EXTRA_COMMITS="860be6bdebc9fd7ef66c13509d64c1a6a1f5d2bb"] web-candidate-manifest.sh <web-checkout> <candidate-sha> [base-sha=18119b3f...]  > WEB_CANDIDATE_MANIFEST.txt
set -euo pipefail
repo=${1:?web checkout}; cand=${2:?candidate sha}; base=${3:-18119b3f}
g() { git -C "$repo" "$@"; }
cand=$(g rev-parse --verify "$cand^{commit}"); base=$(g rev-parse --verify "$base^{commit}")
echo "WEB_CANDIDATE_MANIFEST v1"
echo "candidate_head: $cand"; echo "candidate_tree: $(g rev-parse "$cand^{tree}")"
echo "base_main: $base  base_is_ancestor: $(g merge-base --is-ancestor "$base" "$cand" && echo yes || echo no)"
echo "parents: $(g rev-list --parents -n1 "$cand" | cut -d' ' -f2-)"
echo "commits_since_base: $(g rev-list --count "$base..$cand")"
echo "--- commit list (oldest first): sha parents subject"
g log --reverse --format='%H %P %s' "$base..$cand"
echo "--- known inputs reachable from candidate (PR heads); yes/no, not an acceptance claim"
for pair in 90:b17e4b5b 95:98585c21 96:500c512c 97:0b4df0dc 98:07e702a7 99:7dbd944c 100:780bf32f 101:9ecf0f8c; do
  n=${pair%%:*}; s=${pair##*:}; full=$(g rev-parse --verify -q "$s^{commit}" || true)
  if [ -z "$full" ]; then echo "PR#$n $s: head object not present in this checkout"; else echo "PR#$n $full ancestor_of_candidate: $(g merge-base --is-ancestor "$full" "$cand" && echo yes || echo no)"; fi
done
echo "--- named commits (EXTRA_COMMITS, space separated; default 50774cd) reachable from candidate"
for c in ${EXTRA_COMMITS:-50774cd}; do
  if full=$(g rev-parse --verify -q "$c^{commit}"); then echo "$full ancestor_of_candidate: $(g merge-base --is-ancestor "$full" "$cand" && echo yes || echo no)"; else echo "$c: object not present in this checkout"; fi
done
echo "--- contract markers in candidate tree (Option A = paid-beta #90 contract; Option B = early-access #96 contract)"
for m in '/public/paid-beta-interest' '/public/early-access-interest' 'early-access-interest.v1'; do
  echo "$m: $(g grep -l -F -e "$m" "$cand" -- site 2>/dev/null | sed 's/^[^:]*://' | tr '\n' ' ')"; done
echo "--- changed files vs base (status, path, blob sha256)"
g diff --name-status "$base" "$cand" | while IFS=$'\t' read -r st p rest; do
  if [ "$st" = D ]; then echo "$st $p -"; else echo "$st $p $(g cat-file blob "$cand:$p" | sha256sum | cut -d' ' -f1)"; fi; done
echo "changed_file_count: $(g diff --name-only "$base" "$cand" | wc -l)"
