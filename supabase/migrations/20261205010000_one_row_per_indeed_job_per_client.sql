-- One row per Indeed job per client.
-- Job ids were a hash of the whole link, and Indeed links carry a tracking code
-- (tk=...) that changes on every search, so the same job got a new id and a new
-- row each time it was scraped. Indeed jobs are now keyed by Indeed's job number
-- (jk) and the client: in-<jk>-<client> (in-<jk> without a client), the same ids
-- src/shared/job-id.ts makes. Other sites keep their ids.
-- Per new id the most complete row is kept (then the oldest); the others go to
-- backup.jobs_duplicates_per_client_20261205. Every old id -> new id is kept in
-- backup.job_id_map_20261205 and applied to job_assignments, routing_feedback and
-- recruiter_grouped_jobs. A recruiter left assigned twice to a merged job keeps the
-- earliest assignment; the others go to backup.job_assignments_merged_20261205.
BEGIN;
LOCK TABLE public.jobs, public.job_assignments, public.routing_feedback, public.recruiter_grouped_jobs IN EXCLUSIVE MODE;

CREATE TEMP TABLE job_keys ON COMMIT DROP AS
SELECT ctid AS row_ctid, id AS old_id,
       CASE WHEN url ~* '^https?://([^/?#@]*\.)?indeed\.[a-z.]+([:/?#]|$)'
             AND lower(substring(url from '[?&]jk=([^&#]*)')) ~ '^[0-9a-f]{8,}$'
            THEN 'in-' || lower(substring(url from '[?&]jk=([^&#]*)'))
                 || COALESCE(NULLIF('-' || trim(both '-' from regexp_replace(lower(COALESCE(client, '')), '[^a-z0-9]+', '-', 'g')), '-'), '')
            ELSE id
       END AS new_id,
       matched, client, category, "industry vertical" AS vertical, description, created_at
FROM public.jobs;

CREATE TEMP TABLE job_ranked ON COMMIT DROP AS
SELECT row_ctid, old_id, new_id,
       row_number() OVER (
         PARTITION BY new_id
         ORDER BY matched DESC NULLS LAST,
                  (category IS NOT NULL) DESC,
                  (vertical IS NOT NULL) DESC,
                  (description IS NOT NULL) DESC,
                  created_at ASC
       ) AS rn
FROM job_keys;

CREATE TABLE backup.job_id_map_20261205 AS
SELECT old_id, new_id, rn = 1 AS kept FROM job_ranked;

CREATE TABLE backup.jobs_duplicates_per_client_20261205 AS
SELECT j.*, r.new_id AS merged_into
FROM public.jobs j JOIN job_ranked r ON r.row_ctid = j.ctid
WHERE r.rn > 1;

DELETE FROM public.jobs j USING job_ranked r WHERE j.ctid = r.row_ctid AND r.rn > 1;

CREATE TEMP TABLE remapped_assignments ON COMMIT DROP AS
SELECT a.id FROM public.job_assignments a
JOIN backup.job_id_map_20261205 m ON a.job_id = m.old_id AND m.old_id <> m.new_id;

UPDATE public.job_assignments a SET job_id = m.new_id
FROM backup.job_id_map_20261205 m WHERE a.job_id = m.old_id AND m.old_id <> m.new_id;

-- Merging copies of a job can leave a recruiter assigned to it twice: drop those
-- (only ones this migration made; the earliest assignment stays)
CREATE TABLE backup.job_assignments_merged_20261205 AS
SELECT a.* FROM public.job_assignments a
WHERE a.id IN (SELECT id FROM remapped_assignments)
  AND EXISTS (
    SELECT 1 FROM public.job_assignments b
    WHERE b.job_id = a.job_id AND b.recruiter_id IS NOT DISTINCT FROM a.recruiter_id AND b.id < a.id
  );
DELETE FROM public.job_assignments a USING backup.job_assignments_merged_20261205 d WHERE a.id = d.id;

UPDATE public.routing_feedback f SET job_id = m.new_id
FROM backup.job_id_map_20261205 m WHERE f.job_id = m.old_id AND m.old_id <> m.new_id;

UPDATE public.recruiter_grouped_jobs g
SET jobs = (
  SELECT jsonb_agg(CASE WHEN m.new_id IS NOT NULL THEN jsonb_set(e, '{job_id}', to_jsonb(m.new_id)) ELSE e END ORDER BY ord)
  FROM jsonb_array_elements(g.jobs) WITH ORDINALITY AS t(e, ord)
  LEFT JOIN backup.job_id_map_20261205 m ON m.old_id = e->>'job_id' AND m.old_id <> m.new_id
)
WHERE jsonb_typeof(g.jobs) = 'array'
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(g.jobs) e
    JOIN backup.job_id_map_20261205 m ON m.old_id = e->>'job_id' AND m.old_id <> m.new_id
  );

UPDATE public.jobs j SET id = m.new_id
FROM backup.job_id_map_20261205 m
WHERE j.id = m.old_id AND m.kept AND m.old_id <> m.new_id;

COMMIT;
