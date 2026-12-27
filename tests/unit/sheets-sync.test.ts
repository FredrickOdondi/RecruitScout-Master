import { beforeEach, describe, expect, it, vi } from 'vitest';
import { requestProblem, signInProblem } from '../../src/lib/export/google-sheets-api';

const LINK = 'https://it.indeed.com/viewjob?jk=';
const drd = { id: 'd', name: 'DRD', spreadsheet_id: 'drd', sheet_name: 'Sheet1' };
const row = (jk: string, client = 'DRD', spreadsheetId = 'drd', text = 'snippet') => ({
  jobId: `in-${jk}-x`, client, spreadsheetId, sheetName: 'Sheet1', url: `${LINK}${jk}&tk=${Math.random()}`,
  cells: ['Manager', 'Acme', '', '', text, `${LINK}${jk}`, '', '', '', 'Active', 'indeed'],
});
const jk = (n: number) => n.toString(16).padStart(16, '0');

let store: Record<string, any>;
let sheets: Record<string, string[][]>;
let token: string | null;
let refuse: { status: number; message: string } | null;
let badge: string;
let sync: typeof import('../../src/background/sheets-sync');

/** A new copy of the module: what a restarted service worker has in memory. */
async function restart() {
  vi.resetModules();
  sync = await import('../../src/background/sheets-sync');
}

beforeEach(async () => {
  store = {}; token = 't'; refuse = null; badge = '';
  sheets = { drd: [['job_title', '', '', '', '', 'job_post_url']], other: [] };
  const runtime: any = {};
  vi.stubGlobal('chrome', {
    runtime,
    action: { setBadgeText: async (o: any) => { badge = o.text; }, setBadgeBackgroundColor: async () => {} },
    storage: { local: {
      get: async (k: string) => ({ [k]: store[k] && structuredClone(store[k]) }),
      set: async (o: any) => { Object.assign(store, structuredClone(o)); },
    } },
    identity: {
      getAuthToken: (_: any, cb: any) => { runtime.lastError = token ? undefined : { message: 'The user is not signed in.' }; cb(token ?? undefined); },
      removeCachedAuthToken: (_: any, cb: any) => cb(),
    },
  });
  vi.stubGlobal('fetch', async (url: string, init: any = {}) => {
    if (refuse) return new Response(JSON.stringify({ error: { message: refuse.message } }), { status: refuse.status });
    const [, id, range] = decodeURIComponent(url).match(/spreadsheets\/([^/]+)\/values\/(.*)$/)!;
    await new Promise(r => setTimeout(r, 1));
    if (init.method === 'POST') sheets[id].push(...JSON.parse(init.body).values);
    if (init.method === 'PUT') sheets[id].unshift(JSON.parse(init.body).values[0]);
    if (init.method) return Response.json({});
    return Response.json({ values: range.endsWith('F:F') ? sheets[id].map(r => [r[5]]) : sheets[id].slice(0, 1) });
  });
  await restart();
});

const added = (id = 'drd') => sheets[id].slice(1).map(r => r[5].slice(-16));

describe('Google Sheets sync', () => {
  it('adds jobs once, also when two checkpoints hold the same job', async () => {
    await Promise.all([sync.sendToSheets([row(jk(1)), row(jk(2))]), sync.sendToSheets([row(jk(2)), row(jk(3))])]);
    expect(added()).toEqual([jk(1), jk(2), jk(3)]);
    expect(store.sheets_held_rows).toEqual([]);
  });

  it('holds jobs while signed out, warns, and sends them after sign-in', async () => {
    token = null;
    const status = await sync.sendToSheets([row(jk(1))]);
    expect(status).toMatchObject({ held: 1, problem: { kind: 'sign-in', clients: ['DRD'] } });
    expect(badge).toBe('!');
    await sync.sendToSheets([row(jk(1), 'DRD', 'drd', 'full description')]);

    await restart(); // browser closed and opened again
    token = 't';
    expect((await sync.retryHeldRows(async () => [drd])).held).toBe(1); // tried a moment ago: waits
    expect(await sync.retryHeldRows(async () => [drd], true)).toMatchObject({ held: 0, problem: null });
    expect(added()).toEqual([jk(1)]);
    expect(sheets.drd[1][4]).toBe('full description');
    expect(badge).toBe('');
  });

  it('does not repeat jobs a sheet already has after a new install', async () => {
    await sync.sendToSheets([row(jk(1))]);
    store = {};
    await restart();
    await sync.sendToSheets([row(jk(1)), row(jk(2))]);
    expect(added()).toEqual([jk(1), jk(2)]);
  });

  it("one client's refused sheet does not stop another's", async () => {
    const real = fetch;
    vi.stubGlobal('fetch', async (url: string, init: any) => url.includes('/drd/')
      ? new Response(JSON.stringify({ error: { message: 'The caller does not have permission' } }), { status: 403 }) : real(url, init));
    const status = await sync.sendToSheets([row(jk(1)), row(jk(2), 'Other', 'other')]);
    expect(status).toMatchObject({ held: 1, problem: { kind: 'no-access', clients: ['DRD'] } });
    expect(sheets.other).toHaveLength(2); // headers and the job
  });

  it("held jobs follow the client's sheet, are dropped with the client, and wait when clients cannot be read", async () => {
    token = null;
    await sync.sendToSheets([row(jk(1)), row(jk(2), 'Gone', 'gone')]);
    token = 't'; refuse = { status: 500, message: 'x' };
    expect((await sync.retryHeldRows(async () => null, true)).held).toBe(2);
    refuse = null;
    expect((await sync.retryHeldRows(async () => [{ ...drd, spreadsheet_id: 'other' }], true)).held).toBe(0);
    expect(added('other')).toEqual([jk(1)]);
    expect(added('drd')).toEqual([]);
  });
});

describe('what went wrong', () => {
  it('tells an unregistered extension from a missing sign-in', () => {
    expect(signInProblem("OAuth2 request failed: Service responded with error: 'bad client id: 115'")).toBe('not-registered');
    expect(signInProblem('The user did not approve access.')).toBe('sign-in');
  });
  it('tells a sheet without access from other answers', () => {
    expect(requestProblem(403, 'The caller does not have permission')).toBe('no-access');
    expect(requestProblem(403, 'Request had insufficient authentication scopes.')).toBe('sign-in');
    expect(requestProblem(400, "Unable to parse range: 'X'!F:F")).toBe('other');
  });
});
