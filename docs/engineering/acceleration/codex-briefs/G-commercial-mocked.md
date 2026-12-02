# Lane G (Codex): commercial readiness with mocked payments — owns `src/billing/*` config and fixtures, WEB pricing/legal pages
1. Catalogue and entitlement **configuration schema and fixtures** (no live Stripe objects, no live keys, no network): plan, amount, currency, period, credits, terms/refund URLs, tax wording, approval source; refuse malformed, mismatched, expired or unapproved records (reuse the existing launch-catalogue tests).
2. **Mocked checkout/webhook/entitlement flows** (signed fixture events, replay protection, one grant per paid invoice, failed-payment grace, cancellation at period end, live-mode key refused) as deterministic tests.
3. **Credit price configuration for the new execution classes** as a configuration surface only (values UNRESOLVED and absent by default).
4. Pricing/terms/privacy/refund **page scaffolding** with placeholders marked UNAPPROVED; VAT handling as configuration.
No price, VAT or legal wording may be invented: every undecided value is explicit and blocks activation. Deliverables: draft PRs, `lanes/G.md`.
