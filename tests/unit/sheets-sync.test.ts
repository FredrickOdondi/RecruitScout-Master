import { beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript, run by node on the server
import { cell, checkAccess, HEADERS, linkKey, syncAll, toRow } from '../../scripts/sheets-sync.mjs';

const job = (n: number, client: string) => ({
  id: `in-${n}-${client}`, client, title: `Job ${n}`, company: 'Acme', source: 'indeed',
  url: `https://it.indeed.com/viewjob?jk=${String(n).padStart(16, '0')}&tk=${Math.random()}`,
});
const clients = [
  { name: 'DRD', spreadsheet_id: 'drd', sheet_name: 'Sheet1' },
  { name: 'Relizont Milano', spreadsheet_id: 'rel', sheet_name: 'Milano' },
  { name: 'Relizont Torino', spreadsheet_id: 'rel', sheet_name: 'Torino' },
  { name: 'Humanegy', spreadsheet_id: null, sheet_name: 'Sheet1' },
];

let jobs: any[];
let marked: Set<string>;
let tabs: Record<string, any[][]>;
let refused: string | null;
let markFails: boolean;
const db = {
  clients: async () => clients,
  waiting: async (name: string) => jobs.filter(j => j.client === name && !marked.has(j.id)),
  markAdded: async (js: any[]) => { if (markFails) throw new Error('database down'); js.forEach(j => marked.add(j.id)); },
};
const sheets = {
  links: async (id: string, tab: string) => {
    if (id === refused) throw new Error('403 The caller does not have permission');
    return tabs[`${id}/${tab}`].map(r => r[5]).filter(Boolean);
  },
  append: async (id: string, tab: string, rows: any[][]) => { tabs[`${id}/${tab}`].push(...rows); },
};
const run = () => syncAll({ db, sheets, log: () => {} });
const titles = (tab: string) => tabs[tab].slice(1).map(r => r[0]);

beforeEach(() => {
  marked = new Set(); refused = null; markFails = false;
  tabs = { 'drd/Sheet1': [[...HEADERS]], 'rel/Milano': [], 'rel/Torino': [[...HEADERS]] };
  jobs = [job(1, 'DRD'), job(2, 'Relizont Milano'), job(3, 'Relizont Torino'), job(4, 'Humanegy')];
});

describe('syncAll', () => {
  it("puts each client's jobs in its own sheet and tab, once", async () => {
    expect(await run()).toBe(0);
    await run();
    expect(titles('drd/Sheet1')).toEqual(['Job 1']);
    expect(tabs['rel/Milano'][0]).toEqual(HEADERS); // an empty tab gets its headers
    expect(titles('rel/Milano')).toEqual(['Job 2']);
    expect(titles('rel/Torino')).toEqual(['Job 3']);
  });

  it('adds nothing twice when a laptop already did, or a run was cut short', async () => {
    tabs['drd/Sheet1'].push(toRow(job(1, 'DRD')));
    jobs.push(job(5, 'DRD'), { ...job(5, 'DRD'), id: 'copy' });
    markFails = true;
    expect(await run()).toBeGreaterThan(0);
    markFails = false;
    expect(await run()).toBe(0);
    await run();
    expect(titles('drd/Sheet1')).toEqual(['Job 1', 'Job 5']);
  });

  it("keeps a refused client's jobs for later and still serves the others", async () => {
    refused = 'rel';
    expect(await run()).toBe(2);
    expect(titles('drd/Sheet1')).toEqual(['Job 1']);
    refused = null;
    expect(await run()).toBe(0);
    expect(titles('rel/Torino')).toEqual(['Job 3']);
  });

  it('writes nothing in a dry run', async () => {
    await syncAll({ db, sheets, dryRun: true, log: () => {} });
    expect(titles('drd/Sheet1')).toEqual([]);
    expect(marked.size).toBe(0);
  });
});

describe('checkAccess', () => {
  const list = clients.map((c, i) => ({ ...c, id: `id-${i}` }));

  it('records what it found for each linked sheet, and keeps the last answer when Google fails', async () => {
    const saved: any[] = [];
    await checkAccess({
      db: { clients: async () => list, saveAccess: async (rows: any[]) => { saved.push(...rows); } },
      sheets: { access: async (_id: string, tab: string) => {
        if (tab === 'Torino') throw new Error('503');
        return tab === 'Milano' ? 'not-shared' : 'ok';
      } },
      log: () => {},
    });
    expect(saved.map(r => [r.client_id, r.state])).toEqual([['id-0', 'ok'], ['id-1', 'not-shared']]);
  });

  it('never stops the sync', async () => {
    const db = { clients: async () => list, saveAccess: async () => { throw new Error('404 no table'); } };
    await expect(checkAccess({ db, sheets: { access: async () => 'ok' }, log: () => {} })).resolves.toBeUndefined();
  });
});

describe('rows', () => {
  it('line up with the headers', () => {
    expect(toRow(job(1, 'DRD'))).toHaveLength(HEADERS.length);
    expect(toRow({ url: 'https://x.it/1' })[5]).toBe('https://x.it/1');
  });
  it('never become formulas', () => expect(cell('=IMPORTXML("x")')).toBe('\'=IMPORTXML("x")'));
  it('know the same Indeed job by its number', () => {
    expect(linkKey('https://it.indeed.com/viewjob?from=a&jk=00112233445566aa&tk=1')).toBe('00112233445566aa');
    expect(linkKey('https://www.trovolavoro.it/a?jk=00112233445566aa')).toBe('https://www.trovolavoro.it/a?jk=00112233445566aa');
  });
});
