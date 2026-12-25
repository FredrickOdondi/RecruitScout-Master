import { describe, it, expect } from 'vitest';
import { findClient, stampClient, sheetSyncKey } from '../../src/background/client-routing';
import { quoteSheetName } from '../../src/lib/export/google-sheets-api';

const milano = { id: 'm', name: 'Relizont Milano', spreadsheet_id: 'relizont', sheet_name: 'Milano' };
const torino = { id: 't', name: 'Relizont Torino', spreadsheet_id: 'relizont', sheet_name: 'Torino' };
const drd = { id: 'd', name: 'DRD', spreadsheet_id: 'drd', sheet_name: 'Sheet1' };
const clients = [milano, torino, drd];

describe('findClient', () => {
  it('goes by the id before the name', () => {
    expect(findClient({ client_id: 't', client: 'DRD' }, clients)).toBe(torino);
  });
  it('matches a name whatever its case and spaces', () => {
    expect(findClient({ client: ' relizont milano ' }, clients)).toBe(milano);
  });
  it('never guesses: no client, or one that is not enrolled, is no client', () => {
    expect(findClient({}, clients)).toBeNull();
    expect(findClient({ client: 'Etalentum' }, clients)).toBeNull();
    expect(findClient({ client_id: 'deleted', client: 'DRD' }, clients)).toBeNull();
  });
});

describe('stampClient', () => {
  it("keeps the job's own client when another search is already running", () => {
    expect(stampClient({ client: 'DRD', client_id: 'd' }, { client: 'Relizont Milano', client_id: 'm' }, 'Relizont Torino'))
      .toEqual({ client: 'DRD', client_id: 'd' });
  });
  it('does not mix one client\'s id with another\'s name', () => {
    expect(stampClient({}, { client: null, client_id: 'm' }, 'DRD')).toEqual({ client: null, client_id: 'm' });
  });
  it('uses the client chosen in the extension only when nothing else names one', () => {
    expect(stampClient({}, {}, 'DRD')).toEqual({ client: 'DRD', client_id: undefined });
    expect(stampClient({}, {}, null).client).toBeNull();
  });
});

describe('sheetSyncKey', () => {
  it('tells tabs of a shared spreadsheet apart for jobs whose id has no client', () => {
    expect(sheetSyncKey('relizont', 'Milano', 'k3z6td')).not.toBe(sheetSyncKey('relizont', 'Torino', 'k3z6td'));
  });
  it('keeps the key Indeed jobs already have, so synced jobs are not sent again', () => {
    expect(sheetSyncKey('drd', 'Sheet1', 'in-0b289c2f58464753-drd')).toBe('drd:in-0b289c2f58464753-drd');
  });
});

describe('quoteSheetName', () => {
  it('quotes tab names, doubling quotes inside them', () => {
    expect(quoteSheetName('eTalentum Madrid (Laura)')).toBe("'eTalentum Madrid (Laura)'");
    expect(quoteSheetName("Nick's tab")).toBe("'Nick''s tab'");
  });
});
