#!/usr/bin/env bash
# Run by the receiving reviewer AFTER the candidate is published. Fetches a named branch read-only, checks it equals the expected head, regenerates the manifest and diffs it
# against the published one. usage: web-candidate-verify-remote.sh <web-checkout> <remote-branch> <expected-head-sha> <published-manifest-file>
set -euo pipefail
repo=${1:?}; branch=${2:?}; want=${3:?}; pub=${4:?}; here=$(cd "$(dirname "$0")" && pwd)
git -C "$repo" fetch --no-tags origin "refs/heads/$branch:refs/remotes/origin/verify-$branch"
got=$(git -C "$repo" rev-parse "refs/remotes/origin/verify-$branch")
[ "$got" = "$want" ] || { echo "FAIL: branch head $got != expected $want"; exit 1; }
git -C "$repo" cat-file -e "$want^{commit}"
out=$(mktemp); bash "$here/web-candidate-manifest.sh" "$repo" "$want" > "$out"
if diff -u "$pub" "$out"; then echo "PASS: head $want retrieved via GitHub branch '$branch'; manifest identical (sha256 $(sha256sum "$out" | cut -d' ' -f1))"; else echo "FAIL: manifest differs"; exit 2; fi
