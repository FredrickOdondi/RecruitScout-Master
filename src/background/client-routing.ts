/**
 * Which client a scraped job belongs to, and so which Google Sheet it goes to.
 *
 * A job is never given to a client by guessing: with no client on the job and
 * none chosen in the extension, it stays out of every client's sheet.
 */

export interface RoutedClient {
  id?: string;
  name: string;
  spreadsheet_id?: string | null;
  sheet_name?: string | null;
}

export interface ClientStamp {
  client?: string | null;
  client_id?: string | null;
}

const key = (name: string | null | undefined) => (name || '').toLowerCase().trim();

/** The enrolled client a job or search names: by id when it has one, else by name. */
export function findClient<T extends RoutedClient>(stamp: ClientStamp, clients: T[]): T | null {
  // An id that is not enrolled (a deleted client) is not a reason to try another client
  // (a queue task can hold the client's name in client_id)
  if (stamp.client_id) return clients.find(c => c.id === stamp.client_id || key(c.name) === key(stamp.client_id)) ?? null;
  if (!key(stamp.client)) return null;
  return clients.find(c => key(c.name) === key(stamp.client) || c.id === stamp.client) ?? null;
}

/**
 * The client a job is saved under. What the job itself carries wins, then the
 * running search, then the client chosen in the extension; a client known only
 * by id never takes the chosen client's name.
 */
export function stampClient(job: ClientStamp, search: ClientStamp, chosenClient: string | null): { client: string | null; client_id?: string } {
  for (const from of [job, search]) {
    if (from.client || from.client_id) return { client: from.client || null, client_id: from.client_id || undefined };
  }
  return { client: chosenClient || null, client_id: undefined };
}

/** Key a job is remembered under once it is in a client's sheet. */
export function sheetSyncKey(spreadsheetId: string, sheetName: string, id: string): string {
  // Indeed ids name the client. Other sites' ids do not, and clients can share
  // one spreadsheet with a tab each, so theirs needs the tab
  return id.startsWith('in-') ? `${spreadsheetId}:${id}` : `${spreadsheetId}:${sheetName}:${id}`;
}
