# BG-RELEASE08 — Founder execution sequence (A0 → A1 → A2 → WEB)

Status: SOURCE PREPARATION ONLY. Nothing here has been run against cloud. No approval records are issued by this document. Independent A0 delta acceptance (API #270 head `d0d3463c`) and `EV_BRIDGE_RECONCILIATION` remain OUTSTANDING; A1 must not start before both are recorded in Mission Control #191. Public and paid launch remain NO-GO; Sprint10C HOLD; E3/D5 deferred.

## Design

A1 and A2 are bridge-only stages built on the reviewed A0 mechanics. The API stays on the accepted tagged revision (`a0-dfd49116`, non-serving); only bridge traffic ever shifts. Each stage deploys a tagged **no-traffic** bridge revision from the accepted bridge image (`…@sha256:5cfdc9a2…1667f`), smokes the tag, and shifts only on explicit confirmation. Rollback returns to the previous stage's revision with an exact readback; a failed recovery writes an INDETERMINATE lock that blocks every further step.

| Stage | Bridge permissions enabled (all others false) | Founder can |
|---|---|---|
| A0 | none (workspace read profile) | sign in, read Fairway workspace |
| A1 | founder onboarding, recommendations, campaign root (Fonzo tuple + campaign body hash pinned) | save Fonzo Brand Brain, get recommendations, create ONE campaign and its content plan |
| A2 | A1 + draft workflow (four pins incl. campaign id) + copy editing | create/edit drafts, copy-edit, review, approve, schedule on the calendar |

Reused unchanged: `a0-lib.sh` (generated from `a0-deploy.sh`), smoke route checks (generated from `a0-smoke.sh`), `validate-founder-campaign-release.js` (A1), `validate-founder-release04.js` profile `draft_connections` (A2), `hash-founder-campaign-body.js`. Generated files are reproducibility-tested.

Preserved: Fairway workspace/campaign receipts are never written by A1/A2 (Fonzo tenant hash must equal the owner tenant, project/brand must differ from Fairway, smoke asserts the recorded Fonzo project fingerprint). Additional-workspace, bootstrap, uploads, generation and the unpinned draft path are asserted CLOSED by smoke.

## Sequence and approval checkpoints

| # | Step | Command / action | Approval boundary (founder) |
|---|---|---|---|
| 0 | Close outstanding evidence | independent A0 delta review; `EV_BRIDGE_RECONCILIATION` comment on #191 | Both recorded in #191 |
| 1 | A0 execute | `a0-founder-run.sh` (existing runner, unchanged) | A0 approval/scope/rollback/reconciliation/tag comments; confirm shift |
| 2 | WEB A0 | merge WEB #95 only after A0 live; run staging workflow with `stage=a0`-equivalent existing profile | merge approval |
| 3 | A1 prepare | `profile-founder-run.sh A1 prepare` (hidden prompts; writes private mode-600 env + manifest) | THREE new distinct #191 comments: `EV_PROFILE_APPROVAL`, `EV_PROFILE_SCOPE`, `EV_PROFILE_ROLLBACK` |
| 4 | A1 run | `… A1 run` (template check, no-traffic deploy, smoke) — stops before shift | none further |
| 5 | A1 shift | `… A1 shift` (types the new revision name) | explicit confirm |
| 6 | A1 WEB | staging workflow `stage=a1` (capabilities: founderCampaignRoot, contentPlan) | merge/run approval |
| 7 | **Founder checkpoint A1** | save Brand Brain, one recommendation, create ONE campaign | founder confirms campaign exists; record campaign id |
| 8 | A2 prepare | `… A2 prepare` (campaign id from step 7) | SIX new distinct comments: the three above plus `EV_DRAFT_APPROVAL`, `EV_DRAFT_BINDING`, `EV_DRAFT_ROLLBACK` |
| 9 | A2 run / shift | `… A2 run`, then `… A2 shift` | explicit confirm |
| 10 | A2 WEB | staging workflow `stage=a2` (full four capabilities) | merge/run approval |
| 11 | **Founder checkpoint A2** | content items, copy edit, review, approve, schedule | founder confirms; real Fonzo campaign managed |

Rollback at any stage: `… <A1|A2> rollback`. Evidence reuse across A0/A1/A2 is refused by the runner.

## Separate dependencies (NOT removed; tracked as A2b)

- **Scanner / asset intake** (E4): the accepted `fonzo_a2` validator mandates asset intake. A2 here intentionally omits it; media upload needs the intake profile, scanner evidence and its own approval.
- **Social connections** (LinkedIn etc.) and **video** (E3/D5 deferred): excluded, flags stay false. The WEB `socialConnections` / `mediaIntake` capabilities need a later `stage=a2b` extension.
- Agreed launch requirements (scanner, social) therefore remain open items for public launch; none is silently dropped.

## Remaining time and blockers

- Source: stacked draft PRs (API runner, WEB stage-aware gate) — hosted CI is the last step.
- Execution after unblock: A1 ≈ 1 founder session (3 comments + 2 confirms), A2 ≈ 1 session (6 comments + 2 confirms), plus WEB merges.
- Blockers: (1) independent A0 delta acceptance (Codex unavailable on the plan); (2) `EV_BRIDGE_RECONCILIATION`; (3) every cloud step needs founder approval comments; (4) A2b scanner/social for full launch.
