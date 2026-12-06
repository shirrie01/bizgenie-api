# WEB candidate transfer runbook (BG-ACC09-WEB) — status: BLOCKED, candidate not available to this session

## Verified facts (2026-12-06)
- `bizgenie-web` GitHub: commits `45e807ba089a57323edf1dd696e59391ff470bc8` and `50774cd` **do not exist** (REST 422 "No commit found"). Open WEB PR heads are unchanged since 3 Dec: #90 `b17e4b5b`, #95 `98585c21`, #96 `500c512c`, #97 `0b4df0dc`, #98 `07e702a7`, #99 `7dbd944c`, #100 `780bf32f`, #101 `9ecf0f8c`; WEB `main` is `18119b3f`.
- This session's WEB clone has neither object; no bundle file exists (`/workspace/shared/downloads` absent; no `*.bundle`); Google Drive search for the commit/bundle returns nothing.
- Neither the candidate nor the later "visibility correction" commit is therefore available here. **They have not been reconstructed**, and no WEB branch or PR was created, because anything this session could create would not be the exact candidate.
- Contract labels: this programme uses **Option A = WEB #90 (existing paid-beta route, preserved engineering baseline)** and **Option B = WEB #96 (early-access, approved commercial direction)**. The ACC09 request text states them the other way round; the founder decision (#191 comment 7415142448) was followed. Please confirm if the labels were meant to change.

## Publication (only the holder of the commits can do this; needs the founder's/Codex's authorisation to push to WEB)
From the workspace that holds the candidate (WEB checkout `W`):
```bash
bash scripts/ops/web-candidate-manifest.sh W 45e807ba089a57323edf1dd696e59391ff470bc8 18119b3f > WEB_CANDIDATE_MANIFEST.txt
sha256sum WEB_CANDIDATE_MANIFEST.txt
git -C W push origin <visibility-correction-head>:refs/heads/acc09/web-candidate
```
Push the **final** head (the one that includes `45e807ba`, `50774cd` and the visibility correction) to a dedicated non-PR branch; a draft PR to WEB `main` is optional. Do not rebase, squash or amend. Post the manifest text (or its sha256 and a link) and the exact head in #191 and on the WEB PR.

## Verification by the receiver (no ZIP, no local path)
```bash
git clone https://github.com/shirrie01/bizgenie-web.git web && cd web
bash <api-checkout>/scripts/ops/web-candidate-verify-remote.sh . acc09/web-candidate <expected-head> WEB_CANDIDATE_MANIFEST.txt
```
`PASS` means the branch head equals the expected SHA and the regenerated manifest (ancestry, parents, commit list, PR-head reachability, contract markers, changed-file inventory with blob sha256) is byte-identical to the published one. The scripts are read-only; they were exercised on #98 as a stand-in (pass and deliberate-fail paths).

## After publication, this session's review scope (not started)
Ancestry against #90/#98/#101; presence of `50774cd`; preservation of both contracts (#90 paid-beta and #96 early-access, no automatic public collection); auth/tenant isolation; quote, generate and confirm actions; feature gates; existing browser evidence. No verdict is claimed until then.

## Update (BG-ACC11): original recovered by Codex; non-deploying transfer mechanism and the authorisation it needs
Codex reports the original recovered locally: `45e807ba089a57323edf1dd696e59391ff470bc8` with child correction `860be6bdebc9fd7ef66c13509d64c1a6a1f5d2bb`; the ZIP checksum matched; push was held because the webhook readback returned HTTP 403 and the Cloudflare **branch preview policy** is unverified. Source facts from `bizgenie-web` `main` (read-only): none of its GitHub workflows deploys on push (`studio-staging-release.yml` is manual-only with a required-reviewer environment), but WEB PR checks show a Cloudflare Pages check, so a Pages Git integration exists and a **branch push to bizgenie-web can start a preview build**. Do not push any bizgenie-web branch for this transfer.

Options, safest first (each needs its own authorisation; none was used):
1. **Bundle on an API review branch (recommended; no WEB repo change, no Cloudflare):** Codex runs `git bundle create web-45e807ba.bundle 18119b3f..860be6bdebc9fd7ef66c13509d64c1a6a1f5d2bb`, publishes the manifest, and pushes ONE API branch `acc11/web-transfer` holding only `web-transfer/web-45e807ba.bundle` and `web-transfer/WEB_CANDIDATE_MANIFEST.txt`. API CI is non-deploying. The branch is never merged. Authorisation needed: "Codex may push branch `acc11/web-transfer` to bizgenie-api containing the bundle and manifest". Receiver runs `scripts/ops/web-candidate-verify-bundle.sh <clone> web-45e807ba.bundle 45e807ba089a57323edf1dd696e59391ff470bc8 WEB_CANDIDATE_MANIFEST.txt 860be6bdebc9fd7ef66c13509d64c1a6a1f5d2bb`.
2. **Tag instead of branch in bizgenie-web:** `refs/tags/review/45e807ba`. Pages Git integrations build branches, not tags, but this is **unverified**; it needs the founder to confirm the Cloudflare project's preview setting before use.
3. **Private review repository** not connected to Cloudflare: guaranteed no preview, but needs repository creation.
Codex must not self-approve source it modified: the receiving reviewer verifies head, ancestry (`18119b3f` base, #90, #98), child commit and manifest hashes first, then reviews.
