import { detectChallenge } from '../challenge-detector';

/**
 * A job's description from its own Indeed page (/viewjob?jk=...).
 *
 * The scraper reads descriptions from the job panel that opens when a card is
 * clicked. Indeed does not always show that panel: for the server agent's
 * accounts the panel stayed the same whatever was clicked, so no description
 * was saved. The job page has the description too, and fetching it with the
 * page's own session works whatever the results page looks like.
 */

/** Where Indeed puts a job's description, newest layout first. Shared with the job panel. */
export const DESCRIPTION_SELECTORS = [
    // The layout Indeed moved to in December 2026 (job page and job panel)
    '.simple-job-description-html',
    '#jobDescriptionText',
    '.jobsearch-jobDescriptionText',
    '[data-testid="jobsearch-JobComponent-description"]',
    '[data-testid="job-description-container"]',
    '.jobsearch-JobComponent-description',
];

export type JobPageResult =
    | { description: string }
    | { blocked: string }
    | { missing: string };

/** The job page's address for a job link, on this site, or null when it is not an Indeed job. */
export function jobPageUrl(jobUrl: string | undefined, origin: string): string | null {
    if (!jobUrl) return null;
    try {
        const jk = new URL(jobUrl, origin).searchParams.get('jk');
        return jk && /^[0-9a-f]{8,}$/i.test(jk) ? `${origin}/viewjob?jk=${jk.toLowerCase()}` : null;
    } catch {
        return null;
    }
}

/** Text of an element of a parsed (not displayed) page, with its paragraphs and list items on their own lines. */
function readableText(el: Element): string {
    const clone = el.cloneNode(true) as Element;
    clone.querySelectorAll('script, style, noscript').forEach(n => n.remove());
    clone.querySelectorAll('br').forEach(n => n.replaceWith('\n'));
    clone.querySelectorAll('p, li, div, h1, h2, h3, h4, ul, ol').forEach(n => n.append('\n'));
    clone.querySelectorAll('li').forEach(n => n.prepend('• '));
    return (clone.textContent || '')
        .replace(/[ \t ]+/g, ' ')
        .replace(/ *\n */g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/** Reads the description from a job page's HTML. */
export function descriptionFromJobPage(html: string): JobPageResult {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const blocked = detectChallenge(0, doc);
    if (blocked) return { blocked };
    for (const sel of DESCRIPTION_SELECTORS) {
        const el = doc.querySelector(sel);
        const text = el ? readableText(el) : '';
        if (text.length > 20) return { description: text };
    }
    return { missing: `no description element on the job page (title "${doc.title.slice(0, 60)}")` };
}

/** Fetches the job page with this page's session and reads its description. */
export async function fetchJobPageDescription(jobUrl: string | undefined): Promise<JobPageResult> {
    const url = jobPageUrl(jobUrl, location.origin);
    if (!url) return { missing: 'not an Indeed job link' };
    try {
        const res = await fetch(url, { credentials: 'include', signal: AbortSignal.timeout(15000) });
        const html = await res.text();
        const result = descriptionFromJobPage(html);
        if ('missing' in result && !res.ok) return { missing: `job page answered HTTP ${res.status}` };
        return result;
    } catch (e: any) {
        return { missing: `job page fetch failed (${e?.name || e?.message || 'error'})` };
    }
}
