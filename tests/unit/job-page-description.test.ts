import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { descriptionFromJobPage, jobPageUrl } from '../../src/content/extraction/job-page-description';
import { panelShowsJob } from '../../src/content/extraction/click-extractor';

describe('jobPageUrl', () => {
  it('builds the job page from the job link, on this site', () => {
    expect(jobPageUrl('https://it.indeed.com/viewjob?jk=CBA85F1A8EE6774F&from=vjs&tk=1k91', 'https://it.indeed.com'))
      .toBe('https://it.indeed.com/viewjob?jk=cba85f1a8ee6774f');
    expect(jobPageUrl('/rc/clk?jk=1bc9fef18bbf3472&bb=x', 'https://es.indeed.com')).toBe('https://es.indeed.com/viewjob?jk=1bc9fef18bbf3472');
  });

  it('returns null without a job number', () => {
    expect(jobPageUrl('https://it.indeed.com/jobs?q=x', 'https://it.indeed.com')).toBeNull();
    expect(jobPageUrl(undefined, 'https://it.indeed.com')).toBeNull();
  });
});

describe('descriptionFromJobPage', () => {
  it('reads the description with its paragraphs and bullets', () => {
    const html = `<html><head><title>Project Planner - Milano | Indeed</title></head><body>
      <div id="jobDescriptionText"><p>Siamo alla ricerca di un Project Planner.</p>
      <ul><li>Pianificazione</li><li>Reporting</li></ul><script>var x = 1;</script></div></body></html>`;
    const r = descriptionFromJobPage(html);
    expect('description' in r && r.description).toBe('Siamo alla ricerca di un Project Planner.\n\n• Pianificazione\n• Reporting');
  });

  it('reads the description from the December 2026 layout, without its style block', () => {
    const html = `<html><head><title>Head of Technology - Verona | Indeed</title></head><body>
      <div data-testid="viewjob-job-content"><div>Dettagli annuncio di lavoro 75.000 €</div>
      <div class="react-native-html-content simple-job-description-html"><style>@layer htmlContent { p { margin: 0 } }</style>
      <p>Chi siamo</p><p>CondoPay è una società fintech che certifica le fatture.</p></div></div></body></html>`;
    const r = descriptionFromJobPage(html);
    expect('description' in r && r.description).toBe('Chi siamo\nCondoPay è una società fintech che certifica le fatture.');
  });

  it('reports a challenge page as blocked', () => {
    const html = readFileSync(resolve(__dirname, '../fixtures/indeed-security-check.html'), 'utf8');
    expect('blocked' in descriptionFromJobPage(html)).toBe(true);
  });

  it('says when the page has no description', () => {
    const r = descriptionFromJobPage('<html><head><title>Indeed</title></head><body><div>Altro</div></body></html>');
    expect('missing' in r).toBe(true);
  });
});

describe('panelShowsJob', () => {
  const panel = (title: string) => new DOMParser().parseFromString(
    `<div class="jobsearch-RightPane"><h2 data-testid="vj-job-title">${title}</h2></div>`, 'text/html');

  it('is true when the panel shows the clicked job', () => {
    expect(panelShowsJob('Accounting Manager', panel('Accounting Manager - job post'))).toBe(true);
    expect(panelShowsJob('Responsabile Qualità', panel('Responsabile qualita'))).toBe(true);
  });

  it('is false while the panel still shows another job', () => {
    expect(panelShowsJob('Store Manager', panel('Accounting Manager'))).toBe(false);
  });

  it('is true when the panel has no title to compare', () => {
    expect(panelShowsJob('Store Manager', new DOMParser().parseFromString('<div></div>', 'text/html'))).toBe(true);
  });
});
