import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { detectChallenge } from '../../src/content/challenge-detector';

function page(title: string, body: string) {
  document.title = title;
  document.body.innerHTML = body;
}

describe('detectChallenge', () => {
  beforeEach(() => page('', ''));

  it('recognises the Cloudflare interstitial by its title', () => {
    page('Just a moment...', '<div>Checking</div>');
    expect(detectChallenge()).toMatch(/title/);
  });

  it('recognises localized interstitial titles', () => {
    page('Solo un momento...', '');
    expect(detectChallenge()).not.toBeNull();
    page('Un momento…', '');
    expect(detectChallenge()).not.toBeNull();
  });

  it('recognises the challenge form and inline challenge config', () => {
    page('indeed.com', '<form id="challenge-form" action="/?__cf_chl_f_tk=x"></form>');
    expect(detectChallenge()).toMatch(/challenge-form/);
    page('indeed.com', '<script>window._cf_chl_opt = { cvId: "3" };</script>');
    expect(detectChallenge()).toMatch(/_cf_chl_opt/);
  });

  it("recognises Indeed's verification heading", () => {
    page('Indeed', '<h1>Additional Verification Required</h1>');
    expect(detectChallenge()).toMatch(/verification page/);
  });

  it('treats a Turnstile widget as a challenge only when the page has no jobs', () => {
    page('Lavoro: Sviluppatore | Indeed', '<div class="cf-turnstile"></div>');
    expect(detectChallenge(0)).toMatch(/Turnstile/);
    expect(detectChallenge(15)).toBeNull();
  });

  it('leaves a normal results page alone, including Cloudflare script on it', () => {
    page(
      'Offerte di lavoro Sviluppatore - Milano | Indeed',
      '<ul><li class="css-5lfssm"><h2 class="jobTitle">Sviluppatore</h2></li></ul>'
        + '<script>window.__CF$cv$params={r:"1"};</script>'
        + '<script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script>',
    );
    expect(detectChallenge(15)).toBeNull();
    expect(detectChallenge(0)).toBeNull();
  });

  it('does not match a job title that merely contains the words', () => {
    page('Offerte di lavoro "just a moment" - Milano | Indeed', '');
    expect(detectChallenge()).toBeNull();
  });

  it("recognises Indeed's Security Check page as served to the VPS (real page, HTTP 403)", () => {
    const html = readFileSync(resolve(__dirname, '../fixtures/indeed-security-check.html'), 'utf8');
    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(detectChallenge(0, doc)).not.toBeNull();
    // still caught by its title after its scripts remove the inline config
    doc.querySelectorAll('script').forEach(s => s.remove());
    doc.querySelectorAll('#cf-box-container, #challenge-error-text').forEach(e => e.remove());
    expect(detectChallenge(0, doc)).toMatch(/title/);
  });
});
