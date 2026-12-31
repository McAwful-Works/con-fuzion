import { useEffect, useEffectEvent, useRef, type RefObject } from 'react';
import { useLocation, useNavigationType } from 'react-router';

/**
 * Takes the focus to `element`, without scrolling: the scroll is the router's (`ScrollRestoration`). Made
 * focusable only while it has the focus, so a click on the page's text, or on a button that Safari doesn't
 * focus, doesn't land on it.
 */
function focusStart(element: HTMLElement) {
  if (!element.hasAttribute('tabindex')) {
    element.tabIndex = -1;
    element.addEventListener('blur', () => element.removeAttribute('tabindex'), { once: true });
  }
  element.focus({ preventScroll: true });
}

/**
 * Following a link, or Back and Forward, moves the focus to the new page's start: its heading, so a
 * screen reader says which page it is and Tab goes on from there. It doesn't move on the first load, for
 * a change of the query only (tabs, filters, search), or when the page has placed the focus itself, as
 * the children's effects run first. A page that is still loading has no heading yet, so `<main>` holds
 * the focus until one appears, if nothing else has taken it by then.
 */
export function usePageFocus(main: RefObject<HTMLElement | null>) {
  const { pathname } = useLocation();
  const action = useNavigationType();
  const shown = useRef(pathname);
  // A redirect on arrival (to sign in, or from an old address) isn't a move the person made.
  const touched = useRef(false);
  useEffect(() => {
    const touch = () => {
      touched.current = true;
    };
    window.addEventListener('pointerdown', touch, true);
    window.addEventListener('keydown', touch, true);
    return () => {
      window.removeEventListener('pointerdown', touch, true);
      window.removeEventListener('keydown', touch, true);
    };
  }, []);

  // An effect event, so that a change of the query alone doesn't end the wait for a heading.
  const move = useEffectEvent(() => {
    const page = main.current;
    if (!page || (action === 'REPLACE' && !touched.current)) return;
    const active = document.activeElement;
    // Something in the page took the focus.
    if (active && active !== page && page.contains(active)) return;
    const heading = page.querySelector<HTMLElement>('h1');
    if (heading) {
      focusStart(heading);
      return;
    }

    focusStart(page);
    const watch = new MutationObserver(() => {
      const late = page.querySelector<HTMLElement>('h1');
      if (late && document.activeElement === page) focusStart(late);
      if (late || document.activeElement !== page) watch.disconnect();
    });
    watch.observe(page, { childList: true, subtree: true });
    return () => watch.disconnect();
  });
  useEffect(() => {
    if (shown.current === pathname) return;
    shown.current = pathname;
    return move();
  }, [pathname]);
}
