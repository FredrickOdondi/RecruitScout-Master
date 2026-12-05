/**
 * The id a job is saved under in Supabase (the jobs table's primary key).
 *
 * Indeed links carry a tracking code (tk=...) that changes on every search,
 * so an id built from the whole link gave the same job a new id, and a new
 * row, each time it was scraped. An Indeed job is now keyed by Indeed's own
 * job number (jk) and the client it was scraped for: one row per job per
 * client. Other sites keep the old id from link, title and company.
 *
 * supabase/migrations/20261205010000_one_row_per_indeed_job_per_client.sql
 * computes the same ids in SQL; keep the two in step.
 */

/** Indeed's job number from a job link, or null when it is not an Indeed job link. */
export function indeedJobKey(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (!/(^|\.)indeed\.[a-z.]+$/i.test(u.hostname)) return null;
    const jk = u.searchParams.get('jk');
    return jk && /^[0-9a-f]{8,}$/i.test(jk) ? jk.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** The client's name as it appears in an id: lowercase letters and digits, '-' between words. */
export function clientKey(client: string | null | undefined): string {
  return (client || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/** The id from before: a hash of link, title and company. */
export function legacyJobId(url: string, title: string, company: string): string {
  const str = `${url}|${title}|${company}`;
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash) + str.charCodeAt(i);
    hash = hash & hash;
  }
  return Math.abs(hash).toString(36);
}

export function jobId(url: string, title: string, company: string, client?: string | null): string {
  const jk = indeedJobKey(url);
  if (!jk) return legacyJobId(url, title, company);
  const c = clientKey(client);
  return c ? `in-${jk}-${c}` : `in-${jk}`;
}
