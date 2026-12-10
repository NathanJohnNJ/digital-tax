-- Versioned, immutable evidence for an annual BSAS adjustment attempt.
-- Apply through the project's migration process before enabling this route.
CREATE TABLE public.bsas_adjustment_submissions (
  id uuid PRIMARY KEY,
  user_id bigint NOT NULL,
  record_business_id uuid NOT NULL,
  tax_year char(7) NOT NULL CHECK (tax_year ~ '^[0-9]{4}-[0-9]{2}$'),
  calculation_id text NOT NULL,
  accounting_basis text NOT NULL CHECK (accounting_basis IN ('cash', 'traditional')),
  quarterly_submission_id uuid NOT NULL,
  source_calculation jsonb NOT NULL,
  payload jsonb NOT NULL,
  adjustment_lines jsonb NOT NULL,
  request_key char(64) NOT NULL,
  outcome text NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending', 'succeeded', 'failed', 'unknown')),
  hmrc_status integer,
  hmrc_correlation_id text,
  hmrc_response jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bsas_adjustment_business_owner_fkey FOREIGN KEY (record_business_id, user_id)
    REFERENCES public.record_businesses(id, user_id) ON DELETE RESTRICT,
  CONSTRAINT bsas_adjustment_quarterly_owner_fkey FOREIGN KEY (quarterly_submission_id, user_id)
    REFERENCES public.record_submission_snapshots(id, user_id) ON DELETE RESTRICT
);
CREATE INDEX bsas_adjustment_owner_business_year_idx
  ON public.bsas_adjustment_submissions (user_id, record_business_id, tax_year, created_at DESC);
ALTER TABLE public.bsas_adjustment_submissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.bsas_adjustment_submissions FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.bsas_adjustment_submissions TO service_role;

CREATE TABLE public.record_accounting_type_submissions (
  id uuid PRIMARY KEY,
  user_id bigint NOT NULL,
  record_business_id uuid NOT NULL,
  tax_year char(7) NOT NULL CHECK (tax_year ~ '^[0-9]{4}-[0-9]{2}$'),
  accounting_type text NOT NULL CHECK (accounting_type IN ('CASH', 'ACCRUAL')),
  note text NOT NULL CHECK (length(trim(note)) BETWEEN 1 AND 500),
  request_key char(64) NOT NULL,
  outcome text NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending', 'succeeded', 'failed', 'unknown')),
  hmrc_status integer,
  hmrc_correlation_id text,
  hmrc_response jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT accounting_type_business_owner_fkey FOREIGN KEY (record_business_id, user_id)
    REFERENCES public.record_businesses(id, user_id) ON DELETE RESTRICT
);
CREATE INDEX accounting_type_owner_business_year_idx
  ON public.record_accounting_type_submissions (user_id, record_business_id, tax_year, created_at DESC);
ALTER TABLE public.record_accounting_type_submissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.record_accounting_type_submissions FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.record_accounting_type_submissions TO service_role;

CREATE TABLE public.record_quarterly_type_submissions (
  id uuid PRIMARY KEY,
  user_id bigint NOT NULL,
  record_business_id uuid NOT NULL,
  tax_year char(7) NOT NULL CHECK (tax_year ~ '^[0-9]{4}-[0-9]{2}$'),
  quarterly_type text NOT NULL CHECK (quarterly_type IN ('standard', 'calendar')),
  note text NOT NULL CHECK (length(trim(note)) BETWEEN 1 AND 500),
  request_key char(64) NOT NULL,
  outcome text NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending', 'succeeded', 'failed', 'unknown')),
  hmrc_status integer,
  hmrc_correlation_id text,
  hmrc_response jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT quarterly_type_business_owner_fkey FOREIGN KEY (record_business_id, user_id)
    REFERENCES public.record_businesses(id, user_id) ON DELETE RESTRICT
);
CREATE INDEX quarterly_type_owner_business_year_idx
  ON public.record_quarterly_type_submissions (user_id, record_business_id, tax_year, created_at DESC);
ALTER TABLE public.record_quarterly_type_submissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.record_quarterly_type_submissions FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.record_quarterly_type_submissions TO service_role;
