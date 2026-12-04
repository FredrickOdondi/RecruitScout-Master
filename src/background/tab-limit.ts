/**
 * Which tabs to close so at most maxTabs stay open: the oldest first (tab ids
 * only grow), never one in keep (the scraper tab, a tab just opened).
 */
export function tabsToClose(openTabIds: number[], keep: number[], maxTabs: number): number[] {
  const extra = openTabIds.length - maxTabs;
  if (extra <= 0) return [];
  return openTabIds
    .filter(id => !keep.includes(id))
    .sort((a, b) => a - b)
    .slice(0, extra);
}
