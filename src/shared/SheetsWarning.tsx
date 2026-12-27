import { useEffect, useRef, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import { MessageType, type ExtensionMessage, type SheetsSyncStatus } from './types';

type Send = <T>(message: ExtensionMessage, timeoutMs?: number) => Promise<T>;

/** Google Sheets status from the extension; null until it answers. */
export function useSheetsStatus(send: Send): [SheetsSyncStatus | null, (s: SheetsSyncStatus | null) => void] {
  const [status, setStatus] = useState<SheetsSyncStatus | null>(null);
  const sendRef = useRef(send);
  sendRef.current = send;

  useEffect(() => {
    let live = true;
    const load = () => sendRef.current<SheetsSyncStatus>({ type: MessageType.SHEETS_STATUS })
      .then(s => { if (live && s && typeof s.held === 'number') setStatus(s); })
      .catch(() => {});
    load();
    const timer = setInterval(load, 15_000);
    return () => { live = false; clearInterval(timer); };
  }, []);

  return [status, setStatus];
}

export function sheetsProblemText(status: SheetsSyncStatus, extensionId?: string): string {
  const { held, problem } = status;
  if (!problem) return '';
  const jobs = `${held} job${held === 1 ? '' : 's'} for ${problem.clients.join(', ')} ${held === 1 ? 'is' : 'are'} saved and waiting.`;
  switch (problem.kind) {
    case 'sign-in':
      return `${jobs} Sign in with a Google account that can edit the sheet, and they will be sent.`;
    case 'not-registered':
      return `${jobs} Google does not recognise this extension: its ID${extensionId ? ` (${extensionId})` : ''} must be registered in Google Cloud.`;
    case 'no-access':
      return `${jobs} The Google account in use can't edit the sheet. Share the sheet with that account, then try again.`;
    default:
      return `${jobs} Google answered: ${problem.message}`;
  }
}

/** Shown while scraped jobs are not reaching a client's Google Sheet. */
export default function SheetsWarning({ status, onStatus, send, className = '' }: {
  status: SheetsSyncStatus | null;
  onStatus: (s: SheetsSyncStatus) => void;
  send: Send;
  className?: string;
}) {
  const [busy, setBusy] = useState(false);
  if (!status?.problem) return null;

  const retry = async () => {
    setBusy(true);
    try {
      const next = await send<SheetsSyncStatus>({ type: MessageType.SHEETS_SIGN_IN }, 180_000);
      if (next && typeof next.held === 'number') onStatus(next);
    } catch {
      // Sign-in may still be open; the next status check picks up the result
    } finally {
      setBusy(false);
    }
  };

  const extensionId = typeof chrome !== 'undefined' ? chrome.runtime?.id : undefined;
  return (
    <div role="alert" className={`flex items-start gap-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-amber-800 ${className}`}>
      <TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-2">
        <p className="text-sm font-semibold">Jobs are not reaching Google Sheets</p>
        <p className="text-xs break-words">{sheetsProblemText(status, extensionId)}</p>
        <button type="button" onClick={retry} disabled={busy} className="btn-secondary">
          {busy ? 'Waiting for Google' : status.problem.kind === 'sign-in' ? 'Sign in to Google' : 'Try again'}
        </button>
      </div>
    </div>
  );
}
