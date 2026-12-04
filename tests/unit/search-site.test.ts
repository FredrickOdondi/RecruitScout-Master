import { describe, it, expect } from 'vitest';
import { searchBaseUrl, isIndeedJobSite, isIndeedAccountSite } from '../../src/background/search-site';

describe('searchBaseUrl', () => {
  it('never searches on Indeed sign-in site the tab was left on', () => {
    expect(searchBaseUrl(undefined, 'https://secure.indeed.com/auth?continue=x')).toBe('https://it.indeed.com');
    expect(searchBaseUrl(undefined, 'https://secure.indeed.com/jobs?q=Chief&fromage=7')).toBe('https://it.indeed.com');
  });

  it("uses the task's site first", () => {
    expect(searchBaseUrl('spanish-indeed', 'https://it.indeed.com/jobs?q=x')).toBe('https://es.indeed.com');
  });

  it("keeps a manual run on another country's Indeed", () => {
    expect(searchBaseUrl(undefined, 'https://uk.indeed.com/jobs?q=x')).toBe('https://uk.indeed.com');
    expect(searchBaseUrl(undefined, 'https://www.indeed.com/')).toBe('https://www.indeed.com');
  });

  it('falls back to Italy for anything else', () => {
    expect(searchBaseUrl(undefined, 'about:blank')).toBe('https://it.indeed.com');
    expect(searchBaseUrl(undefined, undefined)).toBe('https://it.indeed.com');
    expect(searchBaseUrl(undefined, 'https://employers.indeed.com/')).toBe('https://it.indeed.com');
  });
});

describe('Indeed site kinds', () => {
  it('tells job-search sites from account sites', () => {
    for (const h of ['it.indeed.com', 'es.indeed.com', 'www.indeed.com', 'indeed.com', 'uk.indeed.com']) {
      expect(isIndeedJobSite(h)).toBe(true);
      expect(isIndeedAccountSite(h)).toBe(false);
    }
    for (const h of ['secure.indeed.com', 'employers.indeed.com', 'profile.indeed.com']) {
      expect(isIndeedJobSite(h)).toBe(false);
      expect(isIndeedAccountSite(h)).toBe(true);
    }
  });
});
