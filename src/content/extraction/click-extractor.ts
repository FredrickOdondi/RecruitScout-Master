import { JobData } from '../../shared/types';
import { extractText } from '../../shared/utils';
import { detectChallenge } from '../challenge-detector';
import { wait } from '../wait';
import { DESCRIPTION_SELECTORS, fetchJobPageDescription } from './job-page-description';

export interface ClickThroughResult {
    jobs: JobData[];
    /** Why clicking stopped early: a bot challenge appeared. Null when it ran to the end. */
    blocked: string | null;
}

/**
 * Longest a page's job cards are opened for. The background worker gives up on
 * a page after 5 minutes (MESSAGE_TIMEOUT) and fails its task after a few
 * tries, so on a slow computer the last jobs go without their full description
 * rather than losing the page. Leaves room for the job being read.
 */
export const DESCRIPTION_TIME_BUDGET_MS = 3 * 60_000;

export class ClickThroughExtractor {
    /**
     * Automatically clicks job cards to load and extract their full descriptions.
     * Stops at the first bot challenge and says so in `blocked`.
     */
    static async enrichWithDescriptions(jobs: JobData[]): Promise<ClickThroughResult> {
        console.log(`[RecruitScout] Starting Click-Through visual extraction on ${jobs.length} jobs to find hidden descriptions...`);
        const startedAt = Date.now();
        const jobsCopy = [...jobs];
        const processedJobIds = new Set<string>();

        // Checkpoint: Save all basic data instantly before we begin clicking, in case of an abrupt navigation exit
        try {
            await new Promise(resolve => {
                chrome.runtime.sendMessage({ type: 'ADD_JOBS', payload: jobsCopy }, resolve);
            });
        } catch (e) { console.log('Incremental save init failed'); }

        // Find all clickable job cards on the screen
        // Indeed uses these common classes for the list items
        const clickables = Array.from(document.querySelectorAll('li.css-5lfssm, a.jcs-JobTitle, .job_seen_beacon, .jobsearch-SerpJobCard'));

        let blocked: string | null = null;
        // Whether clicking a card shows its description in the job panel. When it
        // does not (the panel stays the same) but the job page has it, the rest of
        // the page's jobs are read from their job pages without clicking.
        let panelWorks: boolean | null = null;
        // Set when a job page answered with a challenge: the results page itself
        // still works, so its jobs are kept and no more job pages are fetched
        let jobPagesBlocked: string | null = null;

        const saveDescription = async (job: JobData, text: string, from: string) => {
            job.description = text;
            console.log(`[RecruitScout] Successfully extracted ${text.length} characters for "${job.title}" (${from})`);
            // Incremental Checkpoint Stream
            try {
                await new Promise(resolve => {
                    chrome.runtime.sendMessage({ type: 'ADD_JOBS', payload: [job] }, resolve);
                });
            } catch (e) { console.log('Incremental save failed for job', job.title, e); }
        };

        for (let i = 0; i < clickables.length; i++) {
            // A challenge took over the page or the job panel: stop clicking, report it
            blocked = detectChallenge(jobsCopy.length);
            if (blocked) {
                console.warn(`[RecruitScout] 🛑 Bot challenge while opening job cards (${i}/${clickables.length}): ${blocked}`);
                break;
            }

            if (Date.now() - startedAt > DESCRIPTION_TIME_BUDGET_MS) {
                console.log(`[RecruitScout] ⏱️ Opened ${processedJobIds.size} of ${jobsCopy.length} jobs in ${DESCRIPTION_TIME_BUDGET_MS / 60_000} minutes; keeping the rest without their full description and moving on.`);
                break;
            }

            const card = clickables[i] as HTMLElement;
            try {
                // Figure out which job this card belongs to by matching the title
                const titleElement = card.querySelector('.jcs-JobTitle, h2, .jobTitle, [id^="jobTitle"]');
                if (!titleElement) continue;

                const cardTitle = extractText(titleElement).trim().toLowerCase();
                const companyElement = card.querySelector('[data-testid="company-name"], .companyName');
                const cardCompany = companyElement ? extractText(companyElement).trim().toLowerCase() : '';

                // Find a matching job that doesn't already have a massive full description
                const matchedJob = jobsCopy.find(j => {
                    if (processedJobIds.has(j.id)) return false;
                    const isTitleMatch = j.title.toLowerCase().includes(cardTitle) || cardTitle.includes(j.title.toLowerCase());
                    const isCompanyMatch = !cardCompany || j.company.toLowerCase().includes(cardCompany) || cardCompany.includes(j.company.toLowerCase());
                    const needsDescription = !j.description || j.description.length < 500; // Snippets are ~200 chars
                    return isTitleMatch && isCompanyMatch && needsDescription;
                });

                if (matchedJob) {
                    processedJobIds.add(matchedJob.id);

                    if (panelWorks === false && jobPagesBlocked) continue;
                    if (panelWorks === false) {
                        // Human-like pause between jobs, then the job page itself
                        await wait(Math.floor(Math.random() * 1500) + 1000);
                        const page = await fetchJobPageDescription(matchedJob.url);
                        if ('description' in page) await saveDescription(matchedJob, page.description, 'job page');
                        else if ('blocked' in page) {
                            jobPagesBlocked = page.blocked;
                            console.log(`[RecruitScout] ⚠️ Job pages answer with a challenge (${page.blocked}); keeping this page's jobs without descriptions.`);
                        } else console.log(`[RecruitScout] ⚠️ No description for "${matchedJob.title}": ${page.missing}`);
                        continue;
                    }

                    console.log(`[RecruitScout] Clicking job: "${matchedJob.title}" to extract full description...`);

                    // Click the card
                    const clickableTarget = card.querySelector('a') || card;

                    // Scroll into view so the click isn't intercepted
                    clickableTarget.scrollIntoView({ behavior: 'smooth', block: 'center' });

                    // Human-like pre-click hesitation (Wait 800ms to 1500ms for smooth scroll & reading)
                    const preClickDelay = Math.floor(Math.random() * (1500 - 800 + 1)) + 800;
                    await wait(preClickDelay);

                    // Prevent accidental new tabs that would hide the pane
                    const isAnchor = clickableTarget.tagName.toLowerCase() === 'a';
                    const prevTarget = clickableTarget.getAttribute('target');
                    if (isAnchor && prevTarget) {
                        clickableTarget.removeAttribute('target');
                    }

                    (clickableTarget as HTMLElement).click();

                    if (isAnchor && prevTarget) {
                        clickableTarget.setAttribute('target', prevTarget);
                    }

                    // Wait dynamically for the right pane to load.
                    // Instead of stopping at the first match (which might just be the header), 
                    // we scan the main document AND all iframes, picking the candidate with the most text.
                    const maxWaitTime = 6000;
                    const startTime = Date.now();
                    let bestText = '';

                    while (Date.now() - startTime < maxWaitTime) {
                        bestText = '';
                        const candidates: Element[] = [];

                        // 1. Check main document for specific description IDs/classes and wrappers
                        const selectors = [...DESCRIPTION_SELECTORS, '.jobsearch-ViewJobLayout-description'];

                        for (const sel of selectors) {
                            const el = document.querySelector(sel);
                            if (el) candidates.push(el);
                        }

                        // 2. Check iframes (Indeed often hides the body inside an iframe while the header is in the main doc)
                        const iframes = Array.from(document.querySelectorAll('iframe'));
                        for (const iframe of iframes) {
                            try {
                                const doc = iframe.contentDocument || iframe.contentWindow?.document;
                                if (doc) {
                                    for (const sel of selectors) {
                                        const el = doc.querySelector(sel);
                                        if (el) candidates.push(el);
                                    }
                                    if (doc.body) candidates.push(doc.body);
                                }
                            } catch (e) { /* ignore cross-origin */ }
                        }

                        // Evaluate all candidates and find the one with the longest extracted text
                        for (const el of candidates) {
                            const text = extractText(el);
                            if (text && text.length > bestText.length) {
                                bestText = text;
                            }
                        }

                        // If we found a massive block of text, it's definitely the description body. Break early.
                        // Not while the panel still shows the job opened before this one.
                        if (bestText.length > 400 && panelShowsJob(matchedJob.title)) {
                            break; 
                        }

                        // Wait 500ms before checking again
                        await wait(500);
                    }

                    // Pre-calculate human reading delay
                    const readingDelay = Math.floor(Math.random() * (3000 - 1500 + 1)) + 1500;
                    await wait(readingDelay);

                    // The panel never switched to this job: its text is another job's description
                    if (!panelShowsJob(matchedJob.title)) bestText = '';

                    // Accept the best text we found (even if it's shorter than 400, it's the best available)
                    if (bestText && bestText.length > 20) {
                        panelWorks = true;
                        await saveDescription(matchedJob, bestText, 'job panel');
                    } else {
                        // The panel showed nothing for this job: read its job page instead
                        const page = await fetchJobPageDescription(matchedJob.url);
                        if ('description' in page) {
                            if (panelWorks === null) {
                                panelWorks = false;
                                console.log(`[RecruitScout] ⚠️ The job panel does not show descriptions here (${describeJobPane()}); reading the rest from their job pages.`);
                            }
                            await saveDescription(matchedJob, page.description, 'job page');
                        } else if ('blocked' in page) {
                            // Not a block of the results page: stop opening job pages, keep going without descriptions
                            panelWorks = false;
                            jobPagesBlocked = page.blocked;
                            console.log(`[RecruitScout] ⚠️ No description for "${matchedJob.title}" and its job page answers with a challenge (${page.blocked}); keeping this page's jobs without descriptions.`);
                        } else {
                            console.log(`[RecruitScout] ⚠️ No description for "${matchedJob.title}": ${page.missing}; ${describeJobPane()}`);
                        }
                    }
                }
            } catch (err) {
                console.error('[RecruitScout] ClickThroughExtractor error on card', i, err);
            }
        }

        if (!blocked) {
            blocked = detectChallenge(jobsCopy.length);
            if (blocked) console.warn(`[RecruitScout] 🛑 Bot challenge after opening job cards: ${blocked}`);
        }

        console.log('[RecruitScout] Automated click-through extraction completed.');
        return { jobs: jobsCopy, blocked };
    }
}

/** Words of a job title, for comparing the panel's title with a card's. */
function titleWords(title: string): string {
    return title.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * Whether the job panel shows this job. True when the panel has no title to
 * compare (older layouts), so only a panel showing another job is refused.
 */
export function panelShowsJob(jobTitle: string, doc: Document = document): boolean {
    const el = doc.querySelector('[data-testid="vj-job-title"], [data-testid="jobsearch-JobInfoHeader-title"]');
    if (!el) return true;
    // The panel's title can carry a suffix such as "- job post"
    const shown = titleWords(el.textContent || '');
    const wanted = titleWords(jobTitle);
    return !!wanted && (shown.includes(wanted) || wanted.includes(shown));
}

/**
 * What the page shows where the description should be, for the log when none
 * was found: the URL, which description elements exist, and each frame.
 */
function describeJobPane(): string {
    const selectors = [...DESCRIPTION_SELECTORS, '.jobsearch-ViewJobLayout-description', '#vjs-container', '.jobsearch-RightPane'];
    const found = (doc: Document) => selectors
        .map(sel => { const el = doc.querySelector(sel); return el ? `${sel}(${(el.textContent || '').trim().length})` : ''; })
        .filter(Boolean).join(' ') || 'none';
    const frames = Array.from(document.querySelectorAll('iframe')).map((f, i) => {
        const src = (f.getAttribute('src') || '').slice(0, 80);
        try {
            const doc = f.contentDocument;
            if (!doc) return `#${i} ${f.id || '-'} ${src} (no document)`;
            return `#${i} ${f.id || '-'} ${src} title="${doc.title.slice(0, 40)}" body=${(doc.body?.innerText || '').length} found=${found(doc)}`;
        } catch {
            return `#${i} ${f.id || '-'} ${src} (other origin)`;
        }
    });
    return `url=${location.pathname}${location.search.slice(0, 60)} width=${window.innerWidth} found=${found(document)} frames=[${frames.join(' | ')}]`;
}
