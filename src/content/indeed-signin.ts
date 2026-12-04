/**
 * Whether Indeed's top bar shows a signed-in user.
 *
 * Signed out, Indeed's global nav carries its "Accedi" / "Iniciar sesión" /
 * "Sign in" link as data-gnav-element-name="SignIn", pointing at
 * secure.indeed.com/auth (checked on it.indeed.com). Signed in, that link is
 * replaced by the account menu. Only a visible sign-in link to Indeed's login
 * counts as signed out, since a false alarm blocks a good account.
 * Returns null on a page without Indeed's nav (a challenge page, an error
 * page), where it cannot tell.
 */
export function indeedSignedIn(doc: Document = document): boolean | null {
  if (!doc.querySelector('[data-gnav-element-name="Logo"]')) return null;

  const signInLinks = Array.from(doc.querySelectorAll<HTMLElement>('[data-gnav-element-name="SignIn"]'))
    .flatMap(el => (el.matches('a[href]') ? [el] : Array.from(el.querySelectorAll<HTMLElement>('a[href]'))));
  const visibleLoginLink = signInLinks.some(a => {
    const href = a.getAttribute('href') || '';
    const toLogin = /secure\.indeed\.[a-z.]+\/(auth|account\/login)/i.test(href);
    return toLogin && isVisible(a);
  });
  return !visibleLoginLink;
}

function isVisible(el: HTMLElement): boolean {
  const view = el.ownerDocument.defaultView;
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    const style = view?.getComputedStyle(node);
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
    if (node.hidden || node.getAttribute('aria-hidden') === 'true') return false;
  }
  return true;
}
