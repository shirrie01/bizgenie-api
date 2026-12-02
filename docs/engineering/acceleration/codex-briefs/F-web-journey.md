# Lane F (Codex): WEB and the offline customer journey — WEB repo (`shirrie01/bizgenie-web`), owns `src/premium/*`, `src/intel/*`, journey harness
1. Offline synthetic **onboarding -> campaign -> content -> calendar** journey against **mocked API contracts** (`docs/contracts/acc-01/*` and existing contracts): deterministic fixtures, accessibility checks, no network, no live backend.
2. **Growth Centre -> API:** read server experiment results; show the server's observational outcome; never present a device-local result as server-verified; keep the browser planner labelled as local.
3. **Insights/recommendations:** customer-visible recommendations only; evidence class and provenance displayed (verified / customer-attested / estimated suitability / simulated, never merged); no hidden scores; no automated decisions.
4. **Creative screens** for stills, carousels, audio and quality assessment (criteria and reasons visible, advisory only) built against the contracts of Lanes B and D with mocked data; **Reference Studio** screens (upload with rights/use-scope/consent fields, fingerprint review, treatment view) against Lane C contracts.
5. Mocked **payment and entitlement** screens (no Stripe network calls).
Deliverables: draft PRs in the WEB repo, tests, `lanes/F.md` in the API repo docs via a PR note to the captain.
