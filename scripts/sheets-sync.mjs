#!/usr/bin/env node
/**
 * Puts scraped jobs in their client's Google Sheet, from the server.
 *
 * Laptops save jobs to the database with their client; this adds the ones that are not
 * in that client's sheet yet, as one Google service account. No laptop signs in to Google.
 * A client's sheet must be shared, as Editor, with the service account's email.
 *
 * Run every minute by scripts/sheets-sync.sh. DRY_RUN=1 only says what it would add;
 * JOBS_PER_CLIENT=1 adds one job per client.
 */
import { createSign } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const HEADERS = [
  'job_title', 'company', 'company_domain', 'job_location', 'description', 'job_post_url',
  'date_posted', 'employment_type', 'salary', 'status', 'source',
];
const URL_COLUMN = 'F'; // job_post_url
const JOBS_PER_CLIENT = Number(process.env.JOBS_PER_CLIENT) || 500; // per run; the rest follow in the next one
const ROWS_PER_REQUEST = 200;

/** Same job, same key: Indeed links carry a tracking code that changes, its job number (jk) does not. */
export function linkKey(url) {
  const jk = /^https?:\/\/([a-z0-9-]+\.)*indeed\.[a-z.]+\//i.test(url || '') && /[?&]jk=([0-9a-f]{8,})/i.exec(url);
  return jk ? jk[1].toLowerCase() : (url || '').trim();
}

/** Text for a cell: never read as a formula or an amount ("€28,000" is 28 euros to an Italian sheet), and within Google's 50,000 character limit. */
export function cell(value) {
  let s = String(value ?? '').trim();
  if (/^[=+\-@€$£]/.test(s)) s = `'${s}`;
  return s.length > 49000 ? `${s.slice(0, 49000)}\n...[truncated]` : s;
}

export function toRow(job) {
  return [job.title, job.company, job.companydomain, job.location, job.description, job.url,
    job.dateposted, job.employmenttype, job.salary, job.status || 'Active', job.source].map(cell);
}

const tabRange = (sheetName, cells = '') => encodeURIComponent(`'${sheetName.replace(/'/g, "''")}'`) + cells;

async function request(url, init = {}) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) {
    const err = new Error(`${res.status} ${body?.error?.message || body?.error_description || body?.message || text.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  return body;
}

export async function googleToken(email, privateKey) {
  const part = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({
    iss: email, scope: 'https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive.metadata.readonly',
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
  })}`;
  const assertion = `${unsigned}.${createSign('RSA-SHA256').update(unsigned).sign(privateKey.replace(/\\n/g, '\n'), 'base64url')}`;
  const { access_token } = await request('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  return access_token;
}

/** Google Sheets as this script uses it. */
export function googleSheets(token) {
  const values = (id, path, init = {}) => request(`https://sheets.googleapis.com/v4/spreadsheets/${id}/values/${path}`, {
    ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  });
  const read = url => request(url, { headers: { Authorization: `Bearer ${token}` } });
  return {
    /** 'ok', or why jobs can't be added: 'not-shared', 'view-only' or 'no-tab'. */
    access: async (id, tab) => {
      let file;
      try {
        file = await read(`https://www.googleapis.com/drive/v3/files/${id}?fields=capabilities/canEdit&supportsAllDrives=true`);
      } catch (err) {
        if (err.status === 404) return 'not-shared'; // Drive's answer for a file this account can't see
        throw err;
      }
      if (!file.capabilities?.canEdit) return 'view-only';
      const { sheets } = await read(`https://sheets.googleapis.com/v4/spreadsheets/${id}?fields=sheets.properties.title`);
      // Google ignores case in tab names
      return sheets.some(s => s.properties.title.toLowerCase() === tab.toLowerCase()) ? 'ok' : 'no-tab';
    },
    links: async (id, tab) => ((await values(id, tabRange(tab, `!${URL_COLUMN}:${URL_COLUMN}`))).values || []).map(r => r[0]).filter(Boolean),
    append: (id, tab, rows) => values(id, tabRange(tab, ':append?valueInputOption=USER_ENTERED'), {
      method: 'POST', body: JSON.stringify({ majorDimension: 'ROWS', values: rows }),
    }),
  };
}

export function database(url, key) {
  const headers = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  return {
    clients: () => request(`${url}/rest/v1/clients?select=id,name,spreadsheet_id,sheet_name`, { headers }),
    waiting: name => request(`${url}/rest/v1/jobs_awaiting_sheet?client=eq.${encodeURIComponent(name)}&order=created_at&limit=${JOBS_PER_CLIENT}`, { headers }),
    saveAccess: rows => request(`${url}/rest/v1/sheet_access`, {
      method: 'POST', headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(rows),
    }),
    markAdded: (jobs, spreadsheetId) => request(`${url}/rest/v1/sheet_sync`, {
      method: 'POST', headers: { ...headers, Prefer: 'resolution=ignore-duplicates,return=minimal' },
      body: JSON.stringify(jobs.map(j => ({ job_id: j.id, spreadsheet_id: spreadsheetId }))),
    }),
  };
}

/** Records which clients' sheets can be written to, for the Clients page. Never stops the sync. */
export async function checkAccess({ db, sheets, log = console.log }) {
  try {
    const clients = (await db.clients()).filter(c => c.spreadsheet_id?.trim());
    const rows = await Promise.all(clients.map(async c => {
      const spreadsheet_id = c.spreadsheet_id.trim();
      const sheet_name = c.sheet_name || 'Sheet1';
      try {
        const state = await sheets.access(spreadsheet_id, sheet_name);
        return { client_id: c.id, spreadsheet_id, sheet_name, state, checked_at: new Date().toISOString() };
      } catch (err) {
        log(`${c.name}: could not check its sheet's access. ${err.message}`); // the last answer stays
        return null;
      }
    }));
    const known = rows.filter(Boolean);
    if (known.length) await db.saveAccess(known);
  } catch (err) {
    log(`Sheet access not saved. ${err.message}`);
  }
}

/** One pass over every client. One client's refused sheet does not stop the others. */
export async function syncAll({ db, sheets, dryRun = false, log = console.log }) {
  let failed = 0;
  for (const client of await db.clients()) {
    const spreadsheetId = client.spreadsheet_id?.trim();
    if (!spreadsheetId) continue;
    const tab = client.sheet_name || 'Sheet1';
    try {
      const jobs = await db.waiting(client.name);
      if (!jobs.length) continue;

      // The sheet has the last word on what is in it, so a run cut short adds nothing twice
      const links = await sheets.links(spreadsheetId, tab);
      const known = new Set(links.map(linkKey));
      const there = [];
      const missing = [];
      for (const job of jobs) {
        const key = linkKey(job.url);
        (known.has(key) ? there : missing).push(job);
        known.add(key);
      }
      if (dryRun) {
        log(`${client.name}: would add ${missing.length}, ${there.length} already in "${tab}"`);
        continue;
      }

      if (there.length) await db.markAdded(there, spreadsheetId);
      if (missing.length && !links.length) await sheets.append(spreadsheetId, tab, [HEADERS]);
      for (let i = 0; i < missing.length; i += ROWS_PER_REQUEST) {
        const batch = missing.slice(i, i + ROWS_PER_REQUEST);
        await sheets.append(spreadsheetId, tab, batch.map(toRow));
        await db.markAdded(batch, spreadsheetId);
      }
      log(`${client.name}: added ${missing.length}, ${there.length} already in "${tab}"`);
    } catch (err) {
      failed++;
      log(`${client.name}: NOT UPDATED, its jobs wait for the next run. ${err.message}`);
    }
  }
  return failed;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, GOOGLE_SA_EMAIL, GOOGLE_SA_PRIVATE_KEY, DRY_RUN } = process.env;
  for (const [name, value] of Object.entries({ SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, GOOGLE_SA_EMAIL, GOOGLE_SA_PRIVATE_KEY })) {
    if (!value) { console.error(`${name} is not set`); process.exit(1); }
  }
  const db = database(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
  const sheets = googleSheets(await googleToken(GOOGLE_SA_EMAIL, GOOGLE_SA_PRIVATE_KEY));
  const log = line => console.log(`[${new Date().toISOString()}] ${line}`);
  const dryRun = DRY_RUN === '1';
  if (!dryRun) await checkAccess({ db, sheets, log });
  const failed = await syncAll({ db, sheets, dryRun, log });
  process.exitCode = failed ? 1 : 0;
}
