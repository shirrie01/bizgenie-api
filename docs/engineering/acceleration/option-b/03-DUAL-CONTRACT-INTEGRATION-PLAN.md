# #90 / #96 dual-contract integration plan (PROPOSAL)

- **Option A (#90):** nine-key payload to existing `/public/paid-beta-interest`; no migration, no attribution. Preserved as the engineering baseline; untouched.
- **Option B (#96 + API #272/#336):** `/public/early-access-interest`, `early-access-interest.v1`, consent hashes, attribution, receipts. Intended commercial architecture (founder, #191 comment 7415142448).

## Conflict surface (5 files)
`site/assets/site.js`, `site/config.mjs`, `site/browser/site.browser.qa.mjs`, `site/contract/leadCapture.contract.test.mjs`, `site/tests/form-model.test.js`.

## Plan
1. Add a single `contract` switch in `site/config.mjs` (`"paid-beta-v1"` | `"early-access-v1"`), default `"paid-beta-v1"` so A behaves exactly as today.
2. `site.js` selects the payload builder and endpoint from the switch; both builders remain, neither is deleted.
3. **Prevent automatic public collection:** the early-access endpoint is only called if `config.contract === "early-access-v1"` **and** the API reports capture enabled (`EARLY_ACCESS_CAPTURE_ENABLED`, default OFF; API returns 404/disabled when off). The site never falls back from one endpoint to the other and never posts to both.
4. Contract tests: run both contract suites against both settings; add a test that default config posts only to `/public/paid-beta-interest`; add a test that with the switch set but capture disabled, nothing is stored and the UI shows a neutral unavailable state.
5. Resolve the 5 conflicts by union, not by choosing a side; review by a separate WEB reviewer.

## Gates
Needs WEB review of the integrated diff (the accepted WEB candidate `45e807ba` bundle is not available here); no WEB push is made by this plan. Default contract and integration timing are founder decisions.
