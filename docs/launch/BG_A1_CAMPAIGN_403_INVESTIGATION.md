# BG-A1-CAMPAIGN-403 — offline root-cause investigation (30 Nov 2026)

Scope: why the authorised pinned Fonzo campaign request returned HTTP 403 (#191 comments 7294274887, 7294348451, 7294462756). Exact deployed source `dfd49116a0fe6bde11dbc25ca4599a03b8046999`, A1 bridge `00008-nuj`. Offline only: synthetic fixtures, no deployment, no database write, no IAM/traffic change, no paid call, **no retry**. A0/A1 acceptance is not reopened; the approved body and key are unchanged. PR #275 and the creative roadmap are untouched.

## 1. Every 403 path from admission to upstream (source at dfd49116)
| # | Where | Condition | Response |
|---|---|---|---|
| 1 | `src/studio-bridge/service.js:90` | `Origin` header present and not the pinned Studio origin | 403 `ORIGIN_FORBIDDEN` |
| 2 | `service.js:102` (gate; `founderCampaignWrite`, line 40) | a non-GET that is not an admitted founder write. For the campaign root the gate admits only `POST` with `req.originalUrl === '/customer/campaigns'` **exactly** (any query string fails) and `allowFounderCampaignRoot === true` | 403 `STAGING_WRITES_DISABLED` |
| 3 | `service.js:143` | authenticated identity is not `BG_BRIDGE_FOUNDER_AUTH_USER_ID` | 403 `STAGING_WRITES_DISABLED` |
| 4 | `service.js:147` | canonical hash of the **parsed** body ≠ `BG_BRIDGE_FOUNDER_CAMPAIGN_BODY_SHA256` | 403 `STAGING_WRITES_DISABLED` |
| 5 | `service.js:117` | founder-onboarding write by another identity (not the campaign route) | 403 |
| 6 | `service.js:103-105` | stripe / generation-confirmation / social gates (not this route) | 403 (other codes) |
| 7 | API `src/activation/cors.js:51,66` | request carries an `Origin` that is not allow-listed; **the bridge never forwards `Origin`** (upstream headers are Authorization, X-Serverless-Authorization, content-type, range only) | not reachable from the bridge |
| 8 | API `src/service-principal/middleware.js`, `service-execution/router.js`, `billing/paidBetaLaunchProofRouter.js` | service-principal / admin routes | not on `POST /customer/campaigns` |
| 9 | API `src/campaigns/router.js:414` (`authorize(... "project:write")`) → `router.js:327` | project-write authorisation failure | **404** `AuthorizationDeniedError` mapping, never 403 |
| 10 | Cloud Run IAM in front of the API | invoker rejection | non-JSON body → the bridge answers **502** `PRIVATE_API_UNAVAILABLE` (service.js upstream mime check), never 403 |

Other refusals on the same request (different status, so not the observed one): 404 route/scope (`service.js:97-99,144`), 400 body schema/extra key/different key (`:146`), 401 token/scope claims, 415 non-JSON content type, 429, 502.
**Conclusion (code-proved):** an HTTP 403 for this request can only be produced by the bridge (rows 1-4), before any upstream call. This matches the evidence "no API POST in the request log 22:48:30-22:48:45" and "no application code" on the bridge trace.

## 2. What was verified offline
* **Production mapping.** The test builds the A1 deploy env with the A1 profile builder, passes it through the real `scripts/staging/studio-bridge.js fromEnv` (capturing the exact target it hands to `createStudioBridge`), and runs the real bridge with only the token verifier, IAM provider and upstream fetch replaced (`test/a1-campaign-create-contract.test.js`, 11 tests).
* **Canonical hash.** `bodyHash` is over the parsed value: key order and JSON escaping (`—` vs `—`) do not change it; a mangled escape (`u2014`), an en dash and NFC-vs-NFD of an accented name do. The approved name `Fonzo — UK Launch Campaign` has no composable characters, so Unicode normalisation cannot cause a refusal for it.
* **Success under A1.** The exact approved body sent by **real curl** from a **correct** Python-generated curl configuration (ASCII-escaped or raw UTF-8; `data` or `data-binary`) is admitted: 201, forwarded byte-faithfully to the upstream double, key `bg-r2-founder-campaign-v1` preserved. This is the regression test that was missing: no earlier test exercised the production env mapping, a Unicode name and the real wire contract together (`founder-campaign-bridge.test.js` uses a hand-built target and ASCII text).
* **403 reproduced.** A Python generator that escapes quotes but not backslashes makes curl deliver `u2014` instead of `—` (curl drops the backslash of any escape other than `\\ \" \t \n \r \v`): the body is still valid JSON, the name differs, and the bridge answers **403 `STAGING_WRITES_DISABLED`** with no upstream call. A name with a newline or quote under the same generator becomes invalid JSON on the wire (400/403).
* **Indistinguishable refusals.** The gate (query string), the identity check and the hash check all return the same `403 STAGING_WRITES_DISABLED`; only the foreign-origin refusal has its own code. Wrong scope is 404, no token 401, extra key or other idempotency key 400, wrong content type 415.
* **Founder identity mapping.** The campaign route verifies the token with `verifyAccessToken` (trusted scope from `app_metadata`; a token without it is 401, a token scoped to another project is 404), then compares `auth_user_id` with the pinned founder (403 otherwise).
* **API side.** The upstream authorisation maps every denial to 404; the bridge cannot be refused by it with 403.

## 3. Root cause and confidence
* **Established (high confidence):** the 403 was issued by the bridge, in one of rows 1-4, before the API was called.
* **Most probable sub-cause (not proven):** the body that reached the bridge did not hash to the pin because of how the request was serialised through the generated curl configuration (Unicode `—` in the name, backslash handling). It reproduces the exact symptom and is consistent with every verified fact (identity, scope, origin, intended-body hash and live permissions all matched; the hash was computed on the intended body, not on the bytes curl sent).
* **Alternatives not excluded by the retained evidence:** a query string or other URL difference (row 2); the response body `error.code` was not retained, and rows 2-4 share one code.
* **No source defect is demonstrated in the bridge or the API.** The bridge behaved as designed; no correction to deployed code is warranted. The defect is in the client-side execution path and in observability (three causes share one code).

## 4. Hosted/read-only evidence that would settle it (nothing is run by this document)
1. The retained curl configuration file, checked offline (prints booleans and fingerprints only; never headers or text): `node scripts/release08/a1-curl-config-check.js <retained.cfg> <pinned-body-sha256>`. `valid JSON: yes | hash matches the pin: NO` confirms serialisation; `yes | yes` points to the URL/identity rows instead.
2. The bridge request log entry for trace `debbad46ea5f0c73fa9265f88732af1e` (read-only): `gcloud logging read 'resource.type="cloud_run_revision" AND resource.labels.service_name="bizgenie-studio-bridge-staging" AND trace:"debbad46ea5f0c73fa9265f88732af1e"' --project=bizgenie-backend --limit=3 --format='value(httpRequest.requestMethod,httpRequest.status,httpRequest.requestUrl,httpRequest.requestSize,httpRequest.latency)'` — `requestUrl` shows any query string or trailing difference.
3. If the earlier wrapper recorded the response body, only its `error.code` is needed (`ORIGIN_FORBIDDEN` rules out rows 2-4).
4. The attempt marker's contents (state, timestamps) — read, do not delete.

## 5. Safe execution wrapper (prepared, not run) — `scripts/release08/a1-campaign-create.js`, runner subcommands `A1 campaign-check` and `A1 campaign-create`
* Sends from memory with node: no curl configuration, no token in argv.
* **Refuses to send** unless the body hashes to the pin recorded in the A1 state **and** the exact bytes re-parse to the pin; ids must match the recorded fingerprints; the token must be a well-formed JWT; the origin must be one of the two pinned A1 bridge origins.
* Reads the campaign list first and refuses unless it is empty (duplicate protection on top of the fixed idempotency key); writes an attempt marker **before** the POST (O_EXCL, mode 600, the founder approval URL recorded) and refuses any second run while a marker exists; sends exactly one POST and never retries; a transport failure is recorded as UNKNOWN and followed by a read-back.
* Prints only HTTP status, an allow-listed `error.code`, fingerprints and read-back counts: never the token, ids, name, goal or response body (the full response goes to a mode-600 file).
* `campaign-check` does everything except the POST and is safe to run first. A new attempt after the failed one needs a **new founder approval comment** (the wrapper requires its URL) and a deliberate archive of the old marker; the retry decision is the founder's.

## 6. WEB pinned-campaign gate (offline correction on the WEB branch)
Branch `bg-release08-web-pinned-campaign-gate` (WEB): in a founder-profile build the Studio no longer falls back to the generic multi-write path; the Create button is withheld unless the founder capability is verified **and** the build carries the approved body pin, and the client refuses (before any request) a body that does not hash to the pin. The compatibility manifest stays empty; nothing is fabricated.
