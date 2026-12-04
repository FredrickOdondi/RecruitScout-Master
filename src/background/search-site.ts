/**
 * Where a bulk search runs.
 *
 * The scraper tab can end up on another Indeed site, such as the sign-in site
 * secure.indeed.com. Searches built from that tab's host went to
 * secure.indeed.com/jobs, which has no results, so every task after it
 * "completed" with 0 jobs. Only a country job-search site counts.
 */

/** Indeed's job-search sites: it.indeed.com, es.indeed.com, www.indeed.com, indeed.com, uk.indeed.com... */
export function isIndeedJobSite(hostname: string): boolean {
  return /^(?:(?:[a-z]{2}|www)\.)?indeed\.(?:com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/i.test(hostname);
}

/** Indeed's sign-in and account sites, where a search page is never a results page. */
export function isIndeedAccountSite(hostname: string): boolean {
  return /^(?:secure|account|profile|employers?)\.indeed\./i.test(hostname);
}

/**
 * The site to search: the task's own site when it names one, else the tab's
 * Indeed job-search site (a manual run on another country's Indeed), else Italy.
 */
export function searchBaseUrl(targetSite: string | null | undefined, tabUrl: string | undefined): string {
  if (targetSite === 'spanish-indeed') return 'https://es.indeed.com';
  if (tabUrl) {
    try {
      const u = new URL(tabUrl);
      if (isIndeedJobSite(u.hostname)) return `https://${u.hostname.toLowerCase()}`;
    } catch { /* not a URL */ }
  }
  return 'https://it.indeed.com';
}
