-- jobs had no primary key, so the scraper's upsert (Prefer: resolution=merge-duplicates
-- on id) inserted a new row every time a job was saved again: the same job, same id,
-- up to 16 times. Keep one row per id (the most complete, then the oldest), keep the
-- removed copies in backup.jobs_duplicates_20261205 (not exposed over the API), and
-- add the primary key so saving a job again updates it instead.
BEGIN;
LOCK TABLE public.jobs IN EXCLUSIVE MODE;

CREATE SCHEMA IF NOT EXISTS backup;
REVOKE ALL ON SCHEMA backup FROM PUBLIC, anon, authenticated;

CREATE TABLE backup.jobs_duplicates_20261205 AS
SELECT j.*, j.ctid::text AS removed_ctid
FROM public.jobs j
JOIN (
  SELECT ctid, row_number() OVER (
    PARTITION BY id
    ORDER BY matched DESC NULLS LAST,
             (client IS NOT NULL) DESC,
             (category IS NOT NULL) DESC,
             ("industry vertical" IS NOT NULL) DESC,
             (description IS NOT NULL) DESC,
             created_at ASC
  ) AS rn
  FROM public.jobs
) ranked ON ranked.ctid = j.ctid
WHERE ranked.rn > 1;

DELETE FROM public.jobs j
USING backup.jobs_duplicates_20261205 d
WHERE j.ctid::text = d.removed_ctid;

ALTER TABLE public.jobs ALTER COLUMN id SET NOT NULL;
ALTER TABLE public.jobs ADD CONSTRAINT jobs_pkey PRIMARY KEY (id);

COMMIT;
