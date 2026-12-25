import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// indeed-session.ts reads the Supabase settings at import; nothing here calls it
vi.mock('../../src/shared/supabase', () => ({ SUPABASE_URL: 'http://test', SUPABASE_ANON_KEY: 'test' }));

import { browserSignedInToIndeed, loginCookieProblem, StoredCookie } from '../../src/background/indeed-session';
import { indeedSignedIn } from '../../src/content/indeed-signin';

const inAYear = Date.now() / 1000 + 365 * 86400;
const lastYear = Date.now() / 1000 - 365 * 86400;
const cookie = (name: string, expirationDate = inAYear): StoredCookie => ({ name, value: 'x', domain: '.indeed.com', expirationDate });

describe('loginCookieProblem', () => {
  it('accepts an export with live SOCK and SHOE', () => {
    expect(loginCookieProblem([cookie('CTK'), cookie('SOCK'), cookie('SHOE')])).toBeNull();
  });

  it('rejects an export without the login cookies (only CTK, like the account found in production)', () => {
    expect(loginCookieProblem([cookie('CTK')])).toMatch(/no SOCK cookie/);
  });

  it('rejects expired login cookies', () => {
    expect(loginCookieProblem([cookie('SOCK'), cookie('SHOE', lastYear)])).toMatch(/SHOE cookie expired/);
  });

  it('ignores login cookies for other sites', () => {
    expect(loginCookieProblem([{ ...cookie('SOCK'), domain: '.example.com' }, cookie('SHOE')])).toMatch(/no SOCK/);
  });
});

describe('browserSignedInToIndeed', () => {
  const browserCookies = (cookies: StoredCookie[]) =>
    vi.stubGlobal('chrome', { cookies: { getAll: async () => cookies } });
  afterEach(() => vi.unstubAllGlobals());

  it('is true with the browser\'s own live login cookies', async () => {
    browserCookies([cookie('CTK'), cookie('SOCK'), cookie('SHOE')]);
    expect(await browserSignedInToIndeed()).toBe(true);
  });

  it('is false when the browser only visited Indeed signed out', async () => {
    browserCookies([cookie('CTK')]);
    expect(await browserSignedInToIndeed()).toBe(false);
  });
});

describe('indeedSignedIn', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  const nav = (inner: string) => {
    document.body.innerHTML = `<nav><div data-gnav-element-name="Logo"></div>${inner}</nav>`;
  };

  it('is signed out when the nav shows its sign-in link (it.indeed.com markup)', () => {
    nav('<div data-gnav-element-name="SignIn"><a href="https://secure.indeed.com/auth?hl=it_IT&co=IT">Accedi</a></div>');
    expect(indeedSignedIn()).toBe(false);
  });

  it('is signed in when the nav has no sign-in link', () => {
    nav('<div data-gnav-element-name="UserOptions"><button>Account</button></div>');
    expect(indeedSignedIn()).toBe(true);
  });

  it('does not count a hidden sign-in link', () => {
    nav('<div data-gnav-element-name="SignIn" style="display:none"><a href="https://secure.indeed.com/auth">Accedi</a></div>');
    expect(indeedSignedIn()).toBe(true);
  });

  it('does not count a SignIn element that does not lead to the login page', () => {
    nav('<div data-gnav-element-name="SignIn"><a href="https://it.indeed.com/career-advice">Consigli</a></div>');
    expect(indeedSignedIn()).toBe(true);
  });

  it('cannot tell on a page without Indeed\'s nav', () => {
    document.body.innerHTML = '<div id="challenge-form"></div>';
    expect(indeedSignedIn()).toBeNull();
  });
});
