import { MessageType } from '../shared/types';

/**
 * Waits ms milliseconds, timed by the extension's background worker.
 *
 * The scraper tab is a background tab, and Chrome runs a background page's own
 * timers as rarely as once a minute: a page of 15 jobs then outlasts the
 * 5-minute limit on reading it, and its task fails. The worker's timers are not
 * slowed. Falls back to a page timer when the worker cannot be reached.
 */
export async function wait(ms: number): Promise<void> {
  try {
    const answer = await chrome.runtime.sendMessage({ type: MessageType.WAIT, payload: { ms } });
    if (answer?.waited) return;
  } catch { /* the worker restarted or the extension was reloaded */ }
  await new Promise(resolve => setTimeout(resolve, ms));
}
