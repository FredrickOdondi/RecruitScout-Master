-- Stored Indeed accounts are gone: agents use the Indeed sign-in of the Chrome
-- they run in. This permanently deletes the saved logins.
DROP FUNCTION IF EXISTS public.claim_indeed_session(TEXT, INT, UUID);
DROP FUNCTION IF EXISTS public.renew_indeed_session(UUID, TEXT, INT);
DROP FUNCTION IF EXISTS public.report_indeed_session_error(UUID, TEXT, TEXT, INT);
DROP FUNCTION IF EXISTS public.release_indeed_session(TEXT);
DROP FUNCTION IF EXISTS public.list_indeed_sessions();
DROP FUNCTION IF EXISTS public.reactivate_indeed_session(UUID);
DROP FUNCTION IF EXISTS public.force_release_indeed_session(UUID);
DROP TABLE IF EXISTS public.indeed_scraper_sessions;

NOTIFY pgrst, 'reload schema';
