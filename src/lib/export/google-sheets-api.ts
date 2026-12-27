import type { SheetsProblemKind } from '../../shared/types';

export class GoogleSheetsError extends Error {
  constructor(message: string, public readonly kind: SheetsProblemKind) {
    super(message);
    this.name = 'GoogleSheetsError';
  }
}

/** Chrome's reason for giving no token: this extension's ID is not registered, or nobody signed in. */
export function signInProblem(message: string): SheetsProblemKind {
  return /bad client id|invalid.client|invalid oauth2 client/i.test(message) ? 'not-registered' : 'sign-in';
}

/** What a refused Sheets request means. */
export function requestProblem(status: number, message: string): SheetsProblemKind {
  if (status === 401 || /insufficient authentication scopes/i.test(message)) return 'sign-in';
  if (status === 404 || (status === 403 && /permission/i.test(message))) return 'no-access';
  return 'other';
}

export async function getGoogleAuthToken(interactive: boolean = false): Promise<string> {
  return new Promise((resolve, reject) => {
    chrome.identity.getAuthToken({ interactive }, (token) => {
      if (chrome.runtime.lastError || !token) {
        const message = chrome.runtime.lastError?.message || 'Failed to get auth token';
        reject(new GoogleSheetsError(message, signInProblem(message)));
      } else {
        resolve(token);
      }
    });
  });
}

export interface SpreadsheetSheetTab {
  id: number;
  title: string;
}

export async function listSharedSpreadsheets() {
  const token = await getGoogleAuthToken(true);
  const res = await fetch("https://www.googleapis.com/drive/v3/files?q=mimeType='application/vnd.google-apps.spreadsheet'&fields=files(id,name)", {
    headers: { 'Authorization': `Bearer ${token}` }
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    const message = errData.error?.message || `Google Drive API responded with status ${res.status}`;
    console.error("Google Drive API Error:", errData);
    throw new Error(message);
  }
  const data = await res.json();
  return data.files || [];
}

export async function listSpreadsheetSheets(spreadsheetId: string): Promise<SpreadsheetSheetTab[]> {
  const cleanId = spreadsheetId.trim().match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/)?.[1] || spreadsheetId.trim();
  if (!cleanId) return [];

  let token: string;
  try {
    token = await getGoogleAuthToken(false);
  } catch {
    token = await getGoogleAuthToken(true);
  }

  let res = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${cleanId}?fields=sheets.properties`, {
    headers: { 'Authorization': `Bearer ${token}` }
  });

  // If token is invalid or expired (401), remove cached token and retry with interactive=true
  if (res.status === 401 && typeof chrome !== 'undefined' && chrome?.identity?.removeCachedAuthToken) {
    await new Promise<void>((resolve) => {
      chrome.identity.removeCachedAuthToken({ token }, () => resolve());
    });
    token = await getGoogleAuthToken(true);
    res = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${cleanId}?fields=sheets.properties`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
  }

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    const message = errData.error?.message || `Google Sheets API responded with status ${res.status}`;
    console.error("Google Sheets API Error fetching sheets:", errData);
    throw new Error(message);
  }

  const data = await res.json();
  const sheets: SpreadsheetSheetTab[] = (data.sheets || [])
    .map((s: any) => ({
      id: s.properties?.sheetId ?? 0,
      title: s.properties?.title || ''
    }))
    .filter((s: SpreadsheetSheetTab) => s.title.trim().length > 0);

  return sheets;
}

/** A tab name as Google Sheets ranges need it: quoted, so "eTalentum Madrid (Laura)" is read as one name. */
export function quoteSheetName(sheetName: string): string {
  return `'${sheetName.replace(/'/g, "''")}'`;
}

/** The bare id from a spreadsheet id or its link. */
function spreadsheetKey(spreadsheetId: string): string {
  return spreadsheetId.trim().match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/)?.[1] || spreadsheetId.trim();
}

/**
 * One request to a tab's cells. It never opens a sign-in window: this runs in the
 * background while scraping, and the warning in the extension asks for sign-in instead.
 */
async function valuesRequest(spreadsheetId: string, path: string, init: RequestInit = {}): Promise<any> {
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetKey(spreadsheetId)}/values/${path}`;
  const attempt = async () => {
    const token = await getGoogleAuthToken(false);
    const res = await fetch(url, {
      ...init,
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(30_000),
    });
    return { token, res };
  };

  let { token, res } = await attempt();
  if (res.status === 401) {
    // Expired token: drop it and take a new one
    await new Promise<void>(resolve => chrome.identity.removeCachedAuthToken({ token }, () => resolve()));
    ({ res } = await attempt());
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const message = data.error?.message || res.statusText || `Google Sheets answered ${res.status}`;
    throw new GoogleSheetsError(message, requestProblem(res.status, message));
  }
  return res.json();
}

const inTab = (sheetName: string, cells = '') => encodeURIComponent(quoteSheetName(sheetName)) + cells;

/** Every cell of one column ('F'), top to bottom. */
export async function readSheetColumn(spreadsheetId: string, sheetName: string, column: string): Promise<string[]> {
  const data = await valuesRequest(spreadsheetId, inTab(sheetName, `!${column}:${column}`));
  return (data.values || []).map((row: any[]) => String(row?.[0] ?? ''));
}

const initializedSheets = new Set<string>();

/** Writes the header row when row 1 is empty. */
export async function ensureSheetHeaders(spreadsheetId: string, sheetName: string, headers: string[]): Promise<void> {
  const cacheKey = `${spreadsheetKey(spreadsheetId)}:${sheetName}`;
  if (initializedSheets.has(cacheKey)) return;

  const data = await valuesRequest(spreadsheetId, inTab(sheetName, '!A1:Z1'));
  if (!data.values?.[0]?.length) {
    await valuesRequest(spreadsheetId, inTab(sheetName, '!A1?valueInputOption=USER_ENTERED'), {
      method: 'PUT',
      body: JSON.stringify({ range: `${quoteSheetName(sheetName)}!A1`, majorDimension: 'ROWS', values: [headers] }),
    });
    console.log(`[RecruitScout] 📋 Sheet headers initialized on "${sheetName}"`);
  }
  initializedSheets.add(cacheKey);
}

export async function appendToGoogleSheet(spreadsheetId: string, sheetName: string, rows: any[][]): Promise<void> {
  if (!rows?.length) return;
  await valuesRequest(spreadsheetId, inTab(sheetName, ':append?valueInputOption=USER_ENTERED'), {
    method: 'POST',
    body: JSON.stringify({ range: quoteSheetName(sheetName), majorDimension: 'ROWS', values: rows }),
  });
}
