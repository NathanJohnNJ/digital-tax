// Group by both foreign identifiers so 2025-26 country totals can be combined
// while later property IDs and any recorded country can be independently checked.
export const PROPERTY_QUARTERLY_TOTALS_SQL = `
  SELECT b.id::text AS "recordBusinessId", r.record_type AS "recordType",
         r.category, r.foreign_property_id::text AS "foreignPropertyId",
         r.foreign_property_country_code AS "foreignPropertyCountryCode",
         count(r.id)::text AS "recordCount", coalesce(sum(r.amount_gbp), 0)::text AS "amountGbp",
         string_agg(r.id::text || ':' || r.version::text, ',' ORDER BY r.id) AS "recordVersions",
         coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id::text, 'version', r.version, 'date', r.record_date::text,
           'recordType', r.record_type, 'category', r.category,
           'amountGbp', r.amount_gbp::text, 'description', r.description,
           'foreignPropertyId', r.foreign_property_id::text,
           'foreignPropertyCountryCode', r.foreign_property_country_code
         ) ORDER BY r.id) FILTER (WHERE r.id IS NOT NULL), '[]'::jsonb) AS records
  FROM public.record_businesses b
  LEFT JOIN public.digital_records r
    ON r.record_business_id = b.id AND r.user_id = b.user_id
    AND r.archived_at IS NULL AND r.record_date >= $3 AND r.record_date <= $4
  WHERE b.user_id = $1 AND b.hmrc_business_id = $2
    AND b.type_of_business = $5 AND b.is_active = true
  GROUP BY b.id, r.record_type, r.category, r.foreign_property_id, r.foreign_property_country_code
  ORDER BY r.foreign_property_id, r.foreign_property_country_code, r.record_type, r.category
`;
