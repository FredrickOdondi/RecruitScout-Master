import { describe, expect, it } from 'vitest';
import { SheetAccess, sheetStatus } from '../../src/dashboard/sheet-access';

const now = Date.parse('2026-12-27T15:00:00Z');
const client: any = { id: 'a', name: 'DRD', spreadsheet_id: 'sheet', sheet_name: 'Sheet1' };
const found = (over: Partial<SheetAccess> = {}): SheetAccess[] => [{
  client_id: 'a', spreadsheet_id: 'sheet', sheet_name: 'Sheet1', state: 'ok', checked_at: '2026-12-27T14:59:00Z', ...over,
}];

describe('sheetStatus', () => {
  it('is only "active" when the server could write to that very sheet a moment ago', () => {
    expect(sheetStatus(client, found(), now).label).toBe('Live sync active');
    expect(sheetStatus(client, found({ checked_at: '2026-12-27T14:00:00Z' }), now).label).toBe('Not checked recently');
    expect(sheetStatus({ ...client, sheet_name: 'Milano' }, found(), now).label).toBe('Checking access');
    expect(sheetStatus(client, [], now).label).toBe('Checking access');
    expect(sheetStatus(client, null, now).label).toBe('Sheet linked');
  });
  it('says what is wrong and how to fix it', () => {
    expect(sheetStatus(client, found({ state: 'not-shared' }), now)).toMatchObject({ label: 'Not shared yet', fix: expect.any(String) });
    expect(sheetStatus(client, found({ state: 'view-only' }), now).fix).toContain('Editor');
    expect(sheetStatus(client, found({ state: 'no-tab' }), now).fix).toContain('"Sheet1"');
    expect(sheetStatus({ ...client, spreadsheet_id: null }, found(), now).label).toBe('No sheet linked');
  });
});
