-- SOURCE ONLY / PROPOSED 47th migration (BG-ACC07). Founder approval, a restored-copy rehearsal and a separate migration approval are required before applying anywhere shared.
-- Re-versioned from 20261126140000 so the accepted 46-file prefix and its seven draft hashes are untouched (append-only).
-- No lead, invitation approval or retention data is seeded. Two structural stage rows (limits 10 and 20, both UNAPPROVED) are inserted.
BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('early-access.schema.v1', 0));

DO $roles$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['bizgenie_early_access_runtime', 'bizgenie_early_access_ops'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      BEGIN
        EXECUTE format('CREATE ROLE %I NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', r);
      EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
      END;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolcanlogin OR rolreplication OR rolinherit)) THEN
      RAISE EXCEPTION 'Existing early-access role % is incompatible', r;
    END IF;
  END LOOP;
END $roles$;

CREATE TABLE public.early_access_leads (
  id uuid PRIMARY KEY,
  work_email text NOT NULL UNIQUE,
  profile jsonb NOT NULL,
  intention text NOT NULL CHECK (intention IN ('early_access', 'founding_customer')),
  received_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  preview_draft jsonb,
  CHECK (expires_at > received_at)
);
CREATE INDEX early_access_leads_expiry ON public.early_access_leads (expires_at);

CREATE TABLE public.early_access_receipts (
  submission_id text PRIMARY KEY,
  reference_id text NOT NULL UNIQUE,
  lead_id uuid NOT NULL REFERENCES public.early_access_leads(id) ON DELETE CASCADE,
  fingerprint text NOT NULL,
  intention text NOT NULL CHECK (intention IN ('early_access', 'founding_customer')),
  marketing_consent boolean NOT NULL,
  consent jsonb NOT NULL,
  attribution jsonb NOT NULL,
  received_at timestamptz NOT NULL
);
CREATE INDEX early_access_receipts_lead ON public.early_access_receipts (lead_id);

CREATE TABLE public.early_access_rate_buckets (
  client_hash text NOT NULL,
  window_start timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL CHECK (attempts > 0),
  PRIMARY KEY (client_hash, window_start)
);
CREATE INDEX early_access_rate_expiry ON public.early_access_rate_buckets (expires_at);

ALTER TABLE public.early_access_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.early_access_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.early_access_rate_buckets ENABLE ROW LEVEL SECURITY;

-- Invitation staging. Recording a row NEVER sends anything; sending is an operator action outside the database.
CREATE TABLE public.early_access_invitation_stages (
  stage smallint PRIMARY KEY CHECK (stage IN (1, 2)),
  cumulative_limit integer NOT NULL,
  approval_ref text,
  approved_at timestamptz,
  CHECK ((stage = 1 AND cumulative_limit = 10) OR (stage = 2 AND cumulative_limit = 20)),
  CHECK ((approval_ref IS NULL) = (approved_at IS NULL)),
  CHECK (approval_ref IS NULL OR approval_ref ~ '^https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/issues/[0-9]+#issuecomment-[0-9]+$')
);
INSERT INTO public.early_access_invitation_stages (stage, cumulative_limit) VALUES (1, 10), (2, 20);

CREATE TABLE public.early_access_invitations (
  id uuid PRIMARY KEY,
  lead_id uuid NOT NULL UNIQUE REFERENCES public.early_access_leads(id) ON DELETE CASCADE,
  stage smallint NOT NULL REFERENCES public.early_access_invitation_stages(stage),
  status text NOT NULL CHECK (status IN ('selected', 'approved', 'sent', 'accepted', 'declined', 'withdrawn')),
  selected_at timestamptz NOT NULL,
  status_updated_at timestamptz NOT NULL,
  CHECK (status_updated_at >= selected_at)
);
CREATE INDEX early_access_invitations_stage ON public.early_access_invitations (stage, status);

CREATE FUNCTION public.early_access_invitation_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $guard$
DECLARE lim integer; active integer; approved_ts timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('early-access.invitations', 0));
  IF TG_OP = 'UPDATE' AND (NEW.lead_id <> OLD.lead_id OR NEW.stage <> OLD.stage OR NEW.selected_at <> OLD.selected_at) THEN
    RAISE EXCEPTION 'early-access invitation identity is immutable';
  END IF;
  SELECT cumulative_limit, approved_at INTO lim, approved_ts FROM public.early_access_invitation_stages WHERE stage = NEW.stage;
  IF NEW.status IN ('approved', 'sent', 'accepted') AND approved_ts IS NULL THEN
    RAISE EXCEPTION 'early-access invitation stage % is not approved', NEW.stage;
  END IF;
  IF NEW.status NOT IN ('declined', 'withdrawn') THEN
    SELECT count(*) INTO active FROM public.early_access_invitations
      WHERE status NOT IN ('declined', 'withdrawn') AND id <> NEW.id;
    IF active + 1 > lim THEN
      RAISE EXCEPTION 'early-access invitation cumulative limit % reached', lim;
    END IF;
  END IF;
  RETURN NEW;
END $guard$;
CREATE TRIGGER early_access_invitation_guard BEFORE INSERT OR UPDATE ON public.early_access_invitations
  FOR EACH ROW EXECUTE FUNCTION public.early_access_invitation_guard();

CREATE FUNCTION public.early_access_stage_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $guard$
BEGIN
  IF NEW.stage <> OLD.stage OR NEW.cumulative_limit <> OLD.cumulative_limit THEN
    RAISE EXCEPTION 'early-access stage definition is immutable';
  END IF;
  IF OLD.approved_at IS NOT NULL AND (NEW.approval_ref IS DISTINCT FROM OLD.approval_ref OR NEW.approved_at IS DISTINCT FROM OLD.approved_at) THEN
    RAISE EXCEPTION 'early-access stage approval is write-once';
  END IF;
  IF NEW.stage = 2 AND NEW.approved_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.early_access_invitation_stages WHERE stage = 1 AND approved_at IS NOT NULL) THEN
    RAISE EXCEPTION 'stage 2 requires an approved stage 1';
  END IF;
  RETURN NEW;
END $guard$;
CREATE TRIGGER early_access_stage_guard BEFORE UPDATE ON public.early_access_invitation_stages
  FOR EACH ROW EXECUTE FUNCTION public.early_access_stage_guard();

ALTER TABLE public.early_access_invitation_stages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.early_access_invitations ENABLE ROW LEVEL SECURITY;
-- Audit evidence for retention and verified subject deletion. Holds NO personal data (lead ids are random uuids with no foreign key, so a deleted lead leaves only its id).
CREATE TABLE public.early_access_deletion_requests (
  id uuid PRIMARY KEY,
  lead_id uuid NOT NULL,
  verified_by text NOT NULL CHECK (length(verified_by) BETWEEN 1 AND 120),
  verification_ref text NOT NULL CHECK (length(verification_ref) BETWEEN 1 AND 200),
  requested_at timestamptz NOT NULL,
  executed_at timestamptz,
  receipts_deleted integer,
  invitations_deleted integer,
  CHECK ((executed_at IS NULL) = (receipts_deleted IS NULL) AND (executed_at IS NULL) = (invitations_deleted IS NULL))
);
CREATE TABLE public.early_access_retention_runs (
  id uuid PRIMARY KEY,
  run_at timestamptz NOT NULL,
  deleted_leads integer NOT NULL CHECK (deleted_leads >= 0),
  deleted_rate_buckets integer NOT NULL CHECK (deleted_rate_buckets >= 0)
);
REVOKE ALL ON public.early_access_leads, public.early_access_receipts, public.early_access_rate_buckets,
  public.early_access_invitation_stages, public.early_access_invitations,
  public.early_access_deletion_requests, public.early_access_retention_runs FROM PUBLIC;
DO $revoke$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON public.early_access_leads, public.early_access_receipts, public.early_access_rate_buckets, public.early_access_invitation_stages, public.early_access_invitations, public.early_access_deletion_requests, public.early_access_retention_runs FROM %I', r);
    END IF;
  END LOOP;
END $revoke$;
REVOKE ALL ON FUNCTION public.early_access_invitation_guard(), public.early_access_stage_guard() FROM PUBLIC;

ALTER TABLE public.early_access_leads FORCE ROW LEVEL SECURITY;
ALTER TABLE public.early_access_receipts FORCE ROW LEVEL SECURITY;
ALTER TABLE public.early_access_rate_buckets FORCE ROW LEVEL SECURITY;
ALTER TABLE public.early_access_invitation_stages FORCE ROW LEVEL SECURITY;
ALTER TABLE public.early_access_invitations FORCE ROW LEVEL SECURITY;


CREATE FUNCTION public.early_access_deletion_request_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $guard$
BEGIN
  IF NEW.lead_id <> OLD.lead_id OR NEW.verified_by <> OLD.verified_by OR NEW.verification_ref <> OLD.verification_ref OR NEW.requested_at <> OLD.requested_at OR OLD.executed_at IS NOT NULL THEN
    RAISE EXCEPTION 'early-access deletion request evidence is immutable once recorded';
  END IF;
  RETURN NEW;
END $guard$;
CREATE TRIGGER early_access_deletion_request_guard BEFORE UPDATE ON public.early_access_deletion_requests
  FOR EACH ROW EXECUTE FUNCTION public.early_access_deletion_request_guard();
ALTER TABLE public.early_access_deletion_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.early_access_deletion_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE public.early_access_retention_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.early_access_retention_runs FORCE ROW LEVEL SECURITY;

-- Least privilege. The public route can only capture; the operator role handles retention, deletion and staged invitations.
GRANT USAGE ON SCHEMA public TO bizgenie_early_access_runtime, bizgenie_early_access_ops;
GRANT SELECT, INSERT, UPDATE ON public.early_access_leads TO bizgenie_early_access_runtime;
GRANT SELECT, INSERT ON public.early_access_receipts TO bizgenie_early_access_runtime;
GRANT SELECT, INSERT, UPDATE ON public.early_access_rate_buckets TO bizgenie_early_access_runtime;
GRANT SELECT, DELETE ON public.early_access_leads TO bizgenie_early_access_ops;
GRANT SELECT ON public.early_access_receipts TO bizgenie_early_access_ops;
GRANT SELECT, DELETE ON public.early_access_rate_buckets TO bizgenie_early_access_ops;
GRANT SELECT ON public.early_access_invitation_stages TO bizgenie_early_access_ops;
GRANT UPDATE (approval_ref, approved_at) ON public.early_access_invitation_stages TO bizgenie_early_access_ops;
GRANT SELECT, INSERT, UPDATE (status, status_updated_at) ON public.early_access_invitations TO bizgenie_early_access_ops;

CREATE POLICY early_access_runtime_leads ON public.early_access_leads TO bizgenie_early_access_runtime USING (true) WITH CHECK (true);
CREATE POLICY early_access_runtime_receipts ON public.early_access_receipts TO bizgenie_early_access_runtime USING (true) WITH CHECK (true);
CREATE POLICY early_access_runtime_rate ON public.early_access_rate_buckets TO bizgenie_early_access_runtime USING (true) WITH CHECK (true);
CREATE POLICY early_access_ops_leads ON public.early_access_leads TO bizgenie_early_access_ops USING (true) WITH CHECK (true);
CREATE POLICY early_access_ops_receipts ON public.early_access_receipts TO bizgenie_early_access_ops USING (true) WITH CHECK (true);
CREATE POLICY early_access_ops_rate ON public.early_access_rate_buckets TO bizgenie_early_access_ops USING (true) WITH CHECK (true);
CREATE POLICY early_access_ops_stages ON public.early_access_invitation_stages TO bizgenie_early_access_ops USING (true) WITH CHECK (true);
CREATE POLICY early_access_ops_invitations ON public.early_access_invitations TO bizgenie_early_access_ops USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE (executed_at, receipts_deleted, invitations_deleted) ON public.early_access_deletion_requests TO bizgenie_early_access_ops;
GRANT SELECT, INSERT ON public.early_access_retention_runs TO bizgenie_early_access_ops;
CREATE POLICY early_access_ops_deletions ON public.early_access_deletion_requests TO bizgenie_early_access_ops USING (true) WITH CHECK (true);
CREATE POLICY early_access_ops_retention_runs ON public.early_access_retention_runs TO bizgenie_early_access_ops USING (true) WITH CHECK (true);
-- No role membership is granted: an operator must separately approve a dedicated login's SET ROLE.

COMMIT;
