-- Evidence and recovery guard for foreign property creation. Apply separately
-- before enabling the updated creation route; this migration is additive.
CREATE TABLE public.record_foreign_property_creations (
  id uuid PRIMARY KEY,
  user_id bigint NOT NULL,
  record_business_id uuid NOT NULL,
  environment text NOT NULL CHECK (environment IN ('sandbox', 'production')),
  tax_year char(7) NOT NULL CHECK (tax_year ~ '^[0-9]{4}-[0-9]{2}$'),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  request_key char(64) NOT NULL CHECK (request_key ~ '^[0-9a-f]{64}$'),
  property_key char(64) NOT NULL CHECK (property_key ~ '^[0-9a-f]{64}$'),
  outcome text NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending', 'succeeded', 'failed', 'unknown')),
  hmrc_status integer CHECK (hmrc_status BETWEEN 100 AND 599),
  hmrc_correlation_id text,
  property_id uuid,
  reconciliation_decision text CHECK (reconciliation_decision IN ('received', 'not-received')),
  reconciliation_note text,
  reconciled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT foreign_property_creation_business_owner_fkey FOREIGN KEY (record_business_id, user_id)
    REFERENCES public.record_businesses(id, user_id) ON DELETE RESTRICT,
  CONSTRAINT foreign_property_creation_success_id_check CHECK (outcome <> 'succeeded' OR property_id IS NOT NULL),
  CONSTRAINT foreign_property_creation_reconciliation_check CHECK (
    (reconciliation_decision IS NULL AND reconciliation_note IS NULL AND reconciled_at IS NULL)
    OR (reconciliation_decision IS NOT NULL AND reconciliation_note IS NOT NULL AND reconciled_at IS NOT NULL
      AND length(trim(reconciliation_note)) BETWEEN 1 AND 500 AND outcome IN ('pending', 'unknown'))
  )
);
-- An unresolved creation blocks further creates for this business in this
-- environment, including attempts under another tax year.
CREATE UNIQUE INDEX foreign_property_creation_unresolved_idx
  ON public.record_foreign_property_creations (user_id, record_business_id, environment)
  WHERE outcome IN ('pending', 'unknown') AND reconciliation_decision IS NULL;
CREATE INDEX foreign_property_creation_history_idx
  ON public.record_foreign_property_creations (user_id, record_business_id, environment, created_at DESC);
CREATE INDEX foreign_property_creation_property_idx
  ON public.record_foreign_property_creations (user_id, record_business_id, environment, property_key);
ALTER TABLE public.record_foreign_property_creations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.record_foreign_property_creations FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.record_foreign_property_creations TO service_role;
