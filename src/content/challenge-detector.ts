/**
 * Recognises a Cloudflare (or Indeed) bot challenge in place of a job page.
 *
 * A challenge page is on the job board's own domain, so the extractors run on
 * it and find nothing; without this check that looked like an empty last page
 * and the task was marked completed. Nothing here tries to pass a challenge:
 * it only lets the scraper report the page as blocked.
 */

/** Titles Cloudflare and Indeed give their challenge pages (English, Italian, Spanish). */
const CHALLENGE_TITLES = [
  /^just a moment/i,
  /^solo un momento/i,
  /^un momento/i,
  /^attention required/i,
  /^additional verification required/i,
  // Indeed's Cloudflare page, served (HTTP 403) to datacenter IPs such as the VPS
  /^security check\s*[-–|]\s*indeed/i,
];

/** Headings on Indeed's own verification page. */
const CHALLENGE_HEADINGS = /additional verification required|verify you are human|verifica di essere umano|verifica que eres humano/i;

/** Elements only found on Cloudflare's interstitial challenge page. */
const CHALLENGE_SELECTORS = [
  '#challenge-form',
  '#challenge-stage',
  '#challenge-running',
  '#challenge-body-text',
  '#cf-challenge-running',
  '#challenge-error-text',
  '#cf-box-container',
  'form[action*="__cf_chl"]',
];

/** A Turnstile widget: also used on normal forms, so only a sign when the page has no jobs. */
const TURNSTILE_SELECTORS = [
  'iframe[src*="challenges.cloudflare.com"]',
  '.cf-turnstile',
];

function checkDocument(doc: Document, jobsOnPage: number): string | null {
  const title = (doc.title || '').trim();
  if (CHALLENGE_TITLES.some(re => re.test(title))) return `challenge page (title "${title}")`;

  for (const sel of CHALLENGE_SELECTORS) {
    if (doc.querySelector(sel)) return `challenge page (${sel})`;
  }

  // The interstitial's inline config; Cloudflare's script on normal pages uses other names
  const scripts = Array.from(doc.scripts);
  if (scripts.some(s => !s.src && (s.textContent || '').includes('_cf_chl_opt'))) {
    return 'challenge page (_cf_chl_opt)';
  }

  const heading = doc.querySelector('h1, h2');
  if (heading && CHALLENGE_HEADINGS.test(heading.textContent || '')) {
    return `verification page ("${(heading.textContent || '').trim().slice(0, 60)}")`;
  }

  if (jobsOnPage === 0) {
    for (const sel of TURNSTILE_SELECTORS) {
      if (doc.querySelector(sel)) return `Turnstile challenge (${sel})`;
    }
  }
  return null;
}

/**
 * Returns why this page is a challenge, or null when it is not. Looks at the
 * page and at same-origin iframes (Indeed loads job details in one).
 * jobsOnPage: how many jobs were found here; a Turnstile widget alone only
 * counts as a challenge on a page with none.
 */
export function detectChallenge(jobsOnPage = 0, doc: Document = document): string | null {
  const found = checkDocument(doc, jobsOnPage);
  if (found) return found;

  for (const iframe of Array.from(doc.querySelectorAll('iframe'))) {
    try {
      const inner = iframe.contentDocument;
      if (!inner) continue;
      const innerFound = checkDocument(inner, 1);
      if (innerFound) return `${innerFound} in a frame`;
    } catch {
      // cross-origin frame: not readable, not ours
    }
  }
  return null;
}
