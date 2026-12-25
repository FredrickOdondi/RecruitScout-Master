import { describe, it, expect, vi, afterEach } from 'vitest';
import { ClickThroughExtractor, DESCRIPTION_TIME_BUDGET_MS } from '../../src/content/extraction/click-extractor';
import { MESSAGE_TIMEOUT } from '../../src/shared/constants';

describe('ClickThroughExtractor time limit', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); document.body.innerHTML = ''; });

  it('ends well before the worker gives up on the page', () => {
    expect(DESCRIPTION_TIME_BUDGET_MS).toBeLessThanOrEqual(MESSAGE_TIMEOUT - 90_000);
  });

  it('keeps every job when opening them runs out of time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // Every wait takes a minute, as on a very slow computer
    const sendMessage = vi.fn((message: any, done?: (r: any) => void) => {
      if (message.type === 'WAIT') { vi.setSystemTime(Date.now() + 60_000); return Promise.resolve({ waited: true }); }
      done?.([]);
      return Promise.resolve([]);
    });
    vi.stubGlobal('chrome', { runtime: { sendMessage } });
    Element.prototype.scrollIntoView = () => {};
    const jobs = Array.from({ length: 10 }, (_, i) => ({ id: `j${i}`, title: `Job number ${i}x`, company: 'Acme', url: 'https://example.com', description: '' })) as any[];
    document.body.innerHTML = jobs.map(j => `<div class="job_seen_beacon"><h2>${j.title}</h2></div>`).join('');

    const result = await ClickThroughExtractor.enrichWithDescriptions(jobs);
    expect(result.blocked).toBeNull();
    expect(result.jobs).toHaveLength(10);
    // 10 jobs at 3+ minutes each would be over half an hour
    expect(sendMessage.mock.calls.filter(([m]) => m.type === 'WAIT').length).toBeLessThan(8);
  });
});
