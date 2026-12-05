/**
 * Deciding whether a website really belongs to a company.
 *
 * The lookups (Clearbit, Wikidata, the saved-domain table) all return their
 * best guess for a name, often for a different company: "VIGEL SPA" got
 * vigeland.museum.no, "Michael Page" got link.me, "Waddi Srl" a UK school.
 * Those domains go into lead emails and are saved for every later job of the
 * company, so a wrong one is worse than none: the rules here reject a domain
 * unless its name part is the company's name.
 */

/** Words that say nothing about which company it is. */
const FILLER_WORDS = new Set([
  'the', 'and', 'for', 'of', 'di', 'de', 'del', 'della', 'e', 'y', 'et',
  'group', 'gruppo', 'grupo', 'services', 'service', 'company', 'holding', 'holdings',
  'inc', 'llc', 'corp', 'ltd', 'limited', 'plc', 'gmbh', 'ag', 'sa', 'sas', 'sarl', 'bv', 'nv',
  'spa', 'srl', 'srls', 'sl', 'slu', 'snc', 'sas', 'scarl', 'coop', 'onlus',
  'italia', 'italy', 'international',
]);

/** Endings a company's domain may add to its name: michaelpage + "group", randstad + "italia". */
const DOMAIN_NAME_ENDINGS = ['group', 'gruppo', 'italia', 'italy', 'spa', 'srl', 'global', 'plc', 'inc', 'corp', 'holding', 'hq', 'it', 'es', 'service', 'services'];

/** Two-part public suffixes, so the name part of acme.co.uk is "acme". */
const TWO_PART_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'sch.uk', 'com.au', 'net.au', 'org.au', 'edu.au', 'wa.edu.au',
  'co.nz', 'co.jp', 'co.in', 'com.br', 'com.mx', 'com.ar', 'com.es', 'com.tr', 'co.za', 'com.sg', 'com.hk',
]);

/**
 * Domain endings accepted for a weak guess (Clearbit matched another name):
 * generic ones and the countries this platform scrapes. A guess on .jp,
 * .no or .rs for an Italian employer is someone else's site.
 */
const WEAK_GUESS_TLDS = new Set(['com', 'net', 'org', 'eu', 'io', 'co', 'biz', 'info', 'it', 'es', 'group', 'global', 'jobs', 'careers', 'work', 'company']);

function plain(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** The words that name the company: lowercase, no accents, no legal forms or filler. */
export function companyWords(company: string): string[] {
  return plain(company)
    .replace(/\b([a-z])\.(?=[a-z]\.)/g, '$1') // S.p.A. -> spa, S.r.l. -> srl
    .replace(/[^a-z0-9&]+/g, ' ')
    .split(/\s+/)
    .map(w => w.replace(/&/g, ''))
    .filter(w => w.length > 0 && !FILLER_WORDS.has(w));
}

/** The part of a domain that names its owner: "michaelpage" for www.michaelpage.co.uk. */
export function domainNamePart(domain: string): string {
  const labels = plain(domain).replace(/^https?:\/\//, '').split('/')[0].split('.').filter(Boolean);
  if (labels[0] === 'www') labels.shift();
  if (labels.length < 2) return labels[0] || '';
  const lastTwo = labels.slice(-2).join('.');
  const lastThree = labels.slice(-3).join('.');
  if (TWO_PART_SUFFIXES.has(lastThree) && labels.length >= 4) return labels[labels.length - 4];
  if (TWO_PART_SUFFIXES.has(lastTwo) && labels.length >= 3) return labels[labels.length - 3];
  return labels[labels.length - 2];
}

export function topLevelDomain(domain: string): string {
  const host = plain(domain).replace(/^https?:\/\//, '').split('/')[0];
  return host.slice(host.lastIndexOf('.') + 1);
}

/**
 * Whether the domain's name part is the company's name: one of its words
 * (3+ letters) as a whole hyphen-separated part, or its words run together
 * (all of them, or the first two or more), optionally followed by an ending
 * like "group" or "italia". "vigeland" is not "vigel"; "michaelpage" is
 * "Michael Page".
 */
export function domainMatchesCompany(domain: string, company: string): boolean {
  const name = domainNamePart(domain);
  const words = companyWords(company);
  if (!name || words.length === 0) return false;

  const parts = name.split('-');
  if (parts.some(p => p.length >= 3 && words.includes(p))) return true;

  const joined = name.replace(/-/g, '');
  for (let n = words.length; n >= 1; n--) {
    const run = words.slice(0, n).join('');
    // a lone short word ("gi") only with an ending ("gigroup")
    if ((n >= 2 || run.length >= 3) && joined === run) return true;
    if (run.length >= 2 && DOMAIN_NAME_ENDINGS.some(end => joined === run + end)) return true;
  }
  return false;
}

/** A weak guess is only taken on a generic or local domain ending. */
export function weakGuessTldAllowed(domain: string): boolean {
  return WEAK_GUESS_TLDS.has(topLevelDomain(domain));
}

/** Word overlap between two company names, 0 to 1. */
export function nameSimilarity(a: string, b: string): number {
  const wa = new Set(companyWords(a));
  const wb = new Set(companyWords(b));
  if (wa.size === 0 || wb.size === 0) return 0;
  const common = [...wa].filter(w => wb.has(w)).length;
  return common / Math.max(wa.size, wb.size);
}

/** Same company name once legal forms, filler, accents and punctuation are set aside. */
export function sameCompanyName(a: string, b: string): boolean {
  const wa = companyWords(a).join(' ');
  return wa.length > 0 && wa === companyWords(b).join(' ');
}

export interface DomainCandidates {
  /** Clearbit's domain and the company name it belongs to. */
  clearbit?: { domain: string; matchedName: string };
  /** Wikidata's official website for its first search result. */
  wikidata?: string;
}

export interface DomainChoice {
  domain: string;
  why: string;
}

/** Clearbit counts as a match for the name at this word overlap. */
export const CLEARBIT_CONFIDENT = 0.45;

/**
 * Picks the website for a company from the lookups, or '' when none can be
 * trusted. A domain whose name part is the company's name beats one that
 * is not; a source's guess for a different company is never taken.
 */
export function chooseCompanyDomain(company: string, c: DomainCandidates): DomainChoice {
  const cb = c.clearbit?.domain || '';
  const similarity = cb ? nameSimilarity(company, c.clearbit?.matchedName || '') : 0;
  const cbConfident = !!cb && similarity >= CLEARBIT_CONFIDENT;
  const cbMatches = !!cb && domainMatchesCompany(cb, company);
  const wd = c.wikidata || '';
  const wdMatches = !!wd && domainMatchesCompany(wd, company);

  if (cb && wd && cb === wd && (cbConfident || cbMatches)) return { domain: cb, why: 'both agree' };

  if (cbConfident && wd && cb !== wd) {
    if (cbMatches && !wdMatches) return { domain: cb, why: `disagreement, Clearbit's domain is the company name (Wikidata had ${wd})` };
    if (wdMatches && !cbMatches) return { domain: wd, why: `disagreement, Wikidata's domain is the company name (Clearbit had ${cb})` };
    if (cbMatches && wdMatches) return { domain: similarity >= 0.8 ? cb : wd, why: 'disagreement, both are the company name' };
    // Neither domain is the company's name: only a near-exact Clearbit name counts
    if (similarity >= 0.8 && weakGuessTldAllowed(cb)) return { domain: cb, why: 'disagreement, Clearbit names this company' };
    return { domain: '', why: `disagreement and neither ${cb} nor ${wd} is the company name` };
  }

  if (wd) {
    if (wdMatches) return { domain: wd, why: 'Wikidata, domain is the company name' };
    if (!cbConfident) return { domain: '', why: `Wikidata's ${wd} is not the company name` };
  }

  if (cbConfident) {
    if (cbMatches || (similarity >= 0.8 && weakGuessTldAllowed(cb))) return { domain: cb, why: 'Clearbit confident' };
    return { domain: '', why: `Clearbit names a similar company but ${cb} is not its name` };
  }

  if (cb) {
    // Clearbit matched a different name: only a domain that is this company's own name, on a usual ending
    if (cbMatches && weakGuessTldAllowed(cb)) return { domain: cb, why: 'Clearbit low confidence, domain is the company name' };
    return { domain: '', why: `Clearbit low confidence, ${cb} rejected` };
  }

  return { domain: '', why: 'no candidates' };
}
