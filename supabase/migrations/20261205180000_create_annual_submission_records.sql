-- Durable evidence for Sandbox self-employment annual submission attempts.
CREATE TABLE public.record_annual_submissions (
  id uuid PRIMARY KEY,
  user_id bigint NOT NULL,
  record_business_id uuid NOT NULL,
  tax_year char(7) NOT NULL CHECK (tax_year ~ '^[0-9]{4}-[0-9]{2}$'),
  payload jsonb NOT NULL,
  request_key char(64) NOT NULL,
  outcome text NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending', 'succeeded', 'failed', 'unknown')),
  hmrc_status integer,
  hmrc_correlation_id text,
  hmrc_response jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT annual_submission_business_owner_fkey FOREIGN KEY (record_business_id, user_id)
    REFERENCES public.record_businesses(id, user_id) ON DELETE RESTRICT
);
CREATE INDEX annual_submission_owner_business_year_idx
  ON public.record_annual_submissions (user_id, record_business_id, tax_year, created_at DESC);
ALTER TABLE public.record_annual_submissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.record_annual_submissions FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.record_annual_submissions TO service_role;
