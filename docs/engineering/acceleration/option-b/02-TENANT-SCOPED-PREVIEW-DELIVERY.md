# Option B — private, authenticated, tenant-scoped seven-slide preview delivery (PROPOSAL, no code activated)

## Requirement
A prospect/customer sees only their own seven-slide preview, only when authenticated, never via a guessable or public URL.

## Proposed design
- **Authorisation:** reuse the existing authenticated tenant context; preview rows carry `tenant_id` and an owning `lead_id`; every read goes through a tenant-scoped query (RLS on the table, `FORCE ROW LEVEL SECURITY`, same pattern as the early-access tables).
- **Delivery:** the API returns a short-lived (suggest ≤5 min) signed, single-tenant, single-object URL, or streams through the API. No public bucket, no listing, no directory index.
- **Headers:** `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, `Content-Disposition` fixed, `Referrer-Policy: no-referrer`.
- **Identifiers:** opaque random ids; cross-tenant id returns the same 404 as a missing id (no existence oracle).
- **Audit:** log tenant, object id, outcome only; never log the signed URL or email.
- **Expiry:** previews follow the same retention purpose as the lead.

## Negative tests required before acceptance
Unauthenticated → 401; authenticated tenant B requesting tenant A object → 404 (identical body/timing class to missing); expired signature → 403; tampered signature → 403; path traversal / listing → 404; response lacks public cache headers; logs contain no URL or email.

## Not decided
Exposure of previews to prospects at all (founder), storage backend, URL TTL. Nothing here is activated, and no paid generation is involved.
