-- Which jobs scripts/sheets-sync.mjs has put in their client's Google Sheet.
-- Additive: nothing that exists is changed. Only the server (service_role) uses it.

CREATE TABLE IF NOT EXISTS public.sheet_sync (
  job_id text PRIMARY KEY,
  spreadsheet_id text NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.sheet_sync ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sheet_sync FROM anon, authenticated;
GRANT ALL ON public.sheet_sync TO service_role;

-- Jobs still to be added. They wait 10 minutes, so their full description and
-- company website are there. It starts at 26 December 2026, when laptops stopped
-- writing to the sheets; older jobs are left alone.
CREATE OR REPLACE VIEW public.jobs_awaiting_sheet WITH (security_invoker = true) AS
SELECT j.id, j.client, j.title, j.company, j.companydomain, j.location, j.description, j.url,
       j.dateposted, j.employmenttype, j.salary, j.status, j.source, j.created_at
FROM public.jobs j
WHERE j.client IS NOT NULL
  AND j.created_at >= '2026-12-26 00:00+00'
  AND j.created_at < now() - interval '10 minutes'
  AND NOT EXISTS (SELECT 1 FROM public.sheet_sync s WHERE s.job_id = j.id);
REVOKE ALL ON public.jobs_awaiting_sheet FROM anon, authenticated;
GRANT SELECT ON public.jobs_awaiting_sheet TO service_role;

NOTIFY pgrst, 'reload schema';
