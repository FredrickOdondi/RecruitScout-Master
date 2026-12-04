-- =============================================================================
-- job_worker_ids(): every agent that has saved a job, for the dashboard's
-- "All agents" filter. The dashboard used to read the first 5,000 job rows
-- and collect their worker_id, which missed any agent whose jobs came later
-- (e.g. the server agent "server-1"). DISTINCT over the whole table is ~100 ms.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.job_worker_ids()
RETURNS SETOF TEXT
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT DISTINCT worker_id
    FROM public.jobs
   WHERE worker_id IS NOT NULL AND TRIM(worker_id) <> ''
   ORDER BY 1;
$$;

-- Same readers as the jobs table itself (worker_id is already readable there)
GRANT EXECUTE ON FUNCTION public.job_worker_ids() TO anon, authenticated;
