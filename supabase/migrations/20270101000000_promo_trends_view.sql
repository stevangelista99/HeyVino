-- Promo Trends: compute the homepage widget's top 5 in the database instead of
-- shipping the whole promo_codes history to every visitor.
-- security_invoker = true: the view runs with the caller's permissions, so the
-- existing row-level security on promo_codes and wineries still applies.
CREATE OR REPLACE VIEW public.promo_trends
WITH (security_invoker = true) AS
WITH per_winery AS (
  SELECT
    COALESCE(w.name, btrim(p.winery_name)) AS winery_name,
    count(*)::int AS total,
    count(*) FILTER (WHERE p.discount_type = 'percentage'
                       AND btrim(p.discount_amount) ~ '^[0-9]+(\.[0-9]+)?%?$')::int AS pct_count,
    round(avg(CASE WHEN p.discount_type = 'percentage'
                    AND btrim(p.discount_amount) ~ '^[0-9]+(\.[0-9]+)?%?$'
                   THEN rtrim(btrim(p.discount_amount), '%')::numeric END))::int AS avg_pct,
    (array_agg(p.description ORDER BY p.created_at DESC)
       FILTER (WHERE coalesce(btrim(p.description), '') <> ''))[1] AS latest_desc,
    count(*) FILTER (WHERE p.created_at >= now() - interval '90 days')::int AS last_90_days
  FROM public.promo_codes p
  LEFT JOIN public.wineries w ON w.id = p.winery_id
  WHERE (p.winery_id IS NULL OR w.is_active)          -- skip removed/inactive wineries
    AND coalesce(btrim(p.winery_name), '') <> ''
  GROUP BY COALESCE(w.name, btrim(p.winery_name))
)
SELECT winery_name, total, pct_count, avg_pct, latest_desc, last_90_days
FROM per_winery
WHERE total >= 2
ORDER BY total DESC, winery_name ASC
LIMIT 5;

GRANT SELECT ON public.promo_trends TO anon, authenticated;

-- Verification
SELECT 'promo_codes_rows' AS check_name, count(*)::text AS detail FROM public.promo_codes
UNION ALL
SELECT 'trend', winery_name || ' | ' || total || ' codes | avg ' || coalesce(avg_pct::text, '-') || '% | last 90d ' || last_90_days
FROM public.promo_trends;
