# BG-CREATIVE-QUALITY-GATE-01 — agency-grade acceptance, gap matrix and the first branded Fonzo advertisement (PLAN; nothing generated, nothing spent)

Authority: #191 7329678519 and the founder's agency-grade addendum. Reuses existing contracts: Brand Brain, Stage A/B strategy and originality/source-repetition rejection (`campaigns/generation.js`), approved-claims allowlists, E4 media inspection and rights, customer review/approval/preview-acknowledgement, Hybrid UGC (`HybridCompositionAdapter`, #275 ffmpeg compositor and `brandConsistency`), spend ledger/credits, idempotent jobs. No new agents, no new provider calls.

## 1. Gap matrix (existing vs genuinely missing)
| Area | Exists (source) | Genuinely missing | This change |
|---|---|---|---|
| Copy/scripts/recommendations | Stage A/B validation, evidence anchors, approved-claims allowlist, source-repetition rejection; #275 claims/prohibited-term check (unmerged) | per-asset record of originality and commercial effectiveness; no stored verdict bound to asset version | `evaluate()` record |
| Image/video technical | E4 inspection (codec, size, duration, decode), rights/revocation, private storage | creative/brand judgement; the 24 Nov review: automated quality covers technical safety, not branding/aesthetics | criteria + evaluators |
| Brand/product fidelity | Hybrid pins source identity, rechecks rights; Veo adapter can send reference images but the founder/customer video path currently rejects supplied product images | guaranteed packaging fidelity; hero-packshot compositing | fidelity mode in treatment; composite route |
| Originality/commercial effectiveness | Fairway originality rejection for text only | any gate for visuals/video/audio/CTA; effectiveness | human-evaluated mandatory criteria |
| Publication eligibility | customer approval, preview acknowledgement, manual publication | hard fail / unverified-mandatory blocking record | `eligible` precondition |
| Regeneration | idempotent jobs, credit reserve/release, no provider replay on recovery | explicit consent+budget+attempt ceiling decision | `authoriseRegeneration()` |
| Creative direction | Brand Brain voice; execution brief text | structured treatment (concept, hook, shot list, camera, lighting, edit, sound, CTA, variants) | `validateTreatment()` |
| Thresholds | none found in code; docs require founder browser acceptance of "premium commercial quality" (#178) | founder-approved numeric thresholds | **not invented**: `min_score` null ⇒ unverified ⇒ blocked |
Not found anywhere in the repo: genuine Fonzo packaging assets (BG_FOUNDER_E2E_FINAL_01 §5 "no approved brand-asset library; no genuine Fonzo assets found"). The "Premium product acceptance matrix" cited in #191 6743378006 is not in the repo; the founder/ChatGPT should supply it if it holds thresholds.

## 2. Acceptance record (src/quality/creativeAcceptance.js) — revision 2 after independent review
The first revision let a policy set `mandatory:false` or narrow `applies_to`. Corrected: all ten criteria, the hard-fail set (brand, product, claims, rights, technical), the human-only ceilings and `not_applicable` limits are CONSTANTS in code; a policy may only supply a finite `min_score` in (0,10] and a non-empty evaluator subset within the ceiling, with exact key sets (any extra, missing or contradictory entry invalidates the whole policy). A policy is trusted only if approved (version + approved_by_ref) AND its canonical SHA-256 equals the digest the server pins; evidence carries an integrity digest and the exact subject fingerprint; scores must be finite 0-10; `evaluate()` never throws and `isPublicationEligible()` is false on any doubt. **Threshold reconciliation:** #128, #178, #174, #181, #77 and #191 M10 contain qualitative acceptance only (e.g. #178 "founder browser review accepts premium commercial quality"); the only numeric rule in code is the source-repetition overlap rule in `campaigns/generation.js` (shared-trigram/overlap < 0.7). No numeric score thresholds exist, so none are proposed; the first video's 8.9/10 is a datapoint, not a threshold. The founder approves values, then the policy digest is pinned server-side.

Ten criteria: brand fidelity, product accuracy, audience relevance, commercial creative quality, technical integrity, originality, commercial effectiveness, approved claims, compliance/rights, platform suitability. Eligible only if all mandatory criteria pass with an allowed evaluator (originality, effectiveness, creative quality, brand and product fidelity require **human** evidence), an approved `min_score` and evidence bound to the exact asset version + SHA-256, campaign brief, Brand Brain version, provider and model. Hard-fail criteria (brand, product, claims, rights, technical) cannot be outscored; the aggregate is informational only. Eligibility never replaces customer review/approval.

## 3. First branded Fonzo advertisement — treatment (original; no protected creative copied)
Route (smallest that preserves exact packaging): **Veo generates a packaging-free plate; the real packshot, logo and CTA are applied deterministically.** Veo is never asked to draw the can, logo or typography.
- **Concept "The first crack":** sound-led hook, a hard tab crack in the dark, cold blue rim light, ice and water macro, one continuous slide, hold on the real pack.
- **Beats (8 s, 9:16):** 0-2.5 s crack and mist in darkness (hook within 3 s); 2.5-5.5 s macro slide over condensation and ice (plate, blue backlight, no text/marks); 5.5-8 s pour over ice settles, product reference card and CTA hold in the safe area.
- **Camera/lighting:** 100 mm macro low angle push-in; lateral slide at 50 mm; locked-off 85 mm hold; single hard rim light, cold blue, soft top fill; condensation highlights.
- **Edit/sound:** hard cut on the crack, match-move into the slide, last second held; sparse sub-bass pulse, tab crack/fizz/ice SFX (audio asset must be supplied or generated by a separately approved provider; Veo output is silent).
- **Copy/CTA:** headline and CTA come only from Brand Brain **approved claims** (checked by `brandConsistency`); proposed CTA "Find Fonzo near you" only if distribution claims are approved. Platform variants: TikTok and Reels 9:16 (8 s), later 4:5/1:1 re-crops.
- **Plate prompt skeleton (to be locked, hash recorded):** "no can, no bottle, no text, no logos, no hands; dark studio, cold blue rim light, crushed ice and cold water, slow macro push-in, fine condensation, vertical 9:16, 4 s" (×2 plates for 8 s, or one 8 s plate).
- **Cost:** one 4 s plate ≈ $0.32 at the verified Fast video-only list price (two plates ≈ $0.64), five credits each under the existing profile; separate spend approval, one attempt each, no automatic regeneration.
- **Known compositor limit (honest):** the #275 compositor applies a corner **product-reference card**, captions and accent bar; a centred, animated hero packshot is **not** implemented (≈1 day, needs founder go-ahead). First deliverable can ship with the card + CTA; hero composite is the upgrade.

## 4. Assets the founder must supply (none found in the repo)
1. Fonzo Blue Raspberry **packshot**: front, high-resolution PNG with alpha, true colours, plus 2 angles if available; the actual can/bottle dimensions.
2. **Logo** (SVG/PNG alpha), brand colour codes and typeface names/licences.
3. Written **rights attestation** for each asset, registered through the existing intake/E4 path (or approved manual asset record).
4. **Approved claims** and prohibited terms for the Brand Brain, CTA wording, distribution/availability wording.
5. Decision on **sound** (music/voiceover source and rights) and sign-off of the **numeric thresholds** (policy.version / approved_by_ref).

## 5. Next bounded actions
(a) Founder runs the read-only schema diagnostic (see PR "poll response fix"); (b) founder supplies the assets above; (c) review of this treatment/policy; only then (d) one separately approved plate generation. No hosted worker/preview activation is implied.

## 6. Fonzo asset intake checklist (nothing exists in the repo; each row is a founder deliverable)
| # | Asset | Specification | Rights/registration | Acceptance check |
|---|---|---|---|---|
| A1 | Blue Raspberry packshot, front | PNG with alpha (8-bit RGBA), >= 1600 px tall, true colour, clean edges, no shadow baked in unless supplied separately | rights attestation; register via E4/asset intake (scanner, hash recorded) | alpha present; hash recorded; founder confirms colour/proportions against physical pack |
| A2 | Packshot 3/4 angle and top (optional) | same | same | same |
| A3 | Logo | SVG and PNG alpha, clear-space rule | licence/ownership | exact match to brand book |
| A4 | Brand colours, typefaces | hex codes; typeface names and licence for burned text | licence | font file present for the compositor |
| A5 | Approved claims, prohibited terms, CTA wording, availability/distribution wording | into the Brand Brain (versioned) | founder approval | `brandConsistency` clean; Brand Brain version recorded |
| A6 | Sound | licensed music/SFX or a separately approved audio provider; tab crack, fizz, ice | rights attestation | rights recorded; levels checked |
| A7 | Thresholds | founder-approved `min_score` per criterion, policy version/approver | approval comment | policy digest pinned server-side |
## 7. Storyboard and production treatment "The first crack" (8 s, 9:16; two 4 s Veo plates + deterministic layers)
Treatment passes `validateTreatment` (fixture in the tests). Original concept; no protected agency work is copied.
| Time | Shot | Camera / lens | Lighting | Action | Layer |
|---|---|---|---|---|---|
| 0.0-2.5 | Hook: extreme close-up in darkness | 100 mm macro, low angle, slow 20 % push-in | single hard cold-blue rim light | frost-covered ridge breaks, mist escapes (audio crack first, picture 3 frames later) | plate A (no packaging, no text) + SFX |
| 2.5-5.5 | Macro slide | 50 mm eye level, lateral slide left to right | soft top light, edge kicker | condensation beads run, ice shards drift; the frame leaves a clean centre for the product | plate A tail / plate B head |
| 5.5-8.0 | Reveal and hold | 85 mm slight low, locked-off | even gradient backdrop, blue bloom | real packshot rises into the centre (compositor `hero_packshot`, motion `rise`, fade 0.3 s) over settling ice; CTA caption lower third in the last 2 s | plate B + hero packshot + CTA caption + accent bar |
Compositor storyboard (offline fixture shape): shots trimmed from the two plates (total 8.0 s), `hero_packshot {start: 5.5, end: 8.0, motion: "rise", width_fraction: 0.5, center_y: 0.52, fade_seconds: 0.3}`, caption "Find Fonzo near you" 6.0-8.0 only if distribution wording is approved, accent colour from A4. Plate prompts (to be locked and hashed before any approval): "no can, no bottle, no label, no text, no logo, no hands; dark studio, cold blue rim light, crushed ice and cold water, fine condensation, slow macro push-in, clear empty centre, vertical 9:16, 4 s". Edit: hard cut on the crack, match-move into the slide, hold the last second. Sound: sparse sub-bass pulse, tab crack, fizz, ice settle; no melody until the reveal. Platform variants: TikTok and Reels 9:16 8 s; later 4:5 and 1:1 re-crops from the same composition.
Quality evidence required for the exact output (asset version + SHA-256): brand fidelity and product accuracy by a human against the physical pack (hard fail), approved claims (deterministic + human), rights, technical integrity (E4), originality and commercial effectiveness (human), platform suitability, audience relevance, creative quality. Customer review/approval remains separate. Regeneration only through `authoriseRegeneration`.
## 8. Intelligence flywheel and Marketing Gym instrumentation (#191 7330581875, 7330597152) — launch-minimal, nonblocking
Record per asset (privacy-scoped, tenant-owned): asset version/SHA-256, concept and treatment ids, hook type, duration, platform and placement, objective, industry, location, Brand Brain version, provider/model, generation latency, queue wait, cost and credits, per-criterion quality scores and evaluator class, human review outcome, regeneration count; after publication: channel, time, views, watch time, completion, engagement, clicks, leads, conversions, cost, retention. Controlled Marketing Gym (advanced, not on the launch critical path): hypotheses, holdouts, sample-size/confidence rules, correlation vs causal labels, provenance, permissioned Learning Brain (no raw cross-tenant sharing without lawful basis and explicit contractual scope), versioned promotion and rollback of prompt/model/provider/campaign improvements. Nothing here is a claim of a proven moat.
