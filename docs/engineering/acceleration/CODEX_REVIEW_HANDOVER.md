# Codex exact-head independent review handover (BG-ACCELERATION-01 Sweep 5)

Status: Claude lanes have **no** Codex verdict. This is a request list, not an acceptance. Codex allowance returns 23:47 UK.

**Review this exact code head:** `7b8892b4d919968c02a0ef615f47b9bd29ce1d59` on `integration/acc-01` (draft PR #284). Hosted CI run 46986904346: both jobs success on that head. Documentation heads after it change only `docs/engineering/acceleration/*.md` (verify with `git diff --name-only 7b8892b4 <docs-head>`).

## Do-not-touch
Codex-owned and frozen unless Codex itself edits them: WEB #100 (`780bf32f`), `src/performance-evidence/metricDictionary.js`, `src/creative-intelligence/{growth,service}.js`, `src/learning-persistence/quoteContextProvider.js`, `docs/contracts/acc-01/intelligence-read.json`, `test/acc-lane-e-intelligence-seams.test.js`, `test/stripe-billing.test.js`.

## Priority order
1. **Rights and release (security-critical):** `src/reference-studio/referenceGuard.js`, `src/media-intake/*`, `src/media/{storage,repository}.js`, `src/generation-quotes/service.js`, draft migrations `20261205090000`, `20261206090000`. Try to release a `reference_only`, expired, consent-less or no-intake asset to a provider by any path (loader, quote, preview, list, composition).
2. **Hardened sandbox:** `src/media/hardenedSandbox.js`, `exactFs.js`, still/audio/video/reference ports; argv golden `test/fixtures/sandbox-args.golden.json`. No unsandboxed fallback; modes; classification.
3. **Quality evidence:** `src/quality/*`, `src/treatment/*`, migration `20261204090000`: forged/replayed evidence, cap flooding, blocking impossible.
4. **Audio licence:** `src/media/audioLicence.js`, `audioMix.js`, `src/audio-generation/*`: licence bound to bytes, resolver spoofing.
5. **Harness assurance:** `test/support/acc01-journey/*`, `scripts/acc01-journey/*`; run `npm run journey:offline` and `npm run journey:mutations` (expect 16/16).
6. **Your own E/G interaction:** R4 review at `scratchpad/reviews/R4-codex-E-G.md` (Claude fresh-context, not Codex acceptance); lane Y additive tests (`test/acc-y-*`).

## Commands (offline)
```bash
git fetch origin && git checkout 7b8892b4d919968c02a0ef615f47b9bd29ce1d59
npm ci && npm test            # expect 1637 tests, 0 fail, 11 skipped (database/sandbox-gated)
npm run journey:offline && npm run journey:mutations
node scripts/ci/private-media-scan.js
```

## What not to infer
SIMULATED evidence only. No Cloud Run, live DB, Stripe, paid provider, or publication. PostgreSQL results are PG16 locally and PG17 in hosted CI only for the integration tests. Prior Claude fresh-context reviews: R1a, R1b, R2, R3, R4 (reports in the session scratchpad, not in the repo).

## Verdict requested per area
ACCEPT / ACCEPT-WITH-CONDITIONS / REJECT for: rights & release; sandbox; quality; audio licence; harness; lane Y additive tests; and Codex's own E/G interaction with the Claude lanes.
