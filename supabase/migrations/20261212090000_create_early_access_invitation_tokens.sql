-- BG-ACC11 (proposed 48th migration, NOT applied anywhere): single-use invitation redemption tokens for Option B early access.
-- Only the SHA-256 of a token is stored. Issuing never sends anything; delivery is an operator action outside the database.
-- No token lifetime default exists here: the operator must pass an explicit expiry (a founder decision).
BEGIN;
CREATE TABLE public.early_access_invitation_tokens (
  invitation_id uuid PRIMARY KEY REFERENCES public.early_access_invitations(id) ON DELETE CASCADE,
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  redeemed_at timestamptz,
  CHECK (expires_at > issued_at AND expires_at <= issued_at + interval '30 days'),
  CHECK (redeemed_at IS NULL OR (redeemed_at >= issued_at AND redeemed_at <= expires_at))
);

CREATE FUNCTION public.early_access_invitation_token_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $guard$
DECLARE inv_status text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT status INTO inv_status FROM public.early_access_invitations WHERE id = NEW.invitation_id;
    IF inv_status IS DISTINCT FROM 'approved' THEN
      RAISE EXCEPTION 'a token can only be issued for an approved invitation';
    END IF;
    IF NEW.redeemed_at IS NOT NULL THEN RAISE EXCEPTION 'a token cannot be issued already redeemed'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.invitation_id <> OLD.invitation_id OR NEW.token_hash <> OLD.token_hash OR NEW.issued_at <> OLD.issued_at OR NEW.expires_at <> OLD.expires_at THEN
    RAISE EXCEPTION 'invitation token identity is immutable';
  END IF;
  IF OLD.redeemed_at IS NOT NULL THEN RAISE EXCEPTION 'invitation token is single-use'; END IF;
  RETURN NEW;
END $guard$;
CREATE TRIGGER early_access_invitation_token_guard BEFORE INSERT OR UPDATE ON public.early_access_invitation_tokens
  FOR EACH ROW EXECUTE FUNCTION public.early_access_invitation_token_guard();

ALTER TABLE public.early_access_invitation_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.early_access_invitation_tokens FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.early_access_invitation_tokens FROM PUBLIC;
REVOKE ALL ON FUNCTION public.early_access_invitation_token_guard() FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON public.early_access_invitation_tokens FROM %I', r);
    END IF;
  END LOOP;
END $$;
-- Only the operator role; the public intake runtime role has no access. No DELETE: expiry is by lapse, removal by the invitation/lead cascade.
GRANT SELECT, INSERT, UPDATE (redeemed_at) ON public.early_access_invitation_tokens TO bizgenie_early_access_ops;
CREATE POLICY early_access_ops_invitation_tokens ON public.early_access_invitation_tokens TO bizgenie_early_access_ops USING (true) WITH CHECK (true);
COMMIT;
