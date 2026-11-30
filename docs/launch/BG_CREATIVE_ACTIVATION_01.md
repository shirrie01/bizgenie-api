# BG-CREATIVE-ACTIVATION-01 — full creative journey: reconciliation, implementation and activation gates (30 Nov 2026)

STATUS: offline engineering only. Nothing here deploys, migrates a database, calls a paid provider, publishes, or changes traffic. Everything added is **default off or pure** (no module is constructed by any existing wiring). Fonzo is the first real acceptance brand; Fonzo facts are never invented (tests use a synthetic brand). Accepted A0/A1 evidence is not reopened. The influencer marketplace / creator affiliate programme (#274) and the BizGenie-first referral flywheel (#155) stay separate roadmap workstreams.

## 1. What was found (reconciliation, not rebuilding)

Existing on `main` (`dfd49116`) and **reused unchanged**: deterministic seven-day launch-week plan (`src/campaigns/contentPlan.js`, pack `launch-week-7d.v1`); content-item / quote / confirm / review / schedule contracts; workspace calendar; Veo video adapter with durable submit/poll, hardened inspection, private storage and ranged preview; OpenAI image provider with reference-asset loading; customer reference-image service and media-intake service with the ClamAV INSTREAM client (`clamdScanner.js`); provider-spend ledger source (`provider-spend`, migration `20261115120000`, **not applied**); hybrid adapter (`HybridCompositionAdapter`) with rights re-checks and fenced worker; fixture compositor only.
Open PRs that matter: API #270 (A0 docs/scripts, accepted), #271 (E4 gating regression + the commercial closure packets), #273 (A1/A2 bridge profiles, draft), #272 (acquisition, separate); WEB #95 / #97 (founder profile gate, draft). Canonical issues: #198 (creative media and Hybrid UGC), #188 (secure customer UGC asset picker and hybrid execution), #234 (£100/month provider-spend ceiling), #77 (Fonzo product proof), #274 and #155 (separate growth roadmap). Detailed packets already recorded and **not duplicated here**: E4 scanner packet, spend-ledger migration packet and single-job video packet (`BG_COMMERCIAL_LAUNCH_CLOSURE_02.md` on #271).

The requested week — "seven posts, five image slots and three video slots" — already exists as the accepted arc: seven scheduled posts (days 1-7) plus the unscheduled campaign key visual = **8 content items: 5 images (key visual, D1, D3, D5, D7) and 3 videos (D2 TikTok, D4 Facebook, D6 LinkedIn)**. Instagram feed video has no approved preview profile, so it is deliberately absent.

## 2. Implemented in this change set (all tested offline)

| New module | What it does | Default |
|---|---|---|
| `src/generation-quotes/ffmpegHybridCompositor.js` | Production implementation of the `compose({source, storyboard, profile})` seam for Hybrid UGC: trims the customer clip into ordered shots, crops to the quoted aspect (9:16, 16:9, 1:1, 4:5), burns captions, optional brand accent bar, optional product-reference card, optional **pre-produced** voiceover track. Strict storyboard schema; text only through text files with `expansion=none`; no shell, no network protocols, forced mov demuxer, prlimit, bubblewrap sandbox **required** (refuses with `COMPOSITOR_SANDBOX_UNAVAILABLE`, job stays recoverable, rather than running unsandboxed); output re-probed for codec, size and duration | not constructed anywhere; voiceover off |
| `src/campaigns/creativeMix.js` | "Genie picks the format": deterministic text / image / video / hybrid-UGC selection per slot from purpose, audience lane, objective, platform preview support, account capabilities and credit budget; explains every downgrade; reroutes a slot to another platform when its own platform cannot preview any available format; hybrid only for consumer motion slots when hybrid is enabled **and** a rights-attested customer clip exists; never spends | pure function |
| `src/campaigns/contentPlan.js` (additive) | Optional `mix` parameter changes a slot's format/platform and adds `recommended_execution_mode`, `mix_reasons` and a `creative_mix` summary; text slots priced as `text.standard`. Without `mix` the output is byte-identical to before (the 11 existing plan tests pass unchanged) | mix absent |
| `src/campaigns/brandConsistency.js` | Deterministic claims and brand-consistency check for captions, scripts and copy: prohibited terms, unapproved health / nutrition / certification / testimonial / partnership / price claims, unverified links and contacts. Returns codes only (never the text); plugs into the compositor as `textPolicy` | pure function |
| `scripts/creative/fonzo-week-plan.js` | Builds the seven-day plan for a private Brand Brain + campaign file with an optional credit budget: prints slot grid and counts only, writes the plan to a mode-600 file, **no network, credit or database access** | local CLI |

Tests: `test/ffmpeg-hybrid-compositor.test.js` (7, real ffmpeg on synthetic clips), `test/creative-mix.test.js` (9, including a zero-spend proof with `fetch` forbidden). Full API suite on this branch: 1263 tests, 0 failed, 2 skipped.

## 3. Implementation matrix (state is evidence-based)

States: BUILT = in `main`, tested offline; NEW = added here, offline tested; PREP = prepared, awaiting approval; GAP = not built.

| Capability | State | Evidence | Exact outstanding dependency | Next gate |
|---|---|---|---|---|
| A2 campaign drafting and multi-format content planning | BUILT + NEW (mix) | `contentPlan.js`; A2 bridge profile in #273 (draft CI green) | A1 smoke PASS, A1 shift, A1 campaign created; A2 evidence (6 comments); WEB manifest entry | founder A1/A2 approvals |
| E4 scanner | BUILT client; PREP hosted | `clamdScanner.js` + tests, `a2-scanner-gate.sh` (#270), packet in #271 | ClamAV daemon as Cloud Run sidecar (not built/deployed), bucket name, rights wording, ≈£3/day always-on option | founder E4 go + packet execution |
| Reusable brand/product asset library | BUILT (reference images, intake state machine) | `media/customerReferenceImageService.js`, `media-intake/service.js`; WEB `PremiumMedia.jsx` | E4 passed; WEB picker bound to intake in the founder bridge profile (not in A1/A2: intake closed) | after E4 |
| Secure media storage, previews, ownership | BUILT | `media/storage.js`, `previewDelivery.js` (ranged), tenant/brand-scoped repository | private bucket + `MEDIA_STORAGE_ENABLED`; thumbnails for stills/video are not generated server-side (GAP, small) | E4 bucket |
| Product-reference-conditioned image generation | BUILT (reference loader into the image provider) | `image-generation/openaiProvider.js` | provider activation, spend ledger live, price decision; first real run needs spend approval | spend approval |
| Video generation, durable processing, playable previews | BUILT (doubles); hosted proof NOT done | Veo adapter, quotes, worker, preview delivery; single-job packet in #271 | verified Veo price (not obtained), spend ledger migrated, Fonzo entitlement ≥ 5 credits, founder spend approval | single-job run |
| Production Hybrid UGC compositor | **NEW (H2 mostly delivered)** | `ffmpegHybridCompositor.js` + tests | worker image must ship ffmpeg + bubblewrap + a licensed font and pass the toolchain self-test; AI storyboard generator emitting the schema (H1, GAP); product decision "what hybrid produces" recorded below needs founder confirmation; rights/consent wording needs legal; scanner for customer footage | founder H0 decision |
| Voiceover | **GAP (partial)** | compositor muxes a supplied audio track only | text-to-speech provider choice, price/ledger class, voice-rights and disclosure wording (paid provider: nothing was called) | founder decision |
| Captions, scene composition, product footage | **NEW** (in compositor) | compositor tests | WEB storyboard review UI (none exists: 0 files) | H5 |
| Creative quality inspection and brand consistency | BUILT structural (`imageInspection`, `videoInspection`, platform suitability) + **NEW text policy** | `brandConsistency.js` | semantic image/video brand-fit remains human review (no automated visual brand model exists or is claimed) | review step stays mandatory |
| Credit accounting and provider-spend enforcement | BUILT source; **not applied** | `provider-spend` + 39/39 PostgreSQL suite (#271) | apply migration `20261115120000` (founder-approved, Sprint10C HOLD), operator seeding, estimate authority | migration approval |
| Calendar, editing, revisions, approvals | BUILT; bridge-gated | `workspaceCalendar.js`, review/approval routes, copy revisions in A2 profile | A2 shift; WEB manifest `stage=a2` | A2 approval |
| Genie recommendations choose text/image/video/UGC | **NEW** | `creativeMix.js`, `contentPlan({mix})` | wire the selector into the recommendation route output and Studio (GAP: `goalRecommendation.js` still returns text suggestions; changing its contract needs its own registry/migration review) | follow-up PR |
| Seven-day Fonzo plan (7 posts, 5 images incl. key visual, 3 videos) | **PREP, zero spend** | CLI + tests | real Fonzo Brand Brain (private) and the A1-created campaign; start date | run after A1 campaign exists |

## 4. Product decision recorded for the compositor (needs founder confirmation, H0)
"Hybrid" here means: the customer's own clip, trimmed and framed for the platform, with burned captions, a brand accent, an optional product card and an optional supplied voiceover. AI-generated scenes around the clip (H3) and music are **out of this change** (music needs a separate rights decision; generated sections need the spend ledger). Footage and font rights: the font path is configuration — the worker image must bundle a font with a licence that permits embedding in generated video; no font is bundled by this change.

## 5. Dependency chain to the complete journey
`A1 smoke (corrected runner) → A1 shift → Fonzo Brand Brain + ONE campaign → A2 (drafts, copy, review, calendar) → WEB manifest stage a1/a2` is the text-and-planning spine. In parallel: `spend ledger migration → single-job Veo proof → image/video spend enablement`; `E4 scanner → asset library intake → hybrid source clips`; `H1 storyboard generator → compositor in worker image → H5 Studio review → H6 hosted acceptance`. Public/paid launch stays NO-GO; Sprint10C HOLD; second-identity isolation stays mandatory before admission.

## 6. Hosted acceptance commands (prepared; none executed)
1. Offline (anyone, CI): `node --test test/creative-mix.test.js test/ffmpeg-hybrid-compositor.test.js test/campaign-content-plan.test.js` then `npm test`.
2. Zero-spend plan for the real brand (private files, local): `node scripts/creative/fonzo-week-plan.js --brand ~/.bg-private/fonzo-brand.json --campaign ~/.bg-private/fonzo-campaign.json --start <Monday> --credits <balance> --price-image <n> --price-video <n> --out ~/.bg-private/fonzo-week.json` — prices must be the server-published execution-class prices; the script refuses a budget without them.
3. E4: execute the packet in `BG_COMMERCIAL_LAUNCH_CLOSURE_02.md` §1 (`a2-scanner-gate.sh pre`, five-check probe, post).
4. Spend ledger: the migration packet in the same document §R2-2 (disposable rehearsal first).
5. Single-job video: §R2-3 (needs the verified price and a founder spend record).
6. Compositor toolchain readiness in the worker image (read-only): `ffmpeg -hide_banner -filters | grep -E 'drawtext|concat'`, `bwrap --version`, font present at the configured path, then run `node --test test/ffmpeg-hybrid-compositor.test.js` inside that image.
7. Hybrid hosted acceptance (H6): one rights-attested clip, one quote, one confirmation, desktop and phone playback, ledger reconciliation — only after H1-H5.

## 7. Rollback
All additions are source-only and unreferenced by any deployed wiring: reverting the PR (or not merging it) restores the previous state exactly; the optional `mix` parameter is absent in every existing call. When activated later: the compositor is constructed only behind an explicit flag (remove it to disable), jobs it cannot run stay recoverable (`COMPOSITOR_SANDBOX_UNAVAILABLE`), and no migration is involved. No data, secret, IAM, traffic or schema change is part of this work.

## 8. Realistic estimates (engineering days, reconciled with `R2-6`)
| Work | Remaining | Note |
|---|---|---|
| A1/A2 activation (bridge + WEB manifest) | 1.5-2 d engineering, ≈ 2.5 h founder | gated on smoke PASS and approvals |
| E4 hosted acceptance | 1.5 d, 1.5 h founder | daemon sidecar not built |
| Spend ledger rehearsal/migration/seeding | 1.5 d, 1 h | |
| Single-job video proof | 0.5 d, 1 h | needs verified price |
| Hybrid UGC | **9-11 d** (was 14-16): H2 delivered here; remaining H1 storyboard generator (2 d), worker-image toolchain and golden files (1-2 d), H3 generated sections (3 d), H4 credit class (1 d), H5 Studio review (3 d), H6 acceptance (2 d + footage) | depends on H0 |
| Voiceover (TTS integration) | 3-4 d after provider and rights decision | |
| Genie format selection wired into recommendations and Studio | 2-3 d | |
| Thumbnails and asset-library polish | 2 d | |
First complete Fonzo creative journey (text + image + video, no hybrid): ≈ 10-12 engineering days after A1 acceptance, dominated by external gates (E4 daemon, price verification, approvals). Hybrid UGC adds the 9-11 days above.
