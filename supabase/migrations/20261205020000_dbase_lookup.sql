-- Look companies up in "Dbase - 24/6/26" by name through its lower("Company Name")
-- index. The extension filtered with ilike, which takes 5 s and more on 17.9 M
-- rows: past its 3 s timeout, so every lookup failed, each job resolved its
-- company again and saved it again. Returns rows whose name is one of p_names
-- (case-insensitive), the first name's rows first, then rows from the original
-- data (which carry other columns) before ones the extension saved.
CREATE OR REPLACE FUNCTION public.dbase_lookup(p_names TEXT[])
RETURNS TABLE (company_name TEXT, website TEXT, original BOOLEAN)
LANGUAGE sql STABLE
AS $$
  SELECT d."Company Name", d."Company Website",
         (d."Country" IS NOT NULL OR d."Description" IS NOT NULL OR d."LinkedIn URL" IS NOT NULL OR d."Primary Industry" IS NOT NULL)
  FROM public."Dbase - 24/6/26" d
  WHERE lower(d."Company Name") = ANY (SELECT lower(n) FROM unnest(p_names) AS n)
    AND COALESCE(d."Company Website", '') <> ''
  ORDER BY lower(d."Company Name") = lower(p_names[1]) DESC, 3 DESC
  LIMIT 50
$$;

GRANT EXECUTE ON FUNCTION public.dbase_lookup(TEXT[]) TO anon, authenticated;
