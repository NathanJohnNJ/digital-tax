-- Immutable evidence for Individual Losses API v7.0 Sandbox attempts.
-- Apply through the project migration process before enabling the losses routes.
CREATE TABLE public.record_losses_submissions (
  id uuid PRIMARY KEY,
  user_id bigint NOT NULL,
  record_business_id uuid NOT NULL,
  tax_year char(7) NOT NULL CHECK (tax_year ~ '^[0-9]{4}-[0-9]{2}$'),
  operation text NOT NULL CHECK (operation IN ('put', 'delete')),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  request_key char(64) NOT NULL,
  outcome text NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending', 'succeeded', 'failed', 'unknown')),
  hmrc_status integer,
  hmrc_correlation_id text,
  hmrc_response jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT losses_submission_business_owner_fkey FOREIGN KEY (record_business_id, user_id)
    REFERENCES public.record_businesses(id, user_id) ON DELETE RESTRICT
);
CREATE INDEX losses_submission_owner_business_year_idx
  ON public.record_losses_submissions (user_id, record_business_id, tax_year, created_at DESC);
ALTER TABLE public.record_losses_submissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.record_losses_submissions FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.record_losses_submissions TO service_role;
