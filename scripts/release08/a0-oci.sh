#!/usr/bin/env bash
# BG-RELEASE08 A0 — fail-closed OCI manifest resolver (sourced by a0-deploy.sh, a0-prepare.sh and the runner; never run on its own).
# Cloud Run reports the RUNTIME manifest digest of a revision. When the approved image reference is an OCI/Docker image INDEX, that is the digest of the one linux/amd64 child, not the index digest,
# so a plain equality against the approved reference is wrong for an index and must never be loosened into "any difference is fine".
# oci_resolve REF -> prints "<approved parent digest> <runtime digest>" (the two are equal for a single-image manifest). Reads the registry manifests only (read-only), verifies that every manifest's bytes
# hash to the digest it was requested by, and refuses anything ambiguous, malformed, missing, unrelated or wrong-platform. It prints codes and digests only, never tokens.
OCI_HOST=europe-west1-docker.pkg.dev
OCI_ACCEPT='application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json'
OCI_DIGEST_RE='^sha256:[a-f0-9]{64}$'
oci_fetch() { # $1 repository path (project/repo/image)  $2 digest  $3 output file: the bytes must hash to exactly the digest asked for
  local t code h
  t=$(gcloud auth print-access-token 2>/dev/null) && [ -n "$t" ] || { echo "OCI_TOKEN_UNAVAILABLE" >&2; return 1; }
  code=$(printf 'header = "Authorization: Bearer %s"\n' "$t" | curl -q -sS --proto =https --max-redirs 0 -m 30 -K - -H "Accept: $OCI_ACCEPT" -o "$3" -w '%{http_code}' "https://$OCI_HOST/v2/$1/manifests/$2" 2>/dev/null) || { echo "OCI_FETCH_FAILED" >&2; return 1; }
  t=; [ "$code" = 200 ] || { echo "OCI_MANIFEST_HTTP_$code" >&2; return 1; }
  h=$(sha256sum < "$3" | cut -d' ' -f1); [ "sha256:$h" = "$2" ] || { echo "OCI_MANIFEST_BYTES_DO_NOT_MATCH_DIGEST" >&2; return 1; }
}
oci_kind() { # $1 file -> prints image | index | (nothing = not an acceptable manifest)
  jq -r '
    def imt: ["application/vnd.oci.image.manifest.v1+json","application/vnd.docker.distribution.manifest.v2+json"];
    def ixt: ["application/vnd.oci.image.index.v1+json","application/vnd.docker.distribution.manifest.list.v2+json"];
    if type != "object" or .schemaVersion != 2 then empty
    elif (has("layers") and has("config")) and (has("manifests") | not) and ((.layers | type) == "array" and (.layers | length) >= 1) and ((.config | type) == "object") and ((has("mediaType") | not) or (.mediaType | IN(imt[]))) then "image"
    elif (has("manifests")) and (has("layers") | not) and (has("config") | not) and ((.manifests | type) == "array") and ((has("mediaType") | not) or (.mediaType | IN(ixt[]))) then "index"
    else empty end' "$1" 2>/dev/null
}
# The one linux/amd64 executable child of an index. Every entry must be a well-formed descriptor (valid digest, positive integer size, an image-manifest media type, unique digest); exactly one entry may be
# linux/amd64 (no variant); other platforms (including unknown/unknown attestation manifests) are ignored but must still be well-formed. Prints the child digest or nothing.
oci_amd64_child() { # $1 index file
  jq -r --arg re "$OCI_DIGEST_RE" '
    def imt: ["application/vnd.oci.image.manifest.v1+json","application/vnd.docker.distribution.manifest.v2+json"];
    .manifests as $m
    | if ($m | length) < 1 or ($m | length) > 64 then empty
      elif ($m | all(.[]; type == "object" and (.digest | type == "string" and test($re)) and (.size | type == "number" and . == floor and . > 0) and (.mediaType | type == "string" and IN(imt[])) and ((has("platform") | not) or (.platform | type == "object")))) | not then empty
      elif (($m | map(.digest) | length) != ($m | map(.digest) | unique | length)) then empty
      else [$m[] | select((.platform // {}) as $p | $p.os == "linux" and $p.architecture == "amd64" and (($p.variant // "") == ""))] as $c
        | if ($c | length) == 1 then $c[0].digest else empty end
      end' "$1" 2>/dev/null
}
oci_resolve() { # $1 image@sha256:... reference in the approved registry
  local ref=$1 parent path tmp kind child ck
  [[ "$ref" =~ ^$OCI_HOST/[a-z0-9-]+/[a-z0-9_-]+/[a-z0-9_-]+@sha256:[a-f0-9]{64}$ ]] || { echo "STOP: OCI_REFERENCE_MALFORMED" >&2; return 1; }
  parent=${ref##*@}; path=${ref#"$OCI_HOST"/}; path=${path%@*}
  tmp=$(mktemp -d) || return 1
  if ! oci_fetch "$path" "$parent" "$tmp/p"; then rm -rf "$tmp"; echo "STOP: the approved manifest $parent could not be read and verified from the registry" >&2; return 1; fi
  kind=$(oci_kind "$tmp/p")
  case "$kind" in
   image) rm -rf "$tmp"; printf '%s %s\n' "$parent" "$parent"; return 0;;
   index)
     child=$(oci_amd64_child "$tmp/p")
     if ! [[ "$child" =~ $OCI_DIGEST_RE ]]; then rm -rf "$tmp"; echo "STOP: OCI_INDEX_HAS_NO_UNIQUE_VALID_LINUX_AMD64_CHILD (index $parent)" >&2; return 1; fi
     if ! oci_fetch "$path" "$child" "$tmp/c"; then rm -rf "$tmp"; echo "STOP: the linux/amd64 child $child of index $parent could not be read and verified" >&2; return 1; fi
     ck=$(oci_kind "$tmp/c"); rm -rf "$tmp"
     [ "$ck" = image ] || { echo "STOP: OCI_CHILD_IS_NOT_AN_IMAGE_MANIFEST (child $child of index $parent)" >&2; return 1; }
     printf '%s %s\n' "$parent" "$child"; return 0;;
   *) rm -rf "$tmp"; echo "STOP: OCI_MANIFEST_NOT_AN_ACCEPTABLE_IMAGE_OR_INDEX ($parent)" >&2; return 1;;
  esac
}
