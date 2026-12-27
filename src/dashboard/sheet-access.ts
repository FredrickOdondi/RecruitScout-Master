import { SUPABASE_ANON_KEY, SUPABASE_URL, SupabaseClientRecord } from '../shared/supabase';

/** The Google account the server writes with. Every client's sheet is shared with it. */
export const SHEETS_ACCOUNT = 'recruitscout-sync@recruitscout-sheets-1790600555.iam.gserviceaccount.com';

/** What the server found when it last opened a client's sheet (scripts/sheets-sync.mjs). */
export interface SheetAccess {
  client_id: string;
  spreadsheet_id: string;
  sheet_name: string;
  state: 'ok' | 'not-shared' | 'view-only' | 'no-tab';
  checked_at: string;
}

export interface SheetStatus {
  label: string;
  badge: 'badge-success' | 'badge-warning' | 'bg-subtle text-fg-muted';
  /** What to do about it; only when jobs can't reach the sheet. */
  fix?: string;
}

const STALE_MS = 15 * 60_000; // the server checks every minute

export async function getSheetAccess(): Promise<SheetAccess[]> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/sheet_access?select=*`, {
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** `access` is null when it could not be loaded. */
export function sheetStatus(client: SupabaseClientRecord, access: SheetAccess[] | null, now = Date.now()): SheetStatus {
  const neutral = 'bg-subtle text-fg-muted';
  const spreadsheetId = client.spreadsheet_id?.trim();
  if (!spreadsheetId) return { label: 'No sheet linked', badge: 'badge-warning' };
  if (!access) return { label: 'Sheet linked', badge: neutral };

  const tab = client.sheet_name || 'Sheet1';
  const found = access.find(a => a.client_id === client.id && a.spreadsheet_id === spreadsheetId && a.sheet_name === tab);
  if (!found) return { label: 'Checking access', badge: neutral };
  if (now - Date.parse(found.checked_at) > STALE_MS) return { label: 'Not checked recently', badge: neutral };

  switch (found.state) {
    case 'ok': return { label: 'Live sync active', badge: 'badge-success' };
    case 'not-shared': return { label: 'Not shared yet', badge: 'badge-warning', fix: 'share the sheet with the address below' };
    case 'view-only': return { label: 'Needs Editor access', badge: 'badge-warning', fix: 'share the sheet with the address below as Editor, not Viewer' };
    case 'no-tab': return { label: 'Tab not found', badge: 'badge-warning', fix: `the sheet has no tab named "${tab}"` };
  }
}
