#!/usr/bin/env bash
# Verify a WEB candidate delivered as a git bundle (no branch push, no preview, no network beyond reading the bundle file).
# Fetches the bundle into a private namespace in a disposable CLONE of bizgenie-web (never into branches), checks the head and any named commits, regenerates the manifest and
# diffs it against the published one. usage: web-candidate-verify-bundle.sh <web-checkout> <bundle> <expected-head-sha> <published-manifest-file> [extra-sha ...]
set -euo pipefail
repo=${1:?}; bundle=${2:?}; want=${3:?}; pub=${4:?}; shift 4; here=$(cd "$(dirname "$0")" && pwd)
sha256sum "$bundle"
git -C "$repo" bundle verify "$bundle"
git -C "$repo" fetch --no-tags "$bundle" "refs/*:refs/verify-bundle/*" >/dev/null
git -C "$repo" cat-file -e "$want^{commit}" || { echo "FAIL: expected head $want not in bundle"; exit 1; }
git -C "$repo" for-each-ref --contains "$want" --format='%(refname)' refs/verify-bundle | grep -q . || { echo "FAIL: head not reachable from any bundled ref"; exit 1; }
for c in "$@"; do git -C "$repo" merge-base --is-ancestor "$c" "$want" || { echo "FAIL: $c is not an ancestor of $want"; exit 1; }; done
out=$(mktemp); EXTRA_COMMITS="$*" bash "$here/web-candidate-manifest.sh" "$repo" "$want" > "$out"
if diff -u "$pub" "$out"; then echo "PASS: bundle head $want and manifest identical (sha256 $(sha256sum "$out" | cut -d' ' -f1))"; else echo "FAIL: manifest differs"; exit 2; fi
