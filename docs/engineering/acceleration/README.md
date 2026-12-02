# BG-ACCELERATION-01 — source-only engineering baseline, ownership and frozen contracts (Sweep 1, 2-3 Dec 2026)
Founder mandate: reviewed **source** package and offline synthetic founder rehearsal by 9 Dec 2026. Draft PRs and isolated integration branches only; **no merge to main**, no deployment, no live migration, no secrets/IAM, no Cloud Run, no paid call, no live Stripe, no publication. A0/A1 locked, A2 HOLD. The $2 Cloud Run diagnostic and GBP 25 paid allowance are **not approved**. Every workstream reports exact source SHA, CI evidence, independent reviewer verdict and remaining deficiencies. The 67-82 day roadmap is not declared complete by this sprint. All 18 mandatory BG-CI requirements are preserved.
## 1. Pinned baseline
| Item | Pin |
|---|---|
| Canonical main | `ad6ddc1acba02eb58eb4e2fb2d9a662bae87900b` (#277 merged) |
| #282 sandbox fix | `f68c30f0425a10f67f148dfe32a6952336481d6d` |
| #281 probe + Cloud Run plan (not executed) | `565358e68f94033e58ccebe13ce89ee4b30a7527` |
| #275 compositor (base of #279) | `288de6808aef6129baa464e82a3e52067d178fb1` |
| #279 hero packshot | `1d4d43db1cf4348cb8996a11bd3a8b850cbb4fb5` |
| #283 Creative Intelligence Phase 0 | `b9e70cc572da3bdfda83d981dfbb8b3347755adf` |
| #278 quality gate (draft, not in IC-0) | `ac7cb653f0f3307c9fef34cb449572ffff2473e9` |
| #280 consolidation docs (not in IC-0) | `8f348b687b76f65f0b64793b462c897bfc263d20` |
Integration candidate **IC-0** = `integration/acc-01`: main + #282 + #281 + #279 (includes #275) + #283, merged without conflicts; its head and CI are recorded in the Sweep 1 checkpoint. Every lane branch is cut from IC-0 and opens a **draft PR whose base is `integration/acc-01`**.
## 2. Lanes and exclusive ownership (one owner per file; the integration captain alone edits shared files)
Integration captain (single, API repo): Claude Code. Shared files: `index.js`, `src/activation/*`, `src/generation-quotes/{service,jobs,worker}.js`, `package.json`, `.github/workflows/*`, migration ordering and `docs/engineering/acceleration/*`. Other lanes deliver factories and tests only and request shared-file changes through the captain (a note in the PR). WEB repo shared files are captained by Codex.
| Lane | Implementer | Owns (exclusive) | Reviewer lane |
|---|---|---|---|
| A Media/sandbox | Claude | `src/media/hardenedSandbox.js` (new), `src/generation-quotes/ffmpegHybridCompositor.js`, `src/media/video*.js`, `Dockerfile`, `runtime/*`, `scripts/staging/*` | R1 security |
| B Quality/treatment/DNA | Claude | `src/quality/*`, `src/treatment/*` (new), `src/creative-intelligence/schema.js`, `docs/product/*` | R1 security, R2 contract |
| C Intake/Reference Studio/fingerprint | Claude | `src/media-intake/*`, `src/reference-studio/*` (new), `scripts/ci/*`, new migrations in the C range | R1 security |
| D Creative stills/audio | Claude | `src/media/still*.js`, `src/media/carousel*.js`, `src/audio-generation/*`, `src/media/audio*.js` (all new) | R2 contract |
| E Intelligence integration | Codex | `src/learning-persistence/*`, `src/creative-intelligence/{service,growth,router}.js`, `src/campaigns/{engagementIntelligence,measurementRegistry}.js`, `src/performance-evidence/*` | independent Claude review |
| F WEB / customer journey | Codex | WEB `src/premium/*`, `src/intel/*`, journey harness | independent Claude review |
| G Commercial (mocked payments/entitlements) | Codex | `src/billing/*` config and fixtures, WEB pricing/legal pages | independent Claude review |
Review lanes: **R1** fresh-context security reviewer (sandbox, RLS, privacy, leak guard), **R2** contract/regression reviewer. Codex is the independent assurance of every Claude-authored change; a Claude fresh-context reviewer is an additional lane and is **not** a substitute for the Codex verdict. Security-sensitive Codex-authored changes are cross-reviewed by a Claude fresh-context reviewer.
Migration timestamp ranges (drafts only; **never applied**): A `20261203*`, B `20261204*`, C `20261205*`, D `20261206*`, E `20261207*`, G `20261208*`. The captain fixes final order.
## 3. Rules every lane follows
Reuse before building (`docs/launch/BG_CANONICAL_INTELLIGENCE_RECONCILIATION.md`, `BG_CREATIVE_INTELLIGENCE_02_ARCHITECTURE.md`); new behaviour **default-off**; synthetic fixtures only (no customer, Fonzo or benchmark media); no provider calls; no network beyond package install; no secrets; each PR states exact SHA, tests added, skipped tests, remaining deficiencies; the full suite and the leak guard must pass; a lane never edits another lane's files; two consecutive CI failures stop the lane; a restricted action becomes an approval packet in `docs/engineering/acceleration/approvals/` and the lane continues with permitted work.
## 4. Checkpoints
09:00 and 18:00 UK: one evidence record per workstream (SHA, CI run, tests/skips, reviewer verdict, deficiencies, decisions pending). Mission Control rows are written by the register owner from these records.
