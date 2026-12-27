/**
 * Writes scraped jobs to the clients' Google Sheets.
 *
 * A job is held in storage until its sheet has it. When Google refuses (nobody is
 * signed in, no access to the sheet), the jobs wait, the extension shows a warning,
 * and they are sent once it works again.
 */
import { storage } from '../shared/storage';
import { indeedJobKey } from '../shared/job-id';
import type { SheetsSyncStatus } from '../shared/types';
import { appendToGoogleSheet, ensureSheetHeaders, GoogleSheetsError, readSheetColumn } from '../lib/export/google-sheets-api';
import { findClient, sheetSyncKey, type RoutedClient } from './client-routing';

export interface SheetRow {
  jobId: string;
  /** The client the job is for; null for the sheet connected directly in the extension */
  client: string | null;
  spreadsheetId: string;
  sheetName: string;
  url: string;
  cells: string[];
}

export const SHEET_HEADERS = [
  'job_title', 'company', 'company_domain', 'job_location', 'description', 'job_post_url',
  'date_posted', 'employment_type', 'salary', 'status', 'source',
];
const URL_COLUMN = 'F'; // job_post_url

const HELD_KEY = 'sheets_held_rows';
const STATUS_KEY = 'sheets_sync_status';
const SYNCED_KEY = 'synced_job_ids_sheets';
const RETRY_EVERY_MS = 5 * 60_000;
const LINKS_FRESH_MS = 10 * 60_000;
const ROWS_PER_REQUEST = 200;

const rowKey = (r: SheetRow) => sheetSyncKey(r.spreadsheetId, r.sheetName, r.jobId);
const tabKey = (r: SheetRow) => `${r.spreadsheetId}:${r.sheetName}`;
/** Indeed links carry a tracking code that changes, so its job number stands for the link. */
const linkKey = (url: string) => indeedJobKey(url) ?? url.trim();

/** The jobs each tab already has, read from the tab itself, so a new install does not add them again. */
const tabLinks = new Map<string, { at: number; links: Set<string> }>();

async function linksInTab(row: SheetRow): Promise<Set<string>> {
  const known = tabLinks.get(tabKey(row));
  if (known && Date.now() - known.at < LINKS_FRESH_MS) return known.links;
  const column = await readSheetColumn(row.spreadsheetId, row.sheetName, URL_COLUMN);
  const links = new Set(column.filter(Boolean).map(linkKey));
  tabLinks.set(tabKey(row), { at: Date.now(), links });
  return links;
}

// One at a time: two checkpoints of the same page would both add the same job
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const result = queue.then(run);
  queue = result.catch(() => {});
  return result;
}

export async function getSheetsStatus(): Promise<SheetsSyncStatus> {
  return (await storage.get<SheetsSyncStatus>(STATUS_KEY)) ?? { held: 0, problem: null, triedAt: 0 };
}

async function saveStatus(status: SheetsSyncStatus): Promise<void> {
  await storage.set(STATUS_KEY, status);
  await chrome.action?.setBadgeBackgroundColor({ color: '#B42318' });
  await chrome.action?.setBadgeText({ text: status.problem ? '!' : '' });
}

async function sendHeld(held: Map<string, SheetRow>): Promise<SheetsSyncStatus> {
  const synced = new Set((await storage.get<string[]>(SYNCED_KEY)) ?? []);
  const done = async (rows: SheetRow[]) => {
    for (const row of rows) {
      held.delete(rowKey(row));
      synced.add(rowKey(row));
    }
    await storage.set(SYNCED_KEY, [...synced].slice(-5000));
    await storage.set(HELD_KEY, [...held.values()]);
  };

  // Saved before anything is sent, so a closed browser loses nothing
  for (const key of [...held.keys()]) if (synced.has(key)) held.delete(key);
  await storage.set(HELD_KEY, [...held.values()]);

  const tabs = new Map<string, SheetRow[]>();
  for (const row of held.values()) tabs.set(tabKey(row), [...(tabs.get(tabKey(row)) ?? []), row]);

  let problem: SheetsSyncStatus['problem'] = null;
  for (const rows of tabs.values()) {
    const { spreadsheetId, sheetName, client } = rows[0];
    const name = client ?? 'Connected sheet';
    try {
      const links = await linksInTab(rows[0]);
      const there: SheetRow[] = [];
      const missing: SheetRow[] = [];
      for (const row of rows) (row.url && links.has(linkKey(row.url)) ? there : missing).push(row);
      if (there.length) await done(there);
      if (missing.length) await ensureSheetHeaders(spreadsheetId, sheetName, SHEET_HEADERS);
      for (let i = 0; i < missing.length; i += ROWS_PER_REQUEST) {
        const batch = missing.slice(i, i + ROWS_PER_REQUEST);
        await appendToGoogleSheet(spreadsheetId, sheetName, batch.map(r => r.cells));
        for (const row of batch) if (row.url) links.add(linkKey(row.url));
        await done(batch);
      }
      console.log(`[RecruitScout] ✅ "${name}" sheet "${sheetName}": added ${missing.length} job(s), ${there.length} already there.`);
    } catch (err) {
      // Unclear whether the last request got through: read the tab again before the next try
      tabLinks.delete(tabKey(rows[0]));
      const kind = err instanceof GoogleSheetsError ? err.kind : 'other';
      const message = (err as Error)?.message || String(err);
      console.error(`[RecruitScout] ❌ "${name}" sheet "${sheetName}" was not updated; its jobs are kept to send later: ${message}`);
      problem = problem
        ? { ...problem, clients: [...new Set([...problem.clients, name])] }
        : { kind, message, clients: [name] };
    }
  }

  const status = { held: held.size, problem, triedAt: Date.now() };
  await saveStatus(status);
  return status;
}

async function loadHeld(): Promise<Map<string, SheetRow>> {
  return new Map(((await storage.get<SheetRow[]>(HELD_KEY)) ?? []).map(row => [rowKey(row), row]));
}

/** Sends these jobs, and any still held, to their sheets. */
export function sendToSheets(rows: SheetRow[]): Promise<SheetsSyncStatus> {
  return inTurn(async () => {
    const held = await loadHeld();
    // The later copy of a job wins: it has the fuller description
    for (const row of rows) held.set(rowKey(row), row);
    return sendHeld(held);
  });
}

/**
 * Tries the held jobs again, at most every few minutes unless `now` is set.
 * `getClients` gives the current clients, or null when they could not be read: a
 * client's jobs follow its sheet if that changed, and are dropped if it was removed.
 */
export function retryHeldRows(getClients: () => Promise<RoutedClient[] | null>, now = false): Promise<SheetsSyncStatus> {
  return inTurn(async () => {
    const status = await getSheetsStatus();
    if (!status.held && !status.problem) return status;
    if (!now && Date.now() - status.triedAt < RETRY_EVERY_MS) return status;

    const clients = await getClients();
    const held = new Map<string, SheetRow>();
    for (const row of (await loadHeld()).values()) {
      let current = row;
      if (row.client && clients?.length) {
        const client = findClient({ client: row.client }, clients);
        if (!client?.spreadsheet_id) {
          console.warn(`[RecruitScout] "${row.client}" has no Google Sheet any more; a held job was dropped.`);
          continue;
        }
        current = { ...row, spreadsheetId: client.spreadsheet_id, sheetName: client.sheet_name || 'Sheet1' };
      }
      held.set(rowKey(current), current);
    }
    return sendHeld(held);
  });
}
