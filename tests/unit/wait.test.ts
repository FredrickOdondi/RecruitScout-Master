import { describe, it, expect, vi, afterEach } from 'vitest';
import { wait } from '../../src/content/wait';

describe('wait', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('is timed by the background worker, not by a page timer', async () => {
    const sendMessage = vi.fn(async () => ({ waited: true }));
    vi.stubGlobal('chrome', { runtime: { sendMessage } });
    const timer = vi.spyOn(globalThis, 'setTimeout');
    await wait(60_000);
    expect(sendMessage).toHaveBeenCalledWith({ type: 'WAIT', payload: { ms: 60_000 } });
    expect(timer).not.toHaveBeenCalled();
  });

  it('falls back to a page timer when the worker is gone', async () => {
    vi.stubGlobal('chrome', { runtime: { sendMessage: async () => { throw new Error('Extension context invalidated.'); } } });
    const timer = vi.spyOn(globalThis, 'setTimeout');
    await wait(5);
    expect(timer).toHaveBeenCalledWith(expect.any(Function), 5);
  });
});
