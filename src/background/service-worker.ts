import { stateManager } from './state-manager';
import { messageRouter } from './message-router';
import { extractionQueue } from './extraction-queue';
import { storage } from '../shared/storage';
import { MessageType, ExtensionMessage, ExtractionStatus } from '../shared/types';
import { MESSAGE_TIMEOUT } from '../shared/constants';
import { parseDomain } from '../shared/utils';
import { supabaseClient, SUPABASE_URL as SHARED_SUPABASE_URL } from '../shared/supabase';
import { googleSheetsClient } from '../lib/export/google-sheets';
import { ensureSheetHeaders, appendToGoogleSheet } from '../lib/export/google-sheets-api';
import {
  ensureIndeedSession,
  markIndeedSessionHealthy,
  rotateIndeedSession,
  releaseIndeedSession,
  getIndeedSessionStatus,
} from './indeed-session';
import { applyServerAgentPreset, isServerAgent, getServerAgentConfig } from './server-agent';
import { tabsToClose } from './tab-limit';
import { searchBaseUrl, isIndeedAccountSite } from './search-site';

function hostOf(url: string): string {
  try { return new URL(url).hostname; } catch { return ''; }
}

function extractDomainFromUrl(url: string): string {
  const hostname = parseDomain(url);
  return hostname.replace(/^www\./, '');
}

// In-memory cache shared across all resolution calls per service worker lifecycle
const _domainCache = new Map<string, string>();

let activeClientNameForScraping: string | null = null;
let activeClientIdForScraping: string | null = null;

// Track job IDs already appended to Google Sheets to avoid duplicate rows
const _syncedJobIdsToSheets = new Set<string>();

// Pre-load already synced IDs from storage
storage.get<string[]>('synced_job_ids_sheets').then(saved => {
  if (Array.isArray(saved)) {
    saved.forEach(id => _syncedJobIdsToSheets.add(id));
  }
}).catch(() => {});

/** True when Indeed tasks should load a stored account instead of the browser's own sign-in. */
async function usesStoredCookies(targetSite?: string): Promise<boolean> {
  if (targetSite === 'trovolavoro') return false;
  const settings = await storage.getSettings();
  return settings.indeedCookieMode !== 'browser';
}

async function resolveActiveClientName(payloadClientId?: string, payloadClientName?: string): Promise<string | null> {
  if (payloadClientName && payloadClientName.trim() !== '') {
    return payloadClientName.trim();
  }

  const clientsRes = await supabaseClient.getClients();
  const enrolledClients = (clientsRes.data || []) as any[];

  if (payloadClientId) {
    const match = enrolledClients.find((c: any) => c.id === payloadClientId);
    if (match) return match.name;
  }

  const settings = await storage.getSettings();
  if (settings.activeClientName) {
    return settings.activeClientName;
  }

  const clientWithSheet = enrolledClients.find((c: any) => c.spreadsheet_id && c.spreadsheet_id.trim() !== '');
  if (clientWithSheet) {
    return clientWithSheet.name;
  }

  return enrolledClients.length > 0 ? enrolledClients[0].name : null;
}

/**
 * Normalize company name by stripping legal suffixes from the end
 * Only removes suffixes at the very end of the string
 * Handles Italian and International legal suffixes
 * Protects against false positives like "SPA Resort"
 */
function normalizeCompanyName(companyName: string): string {
  if (!companyName) return '';

  // Comprehensive list of legal suffixes (order matters - most specific first)
  const legalSuffixes = [
    // Italian suffixes with dots (most precise)
    /\bS\.p\.A\.$/, /\bS\.r\.l\.$/, /\bS\.c\.a\.$/, /\bS\.c\.p\.A\.$/,
    /\bS\.p\.A$/, /\bS\.r\.l$/, /\bS\.c\.a$/, /\bS\.c\.p\.A$/,

    // Italian suffixes with case-specific patterns to avoid false positives
    /\bSpA$/, /\bSrl$/, /\bSPA$/, /\bSRL$/, /\bsrl$/,

    // French SA variations
    /\bS\.A\.$/, /\bS\.A$/, /\bSA$/,

    // English/American suffixes with dots
    /\bL\.L\.C\.$/, /\bCo\.$/, /\bLtd\.$/, /\bCorp\.$/, /\bInc\.$/,
    /\bCo$/, /\bLtd$/, /\bCorp$/, /\bInc$/,

    // Two-letter international abbreviations (case-specific to avoid false positives)
    /\bPLC$/, /\bAG$/, /\bGmbH$/, /\bLLC$/,

    // Three-letter variations (case-specific)
    /\bltd$/, /\bco$/, /\binc$/, /\bgmbh$/, /\bllc$/,

    // Four+ letter patterns (case-insensitive to handle capitalization)
    /\blimited$/i, /\bincorporated$/i, /\bcorporation$/i, /\bcompany$/i,

    // International variations
    /\bSAS$/, /\bSARL$/, /\bBV$/, /\bNV$/, /\bAB$/, /\bAS$/,
    /\bOy$/, /\bPty$/, /\bLtda$/, /\bZAO$/, /\bOOO$/,

    // General case-insensitive patterns for less common variations
    /\b(?:corporación|sociedad)$/i,
  ];

  let normalized = companyName.trim();

  // Try each pattern exactly once (no iterations to avoid over-stripping)
  for (const pattern of legalSuffixes) {
    if (pattern.test(normalized)) {
      normalized = normalized.replace(pattern, '').trim();
      break; // Stop after first match
    }
  }

  return normalized;
}

/** Returns { domain, matchedName } so we can check name similarity */
async function fetchDomainFromClearbit(companyName: string): Promise<{ domain: string; matchedName: string }> {
  if (!companyName) return { domain: '', matchedName: '' };
  const cached = _domainCache.get(companyName);
  if (cached !== undefined) return { domain: cached, matchedName: '' };

  try {
    // Normalize company name by stripping legal suffixes before API call
    const searchName = normalizeCompanyName(companyName);
    const url = `https://autocomplete.clearbit.com/v1/companies/suggest?query=${encodeURIComponent(searchName)}`;
    const response = await fetch(url, {
      method: 'GET',
      headers: { 'Accept': 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
    if (response.ok) {
      const data = await response.json();
      if (Array.isArray(data) && data.length > 0 && data[0].domain) {
        const domain = data[0].domain as string;
        const matchedName = (data[0].name as string) || '';
        _domainCache.set(companyName, domain);
        return { domain, matchedName };
      }
    }
  } catch { /* network failure */ }

  _domainCache.set(companyName, '');
  return { domain: '', matchedName: '' };
}

async function fetchDomainFromIndeedProfile(profileUrl: string): Promise<string> {
  if (!profileUrl) return '';
  const cached = _domainCache.get(profileUrl);
  if (cached !== undefined) return cached;

  try {
    const response = await fetch(profileUrl, {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        'Accept': 'text/html',
      },
      signal: AbortSignal.timeout(6000),
    });

    if (!response.ok) { _domainCache.set(profileUrl, ''); return ''; }

    const html = await response.text();

    // Pattern 1: data-testid="companyWebsite" href
    const m1 = html.match(/data-testid="companyWebsite"[^>]*href="([^"]+)"/);
    if (m1?.[1]) { const d = extractDomainFromUrl(m1[1]); _domainCache.set(profileUrl, d); return d; }

    // Pattern 2: href before "Company website" label (Italian too)
    const m2 = html.match(/href="(https?:\/\/[^"]+)"[^>]*>\s*(?:Company website|Sito web aziendale|Website)\s*<\/a>/i);
    if (m2?.[1]) { const d = extractDomainFromUrl(m2[1]); _domainCache.set(profileUrl, d); return d; }

    // Pattern 3: JSON-LD Organization url
    const m3 = html.match(/"@type"\s*:\s*"Organization"[^}]*"url"\s*:\s*"([^"]+)"/);
    if (m3?.[1]) { const d = extractDomainFromUrl(m3[1]); _domainCache.set(profileUrl, d); return d; }

  } catch { /* fetch failed */ }

  _domainCache.set(profileUrl, '');
  return '';
}

async function fetchDomainFromLinkedIn(companyName: string): Promise<string> {
  if (!companyName) return '';
  const cacheKey = `linkedin:${companyName}`;
  const cached = _domainCache.get(cacheKey);
  if (cached !== undefined) return cached;

  try {
    // Normalize company name for URL, keeping dots
    const normalized = normalizeCompanyName(companyName)
      .toLowerCase()
      .replace(/[^a-z0-9.]+/g, '-')
      .replace(/^-|-$/g, '');

    if (!normalized) return '';

    const url = `https://www.linkedin.com/company/${normalized}`;
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'Accept': 'text/html',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
      },
      signal: AbortSignal.timeout(6000),
    });

    if (response.ok) {
      const html = await response.text();
      // Look for the website URL in the JSON-LD or raw text
      const jsonLdMatch = html.match(/"sameAs"\s*:\s*"([^"]+)"/);
      if (jsonLdMatch && !jsonLdMatch[1].includes('linkedin.com')) {
        const domain = extractDomainFromUrl(jsonLdMatch[1]);
        if (domain) {
          _domainCache.set(cacheKey, domain);
          return domain;
        }
      }

      // Fallback: look for "companyPageUrl":"https://www.bairesdev.com/"
      const companyUrlMatch = html.match(/"companyPageUrl"\s*:\s*"([^"]+)"/);
      if (companyUrlMatch && !companyUrlMatch[1].includes('linkedin.com')) {
        const domain = extractDomainFromUrl(companyUrlMatch[1]);
        if (domain) {
          _domainCache.set(cacheKey, domain);
          return domain;
        }
      }
    }
  } catch { /* fetch failed */ }

  _domainCache.set(cacheKey, '');
  return '';
}

// Supabase config
const SUPABASE_URL = SHARED_SUPABASE_URL;
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyAgCiAgICAicm9sZSI6ICJhbm9uIiwKICAgICJpc3MiOiAic3VwYWJhc2UtZGVtbyIsCiAgICAiaWF0IjogMTY0MTc2OTIwMCwKICAgICJleHAiOiAxNzk5NTM1NjAwCn0.dc_X5iR_VP_qT0zsiyj_I_OZ2T9FtRU2BBNWN8Bu4GE';

async function fetchDomainFromSupabase(companyName: string): Promise<string> {
  if (!companyName) return '';
  const cacheKey = `supa:${companyName}`;
  const cached = _domainCache.get(cacheKey);
  if (cached !== undefined) return cached;

  // Helper: fire a single query against the Dbase table and return domain or ''
  const queryDbase = async (filterValue: string): Promise<string> => {
    try {
      // Table name URL-encoded: "Dbase - 24/6/26" -> "Dbase%20-%2024%2F6%2F26"
      const url = `${SUPABASE_URL}/rest/v1/Dbase%20-%2024%2F6%2F26` +
        `?select=Company%20Website` +
        `&Company%20Name=ilike.${filterValue}` +
        `&limit=1`;
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          'apikey': SUPABASE_ANON_KEY,
          'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
          'Accept': 'application/json',
        },
        signal: AbortSignal.timeout(3000),
      });
      if (!response.ok) return '';
      const data = await response.json();
      if (!Array.isArray(data) || data.length === 0) return '';
      const website = data[0]['Company Website'] as string | undefined;
      if (!website) return '';
      return extractDomainFromUrl(website.startsWith('http') ? website : `https://${website}`);
    } catch {
      return '';
    }
  };

  try {
    const normalized = normalizeCompanyName(companyName);

    // Pass 1: Exact case-insensitive match on the original company name
    // e.g. "Esseci Studi e Consulenze Srl" -> ilike."Esseci Studi e Consulenze Srl"
    let domain = await queryDbase(encodeURIComponent(companyName));
    if (domain) {
      console.log(`[RecruitScout Dbase] ${companyName}: exact match -> ${domain}`);
      _domainCache.set(cacheKey, domain);
      return domain;
    }

    // Pass 2: Trailing wildcard match on normalized name (strips Srl, SpA, Inc, GmbH etc.)
    // Matches e.g. "Esseci Studi e Consulenze" against DB row "Esseci Studi e Consulenze S.r.l."
    if (normalized && normalized !== companyName) {
      domain = await queryDbase(`${encodeURIComponent(normalized)}*`);
      if (domain) {
        console.log(`[RecruitScout Dbase] ${companyName}: normalized match -> ${domain}`);
        _domainCache.set(cacheKey, domain);
        return domain;
      }
    }

    // Pass 3: Prefix/fuzzy match using wildcards on normalized name
    // e.g. "Esseci Studi" -> ilike.Esseci%20Studi*
    // Only run if the search term is long enough to avoid accidental false positives
    const searchTerm = normalized || companyName;
    if (searchTerm.length >= 5) {
      domain = await queryDbase(`${encodeURIComponent(searchTerm)}*`);
      if (domain) {
        console.log(`[RecruitScout Dbase] ${companyName}: fuzzy match -> ${domain}`);
        _domainCache.set(cacheKey, domain);
        return domain;
      }
    }

    console.log(`[RecruitScout Dbase] ${companyName}: no match in any pass`);
  } catch (e: any) {
    console.warn(`[RecruitScout Dbase] ${companyName}: lookup skipped (${e?.name || e?.message || 'offline'})`);
  }

  _domainCache.set(cacheKey, '');
  return '';
}


async function fetchDomainFromWikidata(companyName: string): Promise<string> {
  if (!companyName) return '';
  const cacheKey = `wiki:${companyName}`;
  const cached = _domainCache.get(cacheKey);
  if (cached !== undefined) return cached;

  try {
    // Normalize company name by stripping legal suffixes before API call
    const searchName = normalizeCompanyName(companyName);
    // Step 1: Search Wikidata for the company entity
    const searchUrl = `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(searchName)}&language=it&type=item&format=json&origin=*&limit=3`;
    const searchRes = await fetch(searchUrl, {
      headers: { 'Accept': 'application/json' },
      signal: AbortSignal.timeout(5000),
    });

    if (!searchRes.ok) { _domainCache.set(cacheKey, ''); return ''; }

    const searchData = await searchRes.json();
    const results = searchData?.search || [];
    if (results.length === 0) { _domainCache.set(cacheKey, ''); return ''; }

    // Step 2: Fetch claims for top result and look for P856 (official website)
    const entityId = results[0].id;
    const claimsUrl = `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${entityId}&props=claims&format=json&origin=*`;
    const claimsRes = await fetch(claimsUrl, {
      headers: { 'Accept': 'application/json' },
      signal: AbortSignal.timeout(5000),
    });

    if (!claimsRes.ok) { _domainCache.set(cacheKey, ''); return ''; }

    const claimsData = await claimsRes.json();
    const claims = claimsData?.entities?.[entityId]?.claims;
    // P856 = official website
    const websiteClaims = claims?.P856;
    if (websiteClaims && websiteClaims.length > 0) {
      const website = websiteClaims[0]?.mainsnak?.datavalue?.value as string;
      if (website) {
        const domain = extractDomainFromUrl(website.startsWith('http') ? website : `https://${website}`);
        console.log(`[RecruitScout Wikidata] ${companyName}: found -> ${domain}`);
        _domainCache.set(cacheKey, domain);
        return domain;
      }
    }
    console.log(`[RecruitScout Wikidata] ${companyName}: no official website in Wikidata`);
  } catch (e: any) {
    console.warn(`[RecruitScout Wikidata] ${companyName}: lookup skipped`, e?.message || e);
  }

  _domainCache.set(cacheKey, '');
  return '';
}

async function fetchDomainFromSearchEngine(companyName: string, location?: string): Promise<string> {
  if (!companyName) return '';
  const cacheKey = `search:${companyName}:${location || ''}`;
  const cached = _domainCache.get(cacheKey);
  if (cached !== undefined) return cached;

  try {
    // Construct search query
    const cleanName = normalizeCompanyName(companyName);
    let query = `"${cleanName}"`;
    if (location) {
      // Clean location (e.g., "Roma, Lazio" -> "Roma")
      const cleanLoc = location.split(',')[0].trim();
      query += ` "${cleanLoc}"`;
    }
    query += ` official website Italy`;

    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'Accept': 'text/html',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
      },
      signal: AbortSignal.timeout(6000),
    });

    if (response.ok) {
      const html = await response.text();
      // Extract DuckDuckGo redirect URLs
      const urls = [...html.matchAll(/href="\/\/duckduckgo\.com\/l\/\?uddg=([^"&]+)/g)]
        .map(m => decodeURIComponent(m[1]));
      
      // Filter out common directories and social media
      const validUrls = urls.filter(u => {
        try {
          const uObj = new URL(u);
          const hostname = uObj.hostname.toLowerCase();
          const skipList = ['linkedin.com', 'wikipedia.org', 'facebook.com', 'instagram.com', 'bloomberg.com', 'crunchbase.com', 'indeed.com', 'glassdoor.com', 'monster.com', 'infojobs.it', 'youtube.com', 'twitter.com', 'tiktok.com', 'bedsandhotels.com', 'dnb.com', 'zoominfo.com', 'apollo.io', 'cerved.com', 'ufficiocamerale.it', 'registroimprese.it', 'paginegialle.it', 'kompass.com', 'pitchbook.com', 'reuters.com', 'cibus.it', 'usetorg.com', 'databasesets.com'];
          return !skipList.some(skip => hostname.includes(skip));
        } catch { return false; }
      });

      if (validUrls.length > 0) {
        const domain = extractDomainFromUrl(validUrls[0]);
        if (domain) {
          console.log(`[RecruitScout Search Engine] ${companyName}: found -> ${domain}`);
          _domainCache.set(cacheKey, domain);
          return domain;
        }
      }
    }
    console.log(`[RecruitScout Search Engine] ${companyName}: no valid results`);
  } catch (e: any) {
    console.warn(`[RecruitScout Search Engine] ${companyName}: lookup skipped`, e?.message || e);
  }

  _domainCache.set(cacheKey, '');
  return '';
}


const STOP_WORDS = new Set(['the', 'and', 'for', 'group', 'services', 'company', 'inc', 'llc', 'corp', 'ltd', 'spa', 'srl']);

/** Compute word-overlap similarity between two company names (0–1) */
function nameSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, ' ').split(/\s+/).filter(w => w.length > 1 && !STOP_WORDS.has(w));
  const wordsA = new Set(normalize(a));
  const wordsB = new Set(normalize(b));
  if (wordsA.size === 0 || wordsB.size === 0) return 0;
  const common = [...wordsA].filter(w => wordsB.has(w)).length;
  return common / Math.max(wordsA.size, wordsB.size);
}

/** Validate domain using safety check (no network requests - bypasses CORS) */
async function validateDomain(domain: string, companyName: string): Promise<boolean> {
  if (!domain || !companyName) return false;
  const cacheKey = `safety:${domain}:${companyName}`;
  const cached = _domainCache.get(cacheKey);
  if (cached !== undefined) return cached === '1';

  // Safety check: domain name should contain company name
  // Remove common TLDs and extract the core domain name
  let domainCore = domain
    .replace(/\.(com|it|net|org|io|co|uk|eu|us|de|fr|es|pt|br|mx|ar|cl|pe|co\.uk|com\.au)$/i, '')
    .toLowerCase();

  // Extract words from company name (for multi-word names like "VOG PRODUCTS")
  const companyWords = companyName.toLowerCase()
    .replace(/[^a-z0-9\s]/g, '') // Keep letters, numbers, and spaces
    .split(/\s+/)
    .filter(word => word.length > 1 && !STOP_WORDS.has(word)); // Filter out short and stop words

  // Check if domain contains any significant company word
  // Use original domain with hyphens preserved for word comparison
  let foundMatch = false;
  for (const word of companyWords) {
    // Direct match (domainCore equals word)
    if (domainCore === word) {
      foundMatch = true;
      break;
    }
    // Strict containment (only for longer significant words)
    if (word.length >= 4 && domainCore.includes(word)) {
      foundMatch = true;
      break;
    }
  }

  if (!foundMatch && companyWords.length > 0) {
    const joined = companyWords.join('');
    if (domainCore === joined || domainCore.startsWith(joined) || joined.startsWith(domainCore)) {
      foundMatch = true;
    }
  }

  _domainCache.set(cacheKey, foundMatch ? '1' : '0');
  return foundMatch;
}

/**
 * Core resolver: run Clearbit + Wikidata in PARALLEL, cross-validate,
 * optionally confirm with HEAD request. Returns best domain or ''.
 */
async function resolveCompanyDomain(companyName: string): Promise<string> {
  const [clearbitResult, wikidataDomain] = await Promise.all([
    fetchDomainFromClearbit(companyName),
    fetchDomainFromWikidata(companyName),
  ]);

  const { domain: clearbitDomain, matchedName } = clearbitResult;
  const similarity = nameSimilarity(companyName, matchedName);
  const clearbitConfident = !!clearbitDomain && similarity >= 0.45;

  console.log(`[RecruitScout] ${companyName}: clearbit="${clearbitDomain}"(sim=${similarity.toFixed(2)}) wikidata="${wikidataDomain}"`);

  let winner = '';

  if (clearbitConfident && wikidataDomain) {
    if (clearbitDomain === wikidataDomain) {
      winner = clearbitDomain;
      console.log(`[RecruitScout] ${companyName}: ✅ both agree -> ${winner}`);
    } else {
      winner = wikidataDomain;
      console.log(`[RecruitScout] ${companyName}: ⚖️ disagreement, trusting Wikidata -> ${winner}`);
    }
  } else if (wikidataDomain) {
    winner = wikidataDomain;
    console.log(`[RecruitScout] ${companyName}: 📖 Wikidata only -> ${winner}`);
  } else if (clearbitConfident) {
    winner = clearbitDomain;
    console.log(`[RecruitScout] ${companyName}: 🔵 Clearbit confident -> ${winner}`);
  } else if (clearbitDomain) {
    console.log(`[RecruitScout] ${companyName}: ⚠️ Clearbit low confidence, validating ${clearbitDomain}...`);
    const valid = await validateDomain(clearbitDomain, companyName);
    winner = valid ? clearbitDomain : '';
    console.log(`[RecruitScout] ${companyName}: SAFETY CHECK -> ${valid ? 'accepted' : 'rejected'}`);
  }

  return winner;
}

/** Fire-and-forget: upsert a newly resolved domain into the Dbase - 24/6/26 table so the DB grows over time */
async function saveToSupabase(companyName: string, domain: string): Promise<void> {
  // Instantly cache it in memory to prevent race conditions (duplicate saves for the same company in a single batch)
  _domainCache.set(`supa:${companyName}`, domain);

  try {
    // Table name URL-encoded: "Dbase - 24/6/26" -> "Dbase%20-%2024%2F6%2F26"
    const response = await fetch(
      `${SUPABASE_URL}/rest/v1/Dbase%20-%2024%2F6%2F26`,
      {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_ANON_KEY,
          'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
          'Content-Type': 'application/json',
          'Prefer': 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify({ 'Company Name': companyName, 'Company Website': domain }),
        signal: AbortSignal.timeout(5000),
      }
    );
    if (response.ok || response.status === 201) {
      console.log(`[RecruitScout Dbase] saved: ${companyName} -> ${domain}`);
    } else {
      console.warn(`[RecruitScout Dbase] save failed for ${companyName}: ${response.status}`);
    }
  } catch (e: any) {
    console.warn(`[RecruitScout Dbase] save skipped for ${companyName}:`, e?.name || e?.message || 'offline');
  }
}

/** Extract a company website URL directly from the job description text */
function extractDomainFromDescription(description: string, _company: string): string {
  if (!description) return '';
  const skip = ['linkedin', 'indeed', 'facebook', 'twitter', 'instagram', 'glassdoor',
    'infojobs', 'monster', 'wikipedia', 'youtube', 'google',
    // URL shorteners — never valid company domains
    't.ly', 'bit.ly', 'tinyurl', 'ow.ly', 'goo.gl', 'buff.ly', 'short', 'rebrand.ly'];
  const urlMatches = [...description.matchAll(/https?:\/\/(?:www\.)?([a-zA-Z0-9-]+\.[a-z]{2,}(?:\.[a-z]{2,})?)/g)];
  for (const match of urlMatches) {
    const domain = match[1].toLowerCase();
    if (!skip.some(s => domain.includes(s))) return domain;
  }
  const bareMatches = [...description.matchAll(/\bwww\.([a-zA-Z0-9-]+\.[a-z]{2,}(?:\.[a-z]{2,})?)\b/g)];
  for (const match of bareMatches) {
    const domain = match[1].toLowerCase();
    if (!skip.some(s => domain.includes(s))) return domain;
  }
  return '';
}

/**
 * Generate the same deterministic job ID used by SupabaseClient.formatJob().
 * Keeps the deduplication key consistent across both layers.
 */
function generateJobId(url: string, title: string, company: string): string {
  const str = `${url}|${title}|${company}`;
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash;
  }
  return Math.abs(hash).toString(36);
}

/**
 * enrichAndSave — deduplicate BEFORE enrichment to avoid wasted API calls.
 *
 * Deduplication order (cheapest first):
 *   1. Local Chrome storage  — instant, free, works offline
 *   2. Supabase jobs table   — cross-node source of truth for swarm mode
 *
 * Returns { newCount, skippedCount } so callers can decide whether to keep
 * paginating (if the whole page was duplicates, stop early).
 */
async function enrichAndSave(jobs: any[]): Promise<{ newCount: number; skippedCount: number }> {
  if (!jobs || jobs.length === 0) return { newCount: 0, skippedCount: 0 };

  const settings = await storage.getSettings();
  const friendName = settings.friendName || '';
  const workerId = friendName || settings.instanceId || 'unknown';
  const fallbackClient = settings.activeClientName || null;

  // Map jobs to inject the active client name and client_id
  const processedJobs = jobs.map(job => ({
    ...job,
    client: job.client || activeClientNameForScraping || fallbackClient,
    client_id: job.client_id || activeClientIdForScraping || undefined
  }));

  // ── Step 1: Build ID set from incoming jobs ───────────────────────────────
  const incomingWithIds = processedJobs.map(job => ({
    job,
    id: generateJobId(job.url || '', job.title || '', job.company || ''),
  }));

  // ── Step 2: Filter against local Chrome storage (fast, no network) ────────
  const localJobs = await storage.getJobs();
  const localKnownIds = new Set(localJobs.map((j: any) => generateJobId(j.url || '', j.title || '', j.company || '')));

  const notInLocal = incomingWithIds.filter(({ id }) => !localKnownIds.has(id));

  // ── Step 3: Cross-check Supabase for swarm accuracy (other nodes may have ─
  //           scraped these jobs even though our local storage is empty)      ─
  let trulyNew = notInLocal;
  if (notInLocal.length > 0) {
    const supabaseKnownIds = await supabaseClient.checkExistingIds(notInLocal.map(({ id }) => id));
    trulyNew = notInLocal.filter(({ id }) => !supabaseKnownIds.has(id));
  }

  const skippedCount = jobs.length - trulyNew.length;
  const newCount = trulyNew.length;

  let enriched: any[] = trulyNew.map(t => t.job);
  if (newCount > 0) {
    console.log(`[RecruitScout] 🆕 ${newCount} new jobs to enrich, ${skippedCount} already known — skipping duplicates.`);

    // ── Step 4: Enrich ONLY the new jobs ─────────────────────────────────────
    enriched = await Promise.all(trulyNew.map(async ({ job }) => {
      const metadata = { ...job.metadata, extractedBy: workerId };
      const jobWithMeta = { ...job, metadata, workerId };

      if (!jobWithMeta.company) return jobWithMeta;

      // PRE-ENRICHMENT: Clean messy company names (e.g. "Munters Humidity Control Italy S.r.l. (IT02)") 
      // by extracting the clean canonical name directly from the Indeed profile URL if it exists.
      const profileUrl = jobWithMeta.metadata?.companyProfileLink as string | undefined;
      if (profileUrl) {
        const match = profileUrl.match(/\/cmp\/([^/?]+)/);
        if (match && match[1]) {
          const cleanName = decodeURIComponent(match[1]).replace(/-/g, ' ').trim();
          if (cleanName && cleanName.length > 1) {
            console.log(`[RecruitScout] Cleaned company name: "${jobWithMeta.company}" -> "${cleanName}"`);
            jobWithMeta.company = cleanName;
          }
        }
      }

      try {
        // Priority 1: Dbase - 24/6/26 (large curated DB — fastest, no external API needed)
        const supaDomain = await fetchDomainFromSupabase(jobWithMeta.company);
        if (supaDomain) {
          console.log(`[RecruitScout] ${jobWithMeta.company}: domain from Dbase -> ${supaDomain}`);
          return { ...jobWithMeta, companyDomain: supaDomain };
        }

        // Priority 2: Clearbit + Wikidata in parallel with cross-validation
        const resolvedDomain = await resolveCompanyDomain(jobWithMeta.company);
        if (resolvedDomain) {
          saveToSupabase(jobWithMeta.company, resolvedDomain);
          return { ...jobWithMeta, companyDomain: resolvedDomain };
        }

        // Priority 3: Search Engine Fallback
        const searchDomain = await fetchDomainFromSearchEngine(jobWithMeta.company, jobWithMeta.location);
        if (searchDomain) {
          saveToSupabase(jobWithMeta.company, searchDomain);
          return { ...jobWithMeta, companyDomain: searchDomain };
        }

        // Priority 4: Indeed company profile page
        const profileUrl = jobWithMeta.metadata?.companyProfileLink as string | undefined;
        if (profileUrl) {
          const domain = await fetchDomainFromIndeedProfile(profileUrl);
          if (domain) {
            console.log(`[RecruitScout] ${jobWithMeta.company}: domain from Indeed profile -> ${domain}`);
            saveToSupabase(jobWithMeta.company, domain);
            return { ...jobWithMeta, companyDomain: domain };
          }
        }

        // Priority 5: Guess LinkedIn profile and fetch (last resort)
        const linkedInDomain = await fetchDomainFromLinkedIn(jobWithMeta.company);
        if (linkedInDomain) {
          console.log(`[RecruitScout] ${jobWithMeta.company}: domain from LinkedIn -> ${linkedInDomain}`);
          saveToSupabase(jobWithMeta.company, linkedInDomain);
          return { ...jobWithMeta, companyDomain: linkedInDomain };
        }
      } catch (e: any) {
        console.warn(`[RecruitScout] enrichment skipped for ${jobWithMeta.company}:`, e?.message || e);
      }
      return jobWithMeta;
    }));
  }

  // ── Step 5: Persist ──────────────────────────────────────────────────────
  // We always perform the upsert even if newCount is 0, because Click-Through 
  // might be sending an "upgrade" to an existing job (adding the description).
  const finalJobs = incomingWithIds.map(({ job, id }) => {
    const newlyEnriched = enriched.find(e => generateJobId(e.url || '', e.title || '', e.company || '') === id);
    if (newlyEnriched) return newlyEnriched;

    const existing = localJobs.find((j: any) => generateJobId(j.url || '', j.title || '', j.company || '') === id);
    if (existing) {
      return {
        ...existing,
        // Always carry the current session's client stamp forward.
        // 'existing' is from the local cache and won't have the client name
        // set for this scraping session, causing triggerAutomaticGoogleSheetsSync
        // to silently skip the job (it only processes jobs where job.client is truthy).
        client: job.client || existing.client,
        client_id: job.client_id || existing.client_id,
        description: job.description || existing.description,
        salary: job.salary || existing.salary,
        metadata: { ...existing.metadata, ...job.metadata }
      };
    }
    return job;
  });
  await storage.addJobs(finalJobs);

  // ── Step 6: Persist to Supabase & auto-sync to Google Sheets ─────────────
  // Google Sheets sync runs INDEPENDENTLY of Supabase success/failure.
  // A partial Supabase batch failure (e.g. rate-limit on one batch) must NOT
  // block jobs from reaching the client's Google Sheet.
  supabaseClient.upsertJobs(finalJobs, workerId).then(result => {
    if (result.error) {
      console.error('[RecruitScout] Supabase sync error (non-fatal for Sheets):', result.error);
    }
  }).catch(err => {
    console.error('[RecruitScout] Supabase upsert threw:', err);
  });

  // Always attempt Google Sheets auto-sync regardless of Supabase outcome
  triggerAutomaticGoogleSheetsSync(finalJobs).catch(err => {
    console.error('[RecruitScout] Auto-Sheets Sync failed:', err);
  });

  return { newCount, skippedCount };
}

function sanitizeCell(val: any): string {
  if (!val) return '';
  let s = String(val).trim();
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  if (s.length > 49000) s = s.substring(0, 49000) + '\n...[truncated]';
  return s;
}

async function triggerAutomaticGoogleSheetsSync(jobs: any[]) {
  if (!jobs || jobs.length === 0) return;

  // Sheets auth comes from Chrome's Google sign-in (chrome.identity), which a
  // server Chromium does not have: the jobs stay in Supabase for a later sync.
  if (await isServerAgent()) {
    console.log(`[RecruitScout] Server agent: ${jobs.length} job(s) saved to Supabase; Google Sheets sync skipped (no Google sign-in on the server).`);
    return;
  }

  const engineSettings = await storage.getSettings();
  const clientsRes = await supabaseClient.getClients();
  const enrolledClients = (clientsRes.data || []) as any[];

  // Find a fallback/default client with a connected spreadsheet
  let defaultClient = enrolledClients.find((c: any) => c.name === engineSettings.activeClientName);
  if (!defaultClient && enrolledClients.length > 0) {
    defaultClient = enrolledClients.find((c: any) => c.spreadsheet_id && c.spreadsheet_id.trim() !== '') || enrolledClients[0];
  }

  const clientJobsMap: Record<string, any[]> = {};
  let noClientCount = 0;

  for (const job of jobs) {
    let clientMatch: any = null;
    if (job.client_id) {
      clientMatch = enrolledClients.find((c: any) => c.id === job.client_id);
    }
    if (!clientMatch && job.client) {
      clientMatch = enrolledClients.find((c: any) => c.name?.toLowerCase().trim() === job.client?.toLowerCase().trim() || c.id === job.client);
    }

    const clientKey = clientMatch ? clientMatch.name : (job.client || defaultClient?.name || (engineSettings.googleSheetsConfig?.spreadsheetId ? '__direct_sheet__' : null));
    if (clientKey) {
      if (!clientJobsMap[clientKey]) {
        clientJobsMap[clientKey] = [];
      }
      clientJobsMap[clientKey].push(job);
    } else {
      noClientCount++;
    }
  }

  if (noClientCount > 0) {
    console.log(`[RecruitScout] ℹ️ ${noClientCount} job(s) could not be mapped to any connected Google Spreadsheet. Enroll a client or connect a sheet in the dashboard.`);
  }

  const clientKeys = Object.keys(clientJobsMap);
  if (clientKeys.length === 0) {
    return;
  }

  for (const clientKey of clientKeys) {
    let spreadsheetId = '';
    let sheetName = 'Sheet1';
    let clientDisplayName = clientKey;

    if (clientKey === '__direct_sheet__') {
      spreadsheetId = engineSettings.googleSheetsConfig?.spreadsheetId || '';
      sheetName = engineSettings.googleSheetsConfig?.sheetName || 'Sheet1';
      clientDisplayName = 'Connected Spreadsheet';
    } else {
      const client = enrolledClients.find((c: any) => c.name?.toLowerCase().trim() === clientKey.toLowerCase().trim() || c.id === clientKey);
      if (!client || !client.spreadsheet_id) {
        console.warn(`[RecruitScout] Enrolled client "${clientKey}" has no connected spreadsheet_id. Skipping.`);
        continue;
      }
      spreadsheetId = client.spreadsheet_id;
      sheetName = client.sheet_name || 'Sheet1';
      clientDisplayName = client.name;
    }

    let clientJobs = clientJobsMap[clientKey];

    // Filter jobs: Spanish Companies Whitelist Filter
    const hasSpanishJobs = clientJobs.some((job: any) => job.source === 'es.indeed.com');
    if (hasSpanishJobs) {
      const whitelistActive = engineSettings.spanishWhitelistEnabled !== false;
      if (whitelistActive) {
        const spanishWhitelist = await supabaseClient.getSpanishCompanies();
        const beforeCount = clientJobs.length;
        clientJobs = clientJobs.filter((job: any) => {
          if (job.source !== 'es.indeed.com') return true;
          if (spanishWhitelist.size === 0) return false;
          return spanishWhitelist.has((job.company || '').toLowerCase().trim());
        });
        const dropped = beforeCount - clientJobs.length;
        if (dropped > 0) {
          console.log(`[RecruitScout] 🇪🇸 Spanish whitelist: filtered out ${dropped} job(s) not in Spanish_Companies.`);
        }
      }
    }

    // Filter jobs: Recruiters Filter
    if (engineSettings.filterRecruitersEnabled) {
      // Only the name column is needed to recognise recruiter agencies (Recruiters has no 'Agency Name' column)
      const recruitersRes = await supabaseClient.getRecruiters(undefined, false, ['Name']);
      if (!recruitersRes.error && recruitersRes.data) {
        const recruiterNames = new Set<string>();
        for (const r of recruitersRes.data) {
          if (r.Name) recruiterNames.add(r.Name.toLowerCase().trim());
          if (r['Agency Name']) recruiterNames.add(r['Agency Name'].toLowerCase().trim());
        }
        clientJobs = clientJobs.filter((job: any) => {
          const compName = (job.company || '').toLowerCase().trim();
          return !recruiterNames.has(compName);
        });
      }
    }

    // Filter out jobs that have already been appended to THIS client's Google Sheet
    const unsyncedJobs = clientJobs.filter((job: any) => {
      const jobId = generateJobId(job.url || '', job.title || '', job.company || '');
      const syncKey = `${spreadsheetId}:${jobId}`;
      return !_syncedJobIdsToSheets.has(syncKey);
    });

    if (unsyncedJobs.length === 0) {
      console.log(`[RecruitScout] ℹ️ All ${clientJobs.length} job(s) for "${clientDisplayName}" already synced to Google Sheets. Skipping duplicate append.`);
      continue;
    }

    const headers = [
      'job_title',
      'company',
      'company_domain',
      'job_location',
      'description',
      'job_post_url',
      'date_posted',
      'employment_type',
      'salary',
      'status',
      'source'
    ];

    // Ensure all jobs have domain
    for (const job of unsyncedJobs) {
      if (job.company && !job.companyDomain) {
        const supaDomain = await fetchDomainFromSupabase(job.company);
        if (supaDomain) {
          job.companyDomain = supaDomain;
        }
      }
    }

    const rows = unsyncedJobs.map(job => [
      sanitizeCell(job.title || ''),
      sanitizeCell(job.company || ''),
      sanitizeCell(job.companyDomain || job.companydomain || ''),
      sanitizeCell(job.location || ''),
      sanitizeCell(job.description || ''),
      sanitizeCell(job.url || ''),
      sanitizeCell(job.datePosted || job.dateposted || ''),
      sanitizeCell(job.employmentType || job.employmenttype || ''),
      sanitizeCell(job.salary || ''),
      sanitizeCell(job.status || 'Active'),
      sanitizeCell(job.source || '')
    ]);

    try {
      // Ensure row 1 has headers (only writes headers once if empty)
      await ensureSheetHeaders(spreadsheetId, sheetName, headers);

      console.log(`[RecruitScout] 🚀 Appending ${unsyncedJobs.length} newly scraped job(s) to "${clientDisplayName}" (sheet: "${sheetName}")...`);
      await appendToGoogleSheet(spreadsheetId, sheetName, rows);
      console.log(`[RecruitScout] ✅ Successfully synced ${unsyncedJobs.length} job(s) to "${clientDisplayName}" sheet "${sheetName}" via Google Sheets API.`);

      // Mark jobs as synced for this specific spreadsheet
      for (const job of unsyncedJobs) {
        const jobId = generateJobId(job.url || '', job.title || '', job.company || '');
        _syncedJobIdsToSheets.add(`${spreadsheetId}:${jobId}`);
      }
      const idList = Array.from(_syncedJobIdsToSheets).slice(-5000);
      storage.set('synced_job_ids_sheets', idList).catch(() => {});
    } catch (err) {
      console.error(`[RecruitScout] ❌ Live Sheets sync failed for "${clientDisplayName}":`, err);
    }
  }
}

/** Outcome of one queue check, so the popup can say why nothing ran. */
type PollResult = {
  found: boolean;
  reason?: 'busy' | 'already-polling' | 'polling-off' | 'no-tasks' | 'error' | 'blocked' | 'no-account';
  error?: string;
  /** With reason 'blocked' or 'no-account': when this agent takes tasks again. */
  retryAt?: string;
};

/** A bot challenge kept coming back after every recovery attempt on a page. */
class ScrapeBlockedError extends Error {
  constructor(public readonly reason: string, pageCount: number) {
    super(`Blocked by a bot challenge on page ${pageCount} after 3 recovery attempts: ${reason}`);
    this.name = 'ScrapeBlockedError';
  }
}

/** Stored-cookie mode with no usable Indeed account free: never scrape logged out. */
class NoIndeedAccountError extends Error {
  constructor(message = 'No usable Indeed account is free') {
    super(message);
    this.name = 'NoIndeedAccountError';
  }
}

/** How long an agent stays off the queue after a block, so it does not burn through accounts. */
const BLOCK_COOLDOWN_MINUTES = 20;
/** How long an agent waits for an Indeed account to come free before checking again. */
const NO_ACCOUNT_WAIT_MINUTES = 5;
/** Until when, and why, this agent takes no queue tasks. */
const PAUSED_KEY = 'recruitscout_paused';
type AgentPause = { until: string; reason: 'blocked' | 'no-account' };

/**
 * Background Service Worker - Main orchestration hub
 */
class ServiceWorker {
  private isInstalled = false;
  private currentTabId: number | null = null;
  private extractionInterval: number | null = null;
  // Instant abort flag — set synchronously so every await checkpoint sees it immediately
  private abortRequested = false;
  private isPollingQueue = false;
  // Extractions actually running in this service worker. The saved state can say
  // "running" after a restart even though nothing is; this tells the two apart.
  private activeRuns = 0;

  constructor() {
    this.initialize().catch(err => {
      console.warn('[RecruitScout] Service Worker initialization warning:', err);
    });
  }

  private async initialize(): Promise<void> {
    // Initialize storage manager
    await storage.initialize();

    // Initialize state manager
    await stateManager.initialize();

    // Server agent: name it and turn polling on before the first queue alarm
    await applyServerAgentPreset().catch(err => console.warn('[RecruitScout] Server agent preset failed:', err));

    // Setup message handlers
    this.setupMessageHandlers();

    // Setup event listeners
    this.setupEventListeners();

    console.log('[RecruitScout] Service Worker initialized');
  }

  private setupMessageHandlers(): void {
    console.log('[RecruitScout] Setting up message handlers...');

    // Get current state
    messageRouter.on(MessageType.GET_STATE, async () => {
      console.log('[RecruitScout] Handling GET_STATE');
      return stateManager.getState();
    });

    // Update state
    messageRouter.on(MessageType.UPDATE_STATE, async (message) => {
      console.log('[RecruitScout] Handling UPDATE_STATE');
      await stateManager.setState(message.payload);
      return stateManager.getState();
    });

    // Start extraction
    messageRouter.on(MessageType.START_EXTRACTION, async (message, sender) => {
      console.log('[RecruitScout] Handling START_EXTRACTION', { payload: message.payload, sender });

      const payloadClientId: string | undefined = message.payload?.options?.client_id ?? message.payload?.client_id;
      const payloadClientName: string | undefined = message.payload?.options?.client_name ?? message.payload?.client_name;
      const resolvedClientName = await resolveActiveClientName(payloadClientId, payloadClientName);

      if (resolvedClientName) {
        console.log(`[RecruitScout] START_EXTRACTION: assigned to client "${resolvedClientName}" for live Google Sheets sync.`);
      }

      try {
        activeClientNameForScraping = resolvedClientName;
        activeClientIdForScraping = payloadClientId || null;
        return await this.startExtraction(message.payload, sender);
      } finally {
        activeClientNameForScraping = null;
        activeClientIdForScraping = null;
      }
    });

    // Start bulk extraction
    messageRouter.on(MessageType.START_BULK_EXTRACTION, async (message, sender) => {
      console.log('[RecruitScout] Handling START_BULK_EXTRACTION', { payload: message.payload, sender });

      const payloadClientId: string | undefined = message.payload?.options?.client_id ?? message.payload?.client_id;
      const payloadClientName: string | undefined = message.payload?.options?.client_name ?? message.payload?.client_name;
      const resolvedClientName = await resolveActiveClientName(payloadClientId, payloadClientName);

      if (resolvedClientName) {
        console.log(`[RecruitScout] START_BULK_EXTRACTION: assigned to client "${resolvedClientName}" for live Google Sheets sync.`);
      }

      const useStored = await usesStoredCookies(message.payload?.options?.target_site);
      if (useStored) {
        await ensureIndeedSession(await this.getActiveWorkerId());
      }

      try {
        activeClientNameForScraping = resolvedClientName;
        activeClientIdForScraping = payloadClientId || null;
        return await this.startBulkExtraction(message.payload, sender);
      } finally {
        activeClientNameForScraping = null;
        activeClientIdForScraping = null;
        if (useStored) await releaseIndeedSession().catch(() => {});
      }
    });

    // Stop extraction
    messageRouter.on(MessageType.STOP_EXTRACTION, async () => {
      console.log('[RecruitScout] Handling STOP_EXTRACTION');
      const settings = await storage.getSettings();
      if (settings.pollingEnabled) {
        await storage.setSettings({ ...settings, pollingEnabled: false });
      }
      return this.stopExtraction();
    });

    // Pause extraction
    messageRouter.on(MessageType.PAUSE_EXTRACTION, async () => {
      console.log('[RecruitScout] Handling PAUSE_EXTRACTION');
      return this.pauseExtraction();
    });

    // Get jobs
    messageRouter.on(MessageType.GET_JOBS, async () => {
      console.log('[RecruitScout] Handling GET_JOBS');
      return await storage.getJobs();
    });

    // Add jobs — enrich company domains in background before saving
    messageRouter.on(MessageType.ADD_JOBS, async (message) => {
      const jobs = message.payload as any[];
      await enrichAndSave(jobs);
      return await storage.getJobs();
    });

    // Update job
    messageRouter.on(MessageType.UPDATE_JOB, async (message) => {
      const { id, updates } = message.payload;
      await storage.updateJob(id, updates);
      return { success: true };
    });

    // Delete jobs
    messageRouter.on(MessageType.DELETE_JOBS, async (message) => {
      await storage.deleteJobs(message.payload);

      // Also delete from Supabase (fire-and-forget)
      if (message.payload && message.payload.length > 0) {
        supabaseClient.deleteJobs(message.payload).then(result => {
          if (result.error) {
            console.error('[RecruitScout] Supabase delete error:', result.error);
          } else {
            console.log(`[RecruitScout] Supabase delete: ${result.data?.deleted} jobs deleted`);
          }
        });
      }

      return await storage.getJobs();
    });

    // Export jobs
    messageRouter.on(MessageType.EXPORT_JOBS, async (message) => {
      return this.exportJobs(message.payload);
    });

    // Get settings
    messageRouter.on(MessageType.GET_SETTINGS, async () => {
      return await storage.getSettings();
    });

    // Update settings
    messageRouter.on(MessageType.UPDATE_SETTINGS, async (message) => {
      await storage.setSettings(message.payload);
      if (message.payload?.indeedCookieMode === 'browser') {
        await releaseIndeedSession().catch(() => {});
      }
      return await storage.getSettings();
    });

    // Incremental Jobs Saving Checkpoint
    messageRouter.on('ADD_JOBS' as MessageType, async (message) => {
      if (message.payload && message.payload.length > 0) {
        await enrichAndSave(message.payload);
      }
      return { success: true };
    });

    // Save Bulk Job Titles Queue
    messageRouter.on('SAVE_BULK' as any, async (message) => {
      const titles = message.payload;
      await chrome.storage.local.set({ 'recruitscout_pending_bulk': titles });
      return { success: true };
    });

    // Get progress
    messageRouter.on(MessageType.GET_PROGRESS, async () => {
      return {
        ...stateManager.getState(),
        progress: stateManager.getProgress(),
      };
    });

    // Resolve company domain via Clearbit API (proxied through background to avoid CSP blocks)
    messageRouter.on(MessageType.RESOLVE_DOMAIN, async (message) => {
      const companyName: string = message.payload?.companyName || '';
      if (!companyName) return { domain: '' };

      try {
        const url = `https://autocomplete.clearbit.com/v1/companies/suggest?query=${encodeURIComponent(companyName)}`;
        const response = await fetch(url, {
          method: 'GET',
          headers: { 'Accept': 'application/json' },
          signal: AbortSignal.timeout(5000),
        });

        if (response.ok) {
          const data = await response.json();
          if (Array.isArray(data) && data.length > 0 && data[0].domain) {
            return { domain: data[0].domain as string };
          }
        }
      } catch {
        // Network failure or timeout — return empty so content script falls back
      }

      return { domain: '' };
    });

    // Fetch company website from Indeed company profile page
    messageRouter.on(MessageType.FETCH_COMPANY_WEBSITE, async (message) => {
      const profileUrl: string = message.payload?.profileUrl || '';
      if (!profileUrl) return { domain: '' };

      try {
        const response = await fetch(profileUrl, {
          method: 'GET',
          headers: {
            'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
            'Accept': 'text/html',
          },
          signal: AbortSignal.timeout(6000),
        });

        if (!response.ok) return { domain: '' };

        const html = await response.text();

        // Pattern 1: data-testid="companyWebsite" or nearby href
        const testIdMatch = html.match(/data-testid="companyWebsite"[^>]*href="([^"]+)"/);
        if (testIdMatch?.[1]) return { domain: extractDomainFromUrl(testIdMatch[1]) };

        // Pattern 2: <a ... href="https://example.com" ... >Company website</a> (case insensitive)
        const websiteLinkMatch = html.match(/href="(https?:\/\/[^"]+)"[^>]*>\s*(?:Company website|Sito web aziendale|Website)\s*<\/a>/i);
        if (websiteLinkMatch?.[1]) return { domain: extractDomainFromUrl(websiteLinkMatch[1]) };

        // Pattern 3: JSON-LD embedded in profile page with @type Organization
        const jsonLdMatch = html.match(/"@type"\s*:\s*"Organization"[^}]*"url"\s*:\s*"([^"]+)"/);
        if (jsonLdMatch?.[1]) return { domain: extractDomainFromUrl(jsonLdMatch[1]) };

      } catch {
        // Fetch failed or timed out
      }

      return { domain: '' };
    });

    // Send email via Plunk transactional email API
    messageRouter.on(MessageType.SEND_GMAIL_MESSAGE, async (message) => {
      try {
        const { to, subject, bodyHtml } = message.payload;

        const plunkSecretKey = import.meta.env.VITE_PLUNK_SECRET_KEY as string;
        if (!plunkSecretKey) {
          return { success: false, error: 'Plunk secret key is not configured. Please add VITE_PLUNK_SECRET_KEY to your .env file.' };
        }

        const response = await fetch('https://next-api.useplunk.com/v1/send', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${plunkSecretKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            to,
            from: { email: 'diana@www.recruitscout.tech', name: 'Diana' },
            subject,
            body: bodyHtml,
            subscribed: true   // ensure contact is opted-in; Plunk silently drops emails to unsubscribed contacts
          })
        });

        const data = await response.json();

        if (!response.ok || !data.success) {
          const errMsg = data?.error?.message || data?.message || JSON.stringify(data?.error) || 'Unknown error from Plunk';
          console.error('[RecruitScout] Plunk API Error:', data);
          return { success: false, error: errMsg };
        }

        console.log('[RecruitScout] ✉️ Email sent via Plunk to:', to);
        return { success: true };
      } catch (err: any) {
        console.error('[RecruitScout] Plunk send error:', err);
        return { success: false, error: err.message };
      }
    });

    // Clear all data
    messageRouter.on(MessageType.CLEAR_ALL, async () => {
      await storage.clearAllData();
      await stateManager.resetState();
      return { success: true };
    });

    // ===== SUPABASE HANDLERS =====

    // Get jobs from Supabase
    messageRouter.on('SUPABASE_GET_JOBS' as MessageType, async (message) => {
      const result = await supabaseClient.getJobs(message.payload);
      return result;
    });

    // Get jobs by company from Supabase
    messageRouter.on('SUPABASE_GET_JOBS_BY_COMPANY' as MessageType, async (message) => {
      const result = await supabaseClient.getJobsByCompany(message.payload);
      return result;
    });

    // Get jobs by source from Supabase
    messageRouter.on('SUPABASE_GET_JOBS_BY_SOURCE' as MessageType, async (message) => {
      const result = await supabaseClient.getJobsBySource(message.payload);
      return result;
    });

    // Get job count from Supabase
    messageRouter.on('SUPABASE_GET_JOB_COUNT' as MessageType, async () => {
      const result = await supabaseClient.getJobCount();
      return result;
    });

    // Delete jobs from Supabase
    messageRouter.on('SUPABASE_DELETE_JOBS' as MessageType, async (message) => {
      const result = await supabaseClient.deleteJobs(message.payload);
      return result;
    });

    // Sync current local jobs to Supabase
    messageRouter.on('SUPABASE_SYNC_ALL' as MessageType, async () => {
      const jobs = await storage.getJobs();
      const result = await supabaseClient.upsertJobs(jobs);
      return result;
    });

    // Supabase health check
    messageRouter.on('SUPABASE_HEALTH_CHECK' as MessageType, async () => {
      const isHealthy = await supabaseClient.healthCheck();
      return { healthy: isHealthy };
    });

    messageRouter.on('SUPABASE_ENQUEUE_TASKS' as MessageType, async (message) => {
      const { titles, assigned_to, location, client_id, target_site, date_filter } = message.payload;
      return await supabaseClient.enqueueTasks(titles, assigned_to, location, client_id, target_site, date_filter);
    });

    messageRouter.on('SUPABASE_GET_QUEUE' as MessageType, async () => {
      return await supabaseClient.getQueueStatus();
    });

    messageRouter.on('SUPABASE_UPDATE_QUEUE_TASK' as MessageType, async (message) => {
      const { id, updates } = message.payload;
      return await supabaseClient.updateQueueTask(id, updates);
    });

    messageRouter.on('SUPABASE_DELETE_QUEUE_TASK' as any, async (message: any) => {
      // Handle cases where payload might be missing or structured differently
      const taskId = message.id || (message.payload && message.payload.id);
      return await supabaseClient.deleteQueueTask(taskId);
    });

    messageRouter.on('SUPABASE_UPDATE_QUEUE_LOCATION' as any, async (message) => {
      const { location } = message.payload;
      return await supabaseClient.updateQueueLocation(location);
    });

    messageRouter.on('SUPABASE_GET_AGENTS' as MessageType, async () => {
      return await supabaseClient.getActiveAgents();
    });

    // Manually reset all completed queue tasks back to pending
    messageRouter.on('SUPABASE_RESET_QUEUE' as any, async () => {
      const result = await supabaseClient.resetCompletedTasks();
      // Also clear the daily-reset date stamp so auto-reset still fires correctly tomorrow
      await chrome.storage.local.remove('recruitscout_last_queue_reset');
      return result;
    });

    messageRouter.on('SUPABASE_GET_CLIENTS' as MessageType, async () => {
      return await supabaseClient.getClients();
    });

    messageRouter.on('SUPABASE_GET_RECRUITERS' as MessageType, async (message) => {
      return await supabaseClient.getRecruiters(message.payload?.query);
    });

    messageRouter.on('SUPABASE_UPDATE_ALL_RECRUITERS_STATUS' as MessageType, async (message) => {
      return await supabaseClient.updateAllRecruitersStatus(message.payload?.status || 'Active');
    });

    messageRouter.on('SUPABASE_UPDATE_ALL_RECRUITERS_LEADS_SENT' as MessageType, async (message) => {
      return await supabaseClient.updateAllRecruitersLeadsSent(message.payload?.leadsSent ?? 5);
    });

    messageRouter.on('SUPABASE_UPDATE_ALL_RECRUITERS_TEASER_THRESHOLD' as MessageType, async (message) => {
      return await supabaseClient.updateAllRecruitersTeaserThreshold(message.payload?.threshold ?? 5);
    });

    messageRouter.on('SUPABASE_UPDATE_ALL_RECRUITERS_MIN_LEADS' as MessageType, async (message) => {
      return await supabaseClient.updateAllRecruitersMinLeads(message.payload?.limit ?? 10);
    });

    messageRouter.on('SUPABASE_UPDATE_ALL_RECRUITERS_MAX_LEADS' as MessageType, async (message) => {
      return await supabaseClient.updateAllRecruitersMaxLeads(message.payload?.limit ?? 50);
    });

    messageRouter.on('SUPABASE_UPDATE_RECRUITER_STATUS' as MessageType, async (message) => {
      return await supabaseClient.updateRecruiterStatus(message.payload.agencyName, message.payload.status);
    });

    messageRouter.on('SUPABASE_UPDATE_RECRUITER' as MessageType, async (message) => {
      return await supabaseClient.updateRecruiter(message.payload.originalName, message.payload.updates);
    });

    messageRouter.on('SUPABASE_SYNC_RECRUITER_CONTACTS' as MessageType, async () => {
      return await supabaseClient.syncRecruiterContactEmails();
    });

    messageRouter.on('SUPABASE_ENROLL_CLIENT' as MessageType, async (message) => {
      return await supabaseClient.enrollClient(message.payload);
    });

    messageRouter.on('SUPABASE_DELETE_CLIENT' as MessageType, async (message) => {
      return await supabaseClient.deleteClient(message.payload);
    });

    // Which Indeed account (cookies) this browser is using, for the popup
    messageRouter.on(MessageType.INDEED_SESSION_STATUS, async () => {
      return await getIndeedSessionStatus();
    });

    messageRouter.on('FORCE_POLL_QUEUE' as any, async () => {
      const result = await this.pollQueue();
      const counts = result.found ? null : await supabaseClient.getQueueCounts();
      return { success: true, foundTask: result.found, reason: result.reason, error: result.error, retryAt: result.retryAt, counts };
    });

    // Google Sheets Sync
    messageRouter.on('SHEETS_SYNC' as MessageType, async (message) => {
      let jobsToSync = message.payload?.jobs;
      if (!jobsToSync) {
        jobsToSync = await storage.getJobs();
      }
      const settings = await storage.getSettings();
      if (!settings.googleSheetsConfig) return { data: null, error: 'Google Sheets not configured' };
      const result = await googleSheetsClient.syncJobs(jobsToSync, settings.googleSheetsConfig);
      return result;
    });
  }

  private setupEventListeners(): void {
    // Installation event
    chrome.runtime.onInstalled.addListener(async (details) => {
      if (details.reason === 'install') {
        this.isInstalled = true;
        console.log('[RecruitScout] Extension installed');
        await this.setupOffscreenDocument();
      } else if (details.reason === 'update') {
        console.log('[RecruitScout] Extension updated');
      }
    });

    // Server agent: never more tabs than its limit (3 by default)
    chrome.tabs.onCreated.addListener(tab => { void this.enforceTabLimit(tab.id); });

    // Tab activation event
    chrome.tabs.onActivated.addListener(async (activeInfo) => {
      // Only adopt the tab as the scraper tab if it is actually a job board page.
      // This prevents the engine from hijacking unrelated tabs (e.g. Gmail, Docs).
      try {
        const tab = await chrome.tabs.get(activeInfo.tabId);
        const url = tab.url || tab.pendingUrl || '';
        if (url.includes('indeed') || url.includes('trovolavoro')) {
          this.currentTabId = activeInfo.tabId;
        }
      } catch { /* tab may have been closed */ }
      await this.detectPageType(activeInfo.tabId);
    });

    // Tab update event
    chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
      if (changeInfo.status === 'complete' && tab.url) {
        await this.detectPageType(tabId);
      }
    });

    // Fire heartbeat immediately when settings change 
    chrome.storage.onChanged.addListener((changes) => {
      if (changes.recruitscout_settings) {
        this.pingHeartbeat();
      }
    });

    // Queue Polling Alarm
    chrome.alarms.create('queue_polling', { periodInMinutes: 0.5 });
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === 'queue_polling') {
        this.pollQueue();
        this.pingHeartbeat();
        this.pollBridgeCommands();
      }
    });
  }

  /**
   * MCP relay: run commands that outside agents sent to this browser through
   * the mcp edge function (table mcp_bridge_commands). Runs on the 30s alarm
   * whether or not swarm polling is on, so an agent can also turn it on.
   */
  private isPollingBridge = false;

  private static readonly RELAYABLE = new Set<string>([
    MessageType.GET_SETTINGS, MessageType.UPDATE_SETTINGS, MessageType.GET_STATE, MessageType.GET_PROGRESS,
    MessageType.START_BULK_EXTRACTION, MessageType.PAUSE_EXTRACTION, MessageType.STOP_EXTRACTION,
    MessageType.GET_JOBS, MessageType.UPDATE_JOB, MessageType.RESOLVE_DOMAIN, MessageType.SEND_GMAIL_MESSAGE,
    'FORCE_POLL_QUEUE', 'SUPABASE_SYNC_ALL', 'RELAY_GET_EMAIL_SCHEDULE', 'RELAY_SET_EMAIL_SCHEDULE',
  ]);

  private async runRelayed(message: ExtensionMessage): Promise<any> {
    const type = String(message.type);
    if (type === 'RELAY_GET_EMAIL_SCHEDULE') {
      const [config, state] = await Promise.all([storage.getEmailScheduleConfig(), storage.getEmailScheduleState()]);
      return { config, state };
    }
    if (type === 'RELAY_SET_EMAIL_SCHEDULE') {
      await storage.setEmailScheduleConfig(message.payload || {});
      return await storage.getEmailScheduleConfig();
    }
    return await messageRouter.dispatch(message);
  }

  private async pollBridgeCommands(): Promise<void> {
    if (this.isPollingBridge) return;
    this.isPollingBridge = true;
    try {
      const agent = await this.getActiveWorkerId();
      for (let i = 0; i < 5; i++) {
        const command = await supabaseClient.claimBridgeCommand(agent);
        if (!command) break;
        const message = command.message as ExtensionMessage;
        if (!message || !ServiceWorker.RELAYABLE.has(String(message.type))) {
          await supabaseClient.completeBridgeCommand(command.id, agent, false, { error: `This browser does not accept "${message?.type}" from MCP.` });
          continue;
        }
        console.log(`[RecruitScout] MCP relay: running ${message.type}`);
        try {
          // Long jobs (a queue run, a bulk search) keep going; the caller hears they started
          const data = await Promise.race([
            this.runRelayed(message),
            new Promise((resolve) => setTimeout(() => resolve({ success: true, started: true, note: 'Still running in this browser.' }), 20000)),
          ]);
          await supabaseClient.completeBridgeCommand(command.id, agent, true, { data: data ?? { success: true } });
        } catch (e) {
          await supabaseClient.completeBridgeCommand(command.id, agent, false, { error: e instanceof Error ? e.message : String(e) });
        }
      }
    } catch (e) {
      console.warn('[RecruitScout] MCP relay check failed:', e);
    } finally {
      this.isPollingBridge = false;
    }
  }

  private async getActiveWorkerId(): Promise<string> {
    const settings = await storage.getSettings();
    if (settings.friendName?.trim()) return settings.friendName.trim();

    if (!settings.instanceId) {
      const newId = 'agent_' + Math.random().toString(36).substring(2, 9);
      await storage.setSettings({ instanceId: newId });
      return newId;
    }
    return settings.instanceId;
  }

  private async pingHeartbeat() {
    const settings = await storage.getSettings();
    if (settings.pollingEnabled) {
      const workerId = await this.getActiveWorkerId();
      await supabaseClient.pingAgent(workerId, settings.friendName || workerId);
    }
  }

  /**
   * Check if it's a new calendar day since the last queue reset.
   * If so, reset all completed BulkQueue tasks back to pending and record today's date.
   * Returns true if a reset was performed (caller should retry polling).
   */
  private async checkAndResetDailyQueue(): Promise<boolean> {
    const todayDate = new Date().toISOString().split('T')[0]; // e.g. "2026-04-23"

    const stored = await chrome.storage.local.get('recruitscout_last_queue_reset');
    const lastReset = stored['recruitscout_last_queue_reset'] as string | undefined;

    if (lastReset === todayDate) {
      // Already reset today — nothing to do
      return false;
    }

    console.log(`[RecruitScout] 📅 New day detected (${todayDate}) — resetting completed queue tasks to pending...`);

    const result = await supabaseClient.resetCompletedTasks();
    if (result.error) {
      console.error('[RecruitScout] Daily queue reset failed:', result.error);
      return false;
    }

    // Record today so we don't reset again until tomorrow
    await chrome.storage.local.set({ 'recruitscout_last_queue_reset': todayDate });
    console.log('[RecruitScout] ✅ Daily queue reset complete — tasks are pending again.');
    return true;
  }

  /**
   * Queue empty: on a server agent, put tasks that finished more than its
   * requeue time ago (default 1 hour) back to pending, so it keeps scraping
   * until it is stopped. Elsewhere, or with the requeue time set to 0, the
   * once-a-day reset. Returns true when tasks went back to pending.
   */
  private async requeueFinishedTasksIfDue(): Promise<boolean> {
    const server = await getServerAgentConfig();
    if (!server || server.requeueAfterMinutes === 0) return this.checkAndResetDailyQueue();

    const result = await supabaseClient.requeueFinishedTasks(server.requeueAfterMinutes);
    if (result.error) {
      console.error('[RecruitScout] Could not put finished queue tasks back:', result.error);
      return false;
    }
    if (!result.data) return false;
    console.log(`[RecruitScout] 🔄 ${result.data} finished queue task(s) are over ${server.requeueAfterMinutes} min old — back to pending.`);
    return true;
  }

  /** Server agent: closes the oldest tabs past its tab limit, never the scraper tab or a new one. */
  private tabLimitRun: Promise<void> = Promise.resolve();
  private enforceTabLimit(newTabId?: number): Promise<void> {
    this.tabLimitRun = this.tabLimitRun.then(async () => {
      const server = await getServerAgentConfig();
      if (!server) return;
      const tabs = await chrome.tabs.query({});
      const keep = [this.currentTabId, newTabId].filter((id): id is number => typeof id === 'number');
      for (const id of tabsToClose(tabs.map(t => t.id).filter((id): id is number => typeof id === 'number'), keep, server.maxTabs)) {
        console.log(`[RecruitScout] 🧹 Closing tab ${id}: over the ${server.maxTabs}-tab limit.`);
        await chrome.tabs.remove(id).catch(() => {});
      }
    }).catch(err => console.warn('[RecruitScout] Tab limit check failed:', err));
    return this.tabLimitRun;
  }

  private async pollQueue(): Promise<PollResult> {
    if (this.isPollingQueue) return { found: false, reason: 'already-polling' };
    this.isPollingQueue = true;
    let foundTask = false;
    let lastError: string | undefined;
    let paused: AgentPause | undefined;
    try {
      const state = stateManager.getState();
      if (state.status === 'running') {
        if (this.activeRuns > 0) return { found: false, reason: 'busy' };
        // Saved as running, but nothing is running here (the worker restarted mid-task)
        console.log('[RecruitScout] Clearing a stale "running" state left by an interrupted run.');
        await stateManager.setState({ status: 'idle' });
      }

      const settings = await storage.getSettings();
      if (!settings.pollingEnabled) return { found: false, reason: 'polling-off' };

      // Paused after a block (the same browser and IP would only be blocked
      // again) or while no Indeed account is free
      const pause = (await chrome.storage.local.get(PAUSED_KEY))[PAUSED_KEY] as AgentPause | undefined;
      if (pause && Date.parse(pause.until) > Date.now()) {
        return { found: false, reason: pause.reason, retryAt: pause.until };
      }

      const workerId = await this.getActiveWorkerId();
      if (!workerId) return { found: false, reason: 'error', error: 'This agent has no worker ID.' };

      let hasMoreTasks = true;
      while (hasMoreTasks) {
        // Check both the class-level abort flag AND the storage setting
        if (this.abortRequested) {
          console.log('[RecruitScout] 🛑 Abort requested — stopping poll loop immediately.');
          break;
        }

        const currentSettings = await storage.getSettings();
        if (!currentSettings.pollingEnabled) {
          console.log('[RecruitScout] Polling disabled by user. Stopping queue watcher.');
          break;
        }

        try {
          const response = await supabaseClient.fetchNextTaskAndLock(workerId);

          if (this.abortRequested) break; // Check again after the network call

          if (response?.data) {
            foundTask = true;
            const queueTask = response.data;
            const taskLabel = queueTask.job_title?.trim() || `[All Jobs${queueTask.location ? ' in ' + queueTask.location : ''}]`;
            console.log(`[RecruitScout] Pulled remote queue task: ${taskLabel}`);

            // Fetch client name if client_id is set
            let clientName: string | null = null;
            if (queueTask.client_id) {
              try {
                const clientsRes = await supabaseClient.getClients();
                if (clientsRes.data) {
                  const match = clientsRes.data.find(c => c.id === queueTask.client_id || c.name === queueTask.client_id);
                  if (match) {
                    clientName = match.name;
                  }
                }
              } catch (err) {
                console.error('[RecruitScout] Failed to fetch client name:', err);
              }
            }

            // Stored-cookie mode: load a leased Indeed account before the tab opens Indeed,
            // and never scrape logged out: with no usable account, the task waits.
            // Browser mode: make sure no stored account is left loaded.
            if (await usesStoredCookies(queueTask.target_site)) {
              if (!(await ensureIndeedSession(workerId))) {
                paused = await this.putBackAndPause(queueTask.id, taskLabel, 'no-account', NO_ACCOUNT_WAIT_MINUTES,
                  'No usable Indeed account is free (all in use by other agents, blocked, or signed out)');
                break;
              }
            } else {
              await releaseIndeedSession();
            }

            let tabId = this.currentTabId;
            if (!tabId) {
              let startUrl = 'https://it.indeed.com';
              if (queueTask.target_site === 'trovolavoro') startUrl = 'https://offerte-di-lavoro.trovolavoro.com';
              else if (queueTask.target_site === 'spanish-indeed') startUrl = 'https://es.indeed.com';
              const newTab = await chrome.tabs.create({ url: startUrl, active: false });
              tabId = newTab.id;
              this.currentTabId = tabId;
            }

            try {
              activeClientNameForScraping = clientName;
              activeClientIdForScraping = queueTask.client_id || null;
              await this.startBulkExtraction({ 
                titles: [queueTask.job_title || ''], 
                options: { 
                  location: queueTask.location, 
                  target_site: queueTask.target_site, 
                  date_filter: queueTask.date_filter,
                  client_id: queueTask.client_id,
                  client_name: clientName
                }, 
                tabId 
              }, undefined);

              const wasAborted = this.abortRequested || !(await storage.getSettings()).pollingEnabled;
              await supabaseClient.markTaskComplete(queueTask.id, wasAborted);
              if (!wasAborted) await markIndeedSessionHealthy();
            } catch (jobError) {
              // Not failed tasks: put them back for any agent, and keep this one off the queue for a while
              if (jobError instanceof ScrapeBlockedError) {
                paused = await this.putBackAndPause(queueTask.id, taskLabel, 'blocked', BLOCK_COOLDOWN_MINUTES, jobError.message);
              } else if (jobError instanceof NoIndeedAccountError) {
                paused = await this.putBackAndPause(queueTask.id, taskLabel, 'no-account', NO_ACCOUNT_WAIT_MINUTES, jobError.message);
              } else {
                console.error('[RecruitScout] Remote Job Failed:', jobError);
                await supabaseClient.markTaskComplete(queueTask.id, true);
              }
            } finally {
              activeClientNameForScraping = null;
              activeClientIdForScraping = null;
            }

            if (this.abortRequested || paused) break;

            // Small cooldown boundary to prevent bot blocking between queue iterations
            await new Promise(r => setTimeout(r, 2000));
          } else {
            if (response?.error) {
              console.warn('[RecruitScout] Remote queue fetch returned error:', response.error);
              lastError = response.error;
            }
            // Queue is empty — check if it's a new day and reset completed tasks
            const wasReset = await this.requeueFinishedTasksIfDue();
            if (wasReset) {
              // Tasks were just flipped to pending — loop continues to pick them up
              console.log('[RecruitScout] 🔄 Continuing poll after daily reset...');
            } else {
              // Truly nothing to do today
              hasMoreTasks = false;
            }
          }
        } catch (err) {
          console.error('[RecruitScout] Polling error:', err);
          lastError = err instanceof Error ? err.message : String(err);
          hasMoreTasks = false;
        }
      }
    } finally {
      // Queue drained or polling stopped: give the Indeed account back
      if (foundTask) {
        await releaseIndeedSession().catch(() => {});
      }
      this.isPollingQueue = false;
    }
    if (paused) return { found: true, reason: paused.reason, retryAt: paused.until };
    if (foundTask) return { found: true };
    return lastError ? { found: false, reason: 'error', error: lastError } : { found: false, reason: 'no-tasks' };
  }

  /** Puts a queue task back to pending for any agent and keeps this agent off the queue for a while. */
  private async putBackAndPause(taskId: string, taskLabel: string, reason: AgentPause['reason'], minutes: number, why: string): Promise<AgentPause> {
    const pause: AgentPause = { until: new Date(Date.now() + minutes * 60_000).toISOString(), reason };
    console.warn(`[RecruitScout] ⏸️ ${why}. Task "${taskLabel}" goes back to the queue; this agent pauses until ${pause.until}.`);
    const requeued = await supabaseClient.requeueTask(taskId);
    if (requeued.error) {
      console.error('[RecruitScout] Could not put the task back, marking it failed:', requeued.error);
      await supabaseClient.markTaskComplete(taskId, true);
    }
    await chrome.storage.local.set({ [PAUSED_KEY]: pause });
    return pause;
  }

  private async setupOffscreenDocument(): Promise<void> {
    // @ts-ignore - Chrome offscreen API types may not be complete
    const existingContexts = await chrome.runtime.getContexts({
      // @ts-ignore
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [chrome.runtime.getURL('src/offscreen/index.html')],
    });

    // @ts-ignore
    if (existingContexts.length === 0) {
      // @ts-ignore
      await chrome.offscreen.createDocument({
        url: chrome.runtime.getURL('src/offscreen/index.html'),
        // @ts-ignore
        reasons: ['DOM_SCRAPING', 'WORKERS'],
        justification: 'Process large datasets and perform DOM scraping operations',
      });
    }
  }

  private async detectPageType(tabId: number): Promise<void> {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (!tab.url || !tab.url.startsWith('http')) return;

      const result = await messageRouter.sendToContent(tabId, {
        type: MessageType.DETECT_PAGE,
        payload: { url: tab.url },
      });

      if (result) {
        // Update state with page info
        console.log('[RecruitScout] Page detected:', result);
      }
    } catch (error) {
      // Content script might not be loaded yet (not a job board URL)
      // This is expected, so don't log as error
    }
  }

  private async waitForTabLoad(tabId: number, timeoutMs = 30000): Promise<void> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        chrome.tabs.onUpdated.removeListener(listener);
        reject(new Error('Tab load timeout'));
      }, timeoutMs);

      const listener = (tid: number, info: chrome.tabs.TabChangeInfo) => {
        if (tid === tabId && info.status === 'complete') {
          chrome.tabs.onUpdated.removeListener(listener);
          clearTimeout(timeout);
          // Give content scripts a moment to initialize
          setTimeout(resolve, 2000);
        }
      };
      chrome.tabs.onUpdated.addListener(listener);
    });
  }

  private async getOrCreateScraperTab(suggestedTabId?: number, targetSite?: string): Promise<number> {
    const candidates = [suggestedTabId, this.currentTabId].filter(id => id !== undefined) as number[];
    for (const id of candidates) {
      try {
        const tab = await chrome.tabs.get(id);
        const url = tab.url || tab.pendingUrl || '';
        // Only reuse the tab if it is actually on a supported job board.
        // The previous `id === this.currentTabId` condition was a tautology that
        // caused any user-focused tab (e.g. Gmail) to be accepted as a scraper tab.
        if (url.includes('indeed') || url.includes('trovolavoro')) {
          this.currentTabId = id;
          return id;
        }
      } catch (e) {
        // Tab no longer exists
      }
    }
    // Create silent background tab instead of hijacking
    let startUrl = 'https://it.indeed.com';
    if (targetSite === 'trovolavoro') startUrl = 'https://offerte-di-lavoro.trovolavoro.com';
    else if (targetSite === 'spanish-indeed') startUrl = 'https://es.indeed.com';
    
    const newTab = await chrome.tabs.create({ url: startUrl, active: false });
    if (!newTab.id) throw new Error('Failed to spawn background scraper tab');
    this.currentTabId = newTab.id;
    return newTab.id;
  }

  private async startExtraction(payload: any, sender: chrome.runtime.MessageSender): Promise<any> {
    this.activeRuns++;
    try {
      return await this.runExtraction(payload, sender);
    } finally {
      this.activeRuns--;
    }
  }

  private async runExtraction(payload: any, _sender: chrome.runtime.MessageSender): Promise<any> {
    this.abortRequested = false;
    await stateManager.setState({ status: 'running' });
    const { mode, url, options, tabId: payloadTabId } = payload;
    const tabId = await this.getOrCreateScraperTab(payloadTabId, options?.target_site);

    try {
      return await this.performExtraction(tabId, url, mode, options);
    } catch (error: any) {
      await stateManager.setState({ status: 'error' });
      if (error && error.message && error.message.includes('Receiving end does not exist')) {
        throw new Error('Please refresh the job board page.');
      }
      throw error;
    }
  }

  private async startBulkExtraction(payload: any, sender?: chrome.runtime.MessageSender): Promise<any> {
    this.activeRuns++;
    try {
      return await this.runBulkExtraction(payload, sender);
    } finally {
      this.activeRuns--;
    }
  }

  private async runBulkExtraction(payload: any, _sender?: chrome.runtime.MessageSender): Promise<any> {
    this.abortRequested = false;
    await stateManager.setState({ status: 'running' });
    const { titles, options, tabId: payloadTabId } = payload;
    const tabId = await this.getOrCreateScraperTab(payloadTabId, options?.target_site);

    const settings = await storage.getSettings();
    const delay = settings.crawlDelay || 2000;

    // Search the task's job-search site, never whatever Indeed page the tab was left on
    const tab = await chrome.tabs.get(tabId);
    const baseUrl = searchBaseUrl(options?.target_site, tab.url);

    try {
      for (let i = 0; i < titles.length; i++) {
        const title = (titles[i] || '').trim();
        const locationParam = options?.location ? `&l=${encodeURIComponent(options.location)}` : '';
        // Handle date filtering: 'last' for Ads not displayed / unsponsored, or '1', '3', '7', '14'
        let dateParam = '';
        if (options?.date_filter === 'last') {
          dateParam = '&fromage=last';
        } else if (options?.date_filter) {
          dateParam = `&fromage=${encodeURIComponent(options.date_filter)}`;
        }

        let searchUrl = '';
        const isTrovolavoro = options?.target_site === 'trovolavoro' || baseUrl.includes('trovolavoro');

        if (isTrovolavoro) {
          searchUrl = `https://www.trovolavoro.com/`;
        } else {
          searchUrl = title
            ? `${baseUrl}/jobs?q=${encodeURIComponent(title)}${locationParam}${dateParam}`
            : `${baseUrl}/jobs?l=${encodeURIComponent(options?.location || '')}${dateParam}`;
        }

        const label = title || `[All Jobs${options?.location ? ' in ' + options.location : ''}]`;
        console.log(`[RecruitScout] Bulk Search ${i + 1}/${titles.length}: ${label}`);

        // Update tab and wait for load
        await chrome.tabs.update(tabId, { url: searchUrl });
        await this.waitForTabLoad(tabId);

        // UI Automation for Trovolavoro
        if (isTrovolavoro) {
          console.log(`[RecruitScout] Injecting Trovolavoro UI automation...`);
          await chrome.scripting.executeScript({
            target: { tabId },
            func: (query, location) => {
              const keywordInput = document.querySelector('input[name="cand_search-keyword"]') as HTMLInputElement;
              const cityInput = document.querySelector('input[name="cand_search-job_city"]') as HTMLInputElement;
              const submitButton = document.querySelector('button[type="submit"], #submit') as HTMLButtonElement;

              if (keywordInput && submitButton) {
                keywordInput.value = query;
                keywordInput.dispatchEvent(new Event('input', { bubbles: true }));
                keywordInput.dispatchEvent(new Event('change', { bubbles: true }));
                if (cityInput) {
                  cityInput.value = location;
                  cityInput.dispatchEvent(new Event('input', { bubbles: true }));
                  cityInput.dispatchEvent(new Event('change', { bubbles: true }));
                }
                submitButton.click();
                return true;
              }
              return false;
            },
            args: [title, options?.location || '']
          });

          console.log(`[RecruitScout] Automation executed, waiting 4s for navigation...`);
          await new Promise(r => setTimeout(r, 4000)); // wait for form submission and redirect

          // Trovolavoro uses SPA/hash navigation after form submit, which may not
          // trigger chrome.tabs.onUpdated with status:'complete'. Instead of calling
          // waitForTabLoad (which times out), poll until the URL changes or stabilises.
          const preSubmitUrl = searchUrl;
          let urlSettled = false;
          for (let attempt = 0; attempt < 30; attempt++) { // 30 × 500ms = 15s max
            await new Promise(r => setTimeout(r, 500));
            try {
              const polledTab = await chrome.tabs.get(tabId);
              if (polledTab.url && polledTab.url !== preSubmitUrl) {
                // URL has changed — give the page an extra moment to render
                await new Promise(r => setTimeout(r, 2000));
                urlSettled = true;
                break;
              }
              // Also accept if tab has finished loading (full-page nav)
              if (polledTab.status === 'complete' && attempt > 4) {
                await new Promise(r => setTimeout(r, 2000));
                urlSettled = true;
                break;
              }
            } catch { break; } // tab closed
          }
          if (!urlSettled) {
            console.warn(`[RecruitScout] Trovolavoro navigation may not have completed — proceeding anyway.`);
            await new Promise(r => setTimeout(r, 2000));
          }

          // Get the new hash-based URL generated by Trovolavoro
          const updatedTab = await chrome.tabs.get(tabId);
          if (updatedTab.url) {
            searchUrl = updatedTab.url;
            console.log(`[RecruitScout] Captured final search results URL: ${searchUrl}`);
          }
        }

        // Perform extraction for this title starting on the final search results URL
        await this.performExtraction(tabId, searchUrl, 'bulk-search', options, i, titles.length);

        // Delay between searches to avoid detection
        if (i < titles.length - 1) {
          await new Promise(resolve => setTimeout(resolve, delay));
        }

        // Check if stopped
        const state = await stateManager.getState();
        if (state.status !== 'running') break;
      }

      await stateManager.setState({ status: 'idle' });
      return { success: true };
    } catch (error: any) {
      await stateManager.setState({ status: 'error' });
      throw error;
    }
  }

  private async performExtraction(
    tabId: number,
    url: string,
    mode: string,
    options: any,
    currentIndex: number = 0,
    totalTitles: number = 1
  ): Promise<any> {
    // Initialize state
    const existingJobs = await storage.getJobs();
    const settings = await storage.getSettings();
    const crawlDelay = settings.crawlDelay || 3000;
    await stateManager.setState({
      status: 'running',
      mode: mode as any,
      currentTab: url,
      totalJobs: existingJobs.length,
      extractedJobs: existingJobs.length,
      errors: 0,
      startTime: new Date().toISOString(),
    });

    let urlToScrape: string | undefined = url;
    let pageCount = 0;
    let currentTotal = existingJobs.length;

    let lastSuccessfulUrl: string = url;
    let lastSuccessfulPageCount = 0;
    let consecutiveRetries = 0;
    let nativeClickPending = false;
    // Set when the content script recognised a bot challenge during the current retries
    let blockReason: string | null = null;

    while (urlToScrape && pageCount < (options.paginationLimit || 50)) {
      // ── IMMEDIATE ABORT CHECK ──────────────────────────────────────────────
      if (this.abortRequested) {
        console.log('[RecruitScout] 🛑 Abort flag detected in performExtraction — halting.');
        break;
      }
      pageCount++;

      if (pageCount > 1) {
        if (!nativeClickPending && urlToScrape) {
          console.log(`[RecruitScout] Navigating to page ${pageCount}: ${urlToScrape}`);
          await chrome.tabs.update(tabId, { url: urlToScrape });
        } else {
          console.log(`[RecruitScout] Waiting for native click navigation to settle on page ${pageCount} (Target: ${urlToScrape})...`);
        }
        nativeClickPending = false; // Reset the flag
        if (this.abortRequested) break; // Check after every await
        await this.waitForTabLoad(tabId);
        // Add a small buffer for SPAs to finish rendering the DOM after navigation
        await new Promise(r => setTimeout(r, 2000));
        if (this.abortRequested) break; // Check after every await
      }

      const state = await stateManager.getState();
      if (state.status !== 'running' || this.abortRequested) break;

      let result: any = null;
      let extractionFailed = false;
      let signedOut = false;
      let challenged = false;

      try {
        // Indeed sent the tab to its sign-in site: not a results page, so not "0 jobs, done"
        const landedOn = await chrome.tabs.get(tabId).then(t => t.url || '', () => '');
        if (url.includes('indeed.') && isIndeedAccountSite(hostOf(landedOn))) {
          throw new Error(`Indeed redirected the search to ${hostOf(landedOn)}`);
        }
        // With a stored account loaded, the page must be signed in
        const expectSignedIn = url.includes('indeed.') && (await getIndeedSessionStatus()).active;
        result = await messageRouter.sendToContent(tabId, {
          type: MessageType.EXTRACT_JOBS,
          payload: { mode, options: { ...options, expectSignedIn } },
        });

        if (!result) {
          extractionFailed = true;
        } else if (result.signedOut) {
          extractionFailed = true;
          signedOut = true;
        } else if (result.blocked) {
          // Jobs found before the challenge were already saved by the page's checkpoints
          extractionFailed = true;
          challenged = true;
          blockReason = result.reason || 'bot challenge';
          console.warn(`[RecruitScout] 🛑 Bot challenge on page ${pageCount}: ${blockReason}`);
        }
      } catch (err: any) {
        console.warn(`[RecruitScout] ⚠️ Content extraction failed on page ${pageCount}:`, err);
        extractionFailed = true;
      }

      if (this.abortRequested) break; // Check after every await

      if (extractionFailed) {
        // Dead cookies are the account's fault, not the page's: switching
        // accounts does not use up the page's retries (each switch blocks one
        // account, so it ends when none is left)
        if (!signedOut) consecutiveRetries++;
        if (consecutiveRetries > 3) {
          console.error(`[RecruitScout] ❌ Exceeded maximum consecutive recovery retries (3) on page ${pageCount}. Halting.`);
          if (blockReason) throw new ScrapeBlockedError(blockReason, pageCount);
          throw new Error('Scraper halted due to persistent page blocks/connection issues after 3 tab recovery attempts.');
        }

        let recoveryUrl = urlToScrape || lastSuccessfulUrl;

        // MATHEMATICALLY ENFORCE RECOVERY URL TO AVOID PAGE 1 FALLBACK
        if (url.includes('indeed.')) {
          try {
            const u = new URL(url); // the original base search URL!
            const startOffset = (pageCount - 1) * 10; // recovering the exact current pageCount
            if (startOffset > 0) {
              u.searchParams.set('start', startOffset.toString());
            } else {
              u.searchParams.delete('start');
            }
            recoveryUrl = u.toString();
          } catch (e) { /* ignore */ }
        }

        console.log(`[RecruitScout] 🔄 Recovery [Attempt ${consecutiveRetries}/3]: Block/Cloudflare detected on page ${pageCount}. Recreating tab to bypass...`);

        // If this agent is using a leased Indeed account, report the block and
        // switch to the next free account before the fresh tab loads.
        if (signedOut) {
          console.warn(`[RecruitScout] 🔑 Page ${pageCount} is signed out: the stored account's cookies no longer log in.`);
          const rotated = await rotateIndeedSession(`Signed out on page ${pageCount}: the stored cookies no longer log in (${recoveryUrl})`, true);
          if (!rotated) throw new NoIndeedAccountError('Every free Indeed account is signed out, blocked or in use');
          console.log('[RecruitScout] 🔄 Recovery: switched to the next Indeed account.');
        } else if (challenged) {
          // A bot challenge is about this browser and IP, not the account:
          // switching accounts would only get good accounts blocked
          console.log('[RecruitScout] 🔄 Recovery: bot challenge — retrying in a fresh tab with the same account.');
        } else if (url.includes('indeed.')) {
          const rotated = await rotateIndeedSession(`Page ${pageCount} failed to load or answer: ${recoveryUrl}`);
          if (rotated) console.log('[RecruitScout] 🔄 Recovery: switched to another Indeed account.');
        }
        console.log(`[RecruitScout] 🔄 Recovery: Closing blocked tab ID ${tabId}...`);
        try {
          await chrome.tabs.remove(tabId);
        } catch { /* ignore */ }

        console.log(`[RecruitScout] 🔄 Recovery: Creating a clean new tab at URL: ${recoveryUrl}`);
        const newTab = await chrome.tabs.create({ url: recoveryUrl, active: false });
        if (!newTab.id) {
          throw new Error('Failed to recreate background tab during auto-bypass.');
        }

        tabId = newTab.id;
        this.currentTabId = tabId; // Sync engine active tab reference

        console.log(`[RecruitScout] 🔄 Recovery: Waiting for fresh tab ID ${tabId} to load...`);
        await this.waitForTabLoad(tabId);
        await new Promise(r => setTimeout(r, 4000)); // buffer for fresh loading/settling

        // Reset pageCount to try scraping this page again!
        pageCount = lastSuccessfulPageCount;
        urlToScrape = recoveryUrl;

        // Prevent double navigation in the next loop iteration!
        nativeClickPending = true;

        console.log(`[RecruitScout] 🔄 Recovery: Fresh tab loaded successfully. Retrying page ${pageCount + 1}...`);
        continue; // Go back to top of loop to scrape the page again!
      }

      consecutiveRetries = 0; // reset on success
      blockReason = null;

      let pageNewCount = 0;
      if (result && result.jobs && result.jobs.length > 0) {
        const saveResult = await enrichAndSave(result.jobs);
        pageNewCount = saveResult.newCount;
      }

      if (this.abortRequested) break; // Check after every await

      const latestDbJobs = await storage.getJobs();
      currentTotal = latestDbJobs.length;

      await stateManager.setState({
        extractedJobs: currentTotal,
        totalJobs: currentTotal,
        currentPhase: mode === 'bulk-search' ? `Search ${currentIndex + 1}/${totalTitles}` as any : undefined,
      });

      // Update last successful checkpoint parameters!
      lastSuccessfulUrl = urlToScrape || url;
      lastSuccessfulPageCount = pageCount;

      // ── Pagination Check ─────────────────────────────────────────────────
      if ((mode === 'pagination' || mode === 'bulk-search') && result?.nextPageUrl && !this.abortRequested) {
        // Add a human-like randomised delay between pages to avoid Cloudflare detection.
        const jitter = crawlDelay * 0.3;
        const pageDelay = Math.round(crawlDelay + (Math.random() * jitter * 2 - jitter));
        console.log(`[RecruitScout] ⏳ Waiting ${pageDelay}ms before page ${pageCount + 1}...`);
        await new Promise(r => setTimeout(r, pageDelay));
        if (this.abortRequested) break;

        console.log(`[RecruitScout] Proceeding to next page via native click...`);
        try {
          const clickResult = await messageRouter.sendToContent(tabId, { type: MessageType.CLICK_NEXT_PAGE });

          // Mathematically calculate the next page URL to bypass Indeed's obfuscated hrefs
          let nextMathematicalUrl = result.nextPageUrl;
          if (url.includes('indeed.')) {
            try {
              const u = new URL(url);
              const nextOffset = pageCount * 10;
              u.searchParams.set('start', nextOffset.toString());
              nextMathematicalUrl = u.toString();
            } catch (e) { /* ignore */ }
          }

          if (clickResult && clickResult.success) {
            nativeClickPending = true;
            urlToScrape = nextMathematicalUrl;
          } else {
            console.log(`[RecruitScout] Native click failed, falling back to URL navigation: ${nextMathematicalUrl}`);
            urlToScrape = nextMathematicalUrl;
          }
        } catch (e) {
          console.error(`[RecruitScout] Click command failed, falling back to URL navigation`, e);
          let nextMathematicalUrl = result.nextPageUrl;
          if (url.includes('indeed.')) {
            try {
              const u = new URL(url);
              const nextOffset = pageCount * 10;
              u.searchParams.set('start', nextOffset.toString());
              nextMathematicalUrl = u.toString();
            } catch (e) { /* ignore */ }
          }
          urlToScrape = nextMathematicalUrl;
        }
      } else {
        urlToScrape = undefined;
      }
    }

    return { success: true, count: currentTotal };
  }

  private async stopExtraction(): Promise<any> {
    // Set the abort flag IMMEDIATELY — synchronous, no await needed
    // This is checked at every checkpoint in pollQueue and performExtraction
    this.abortRequested = true;

    if (this.extractionInterval) {
      clearInterval(this.extractionInterval);
      this.extractionInterval = null;
    }

    await stateManager.setState({
      status: 'idle',
      progress: stateManager.getProgress(),
    });

    // Close the silent background scraper tab if it exists
    if (this.currentTabId) {
      try {
        await chrome.tabs.remove(this.currentTabId);
      } catch { /* tab may already be closed */ }
      this.currentTabId = null;
    }

    await releaseIndeedSession().catch(() => {});

    console.log('[RecruitScout] 🛑 Abort flag set — engine stopped.');
    return { success: true };
  }

  private async pauseExtraction(): Promise<any> {
    await stateManager.setState({ status: 'paused' });

    if (this.currentTabId) {
      try {
        await messageRouter.sendToContent(this.currentTabId, {
          type: MessageType.PAUSE_EXTRACTION,
        });
      } catch (error) {
        console.error('[RecruitScout] Error pausing extraction:', error);
      }
    }

    return { success: true };
  }

  private async exportJobs(payload: any): Promise<any> {
    const { format, fields, includeMetadata } = payload;
    const jobs = await storage.getJobs();

    // Send to offscreen document for export processing
    try {
      const offscreenId = await this.getOffscreenTabId();
      if (offscreenId) {
        return await chrome.tabs.sendMessage(offscreenId, {
          type: 'EXPORT_DATA',
          payload: { jobs, format, fields, includeMetadata },
        });
      }
    } catch (error) {
      console.error('[RecruitScout] Error exporting jobs:', error);
      throw error;
    }

    throw new Error('Offscreen document not available');
  }

  private async getOffscreenTabId(): Promise<number | null> {
    try {
      // @ts-ignore - Chrome offscreen API types
      const contexts = await chrome.runtime.getContexts({
        // @ts-ignore
        contextTypes: ['OFFSCREEN_DOCUMENT'],
      });

      // @ts-ignore
      if (contexts && contexts.length > 0) {
        // For offscreen documents, we need to use a different approach
        // as they don't have traditional tab IDs
        return null;
      }

      return null;
    } catch {
      return null;
    }
  }
}

// Initialize service worker
const serviceWorker = new ServiceWorker();

// Export for testing
export { serviceWorker };
