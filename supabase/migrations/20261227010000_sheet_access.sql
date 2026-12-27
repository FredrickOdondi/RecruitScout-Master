-- Whether the server can write to each client's Google Sheet, for the Clients page.
-- scripts/sheets-sync.mjs fills it every minute. Additive: nothing that exists is changed.

CREATE TABLE IF NOT EXISTS public.sheet_access (
  client_id uuid PRIMARY KEY REFERENCES public.clients(id) ON DELETE CASCADE,
  spreadsheet_id text NOT NULL,
  sheet_name text NOT NULL,
  state text NOT NULL CHECK (state IN ('ok', 'not-shared', 'view-only', 'no-tab')),
  checked_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.sheet_access ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Dashboard reads sheet access" ON public.sheet_access;
CREATE POLICY "Dashboard reads sheet access" ON public.sheet_access FOR SELECT TO anon, authenticated USING (true);
REVOKE ALL ON public.sheet_access FROM anon, authenticated;
GRANT SELECT ON public.sheet_access TO anon, authenticated;
GRANT ALL ON public.sheet_access TO service_role;

NOTIFY pgrst, 'reload schema';
