import { describe, it, expect } from 'vitest';
import { tabsToClose } from '../../src/background/tab-limit';
import { parseServerAgentConfig } from '../../src/background/server-agent';

describe('tabsToClose', () => {
  it('closes nothing at or under the limit', () => {
    expect(tabsToClose([1, 2, 3], [3], 3)).toEqual([]);
  });

  it('closes the oldest extra tabs, never the scraper tab or the new one', () => {
    expect(tabsToClose([4, 1, 2, 3, 5], [1, 5], 3)).toEqual([2, 3]);
  });

  it('keeps protected tabs even when they alone exceed the limit', () => {
    expect(tabsToClose([1, 2], [1, 2], 1)).toEqual([]);
  });
});

describe('parseServerAgentConfig', () => {
  it('defaults to a 1 hour requeue and 3 tabs (older server-agent.json without them)', () => {
    expect(parseServerAgentConfig({ agentName: 'server-1', startPolling: true }))
      .toEqual({ agentName: 'server-1', startPolling: true, requeueAfterMinutes: 60, maxTabs: 3 });
  });

  it('reads the set values, 0 turning the requeue off', () => {
    expect(parseServerAgentConfig({ agentName: 's', requeueAfterMinutes: 30, maxTabs: 2 }))
      .toMatchObject({ requeueAfterMinutes: 30, maxTabs: 2 });
    expect(parseServerAgentConfig({ agentName: 's', requeueAfterMinutes: 0 })?.requeueAfterMinutes).toBe(0);
  });

  it('never requeues sooner than 5 minutes and ignores bad values', () => {
    expect(parseServerAgentConfig({ agentName: 's', requeueAfterMinutes: 1 })?.requeueAfterMinutes).toBe(5);
    expect(parseServerAgentConfig({ agentName: 's', requeueAfterMinutes: 'x', maxTabs: 0 }))
      .toMatchObject({ requeueAfterMinutes: 60, maxTabs: 3 });
  });

  it('is not a server agent without a name', () => {
    expect(parseServerAgentConfig({ startPolling: true })).toBeNull();
  });
});
