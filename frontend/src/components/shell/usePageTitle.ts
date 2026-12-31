import { useEffect } from 'react';

const APP_NAME = 'Con-Fuzion';

/**
 * The browser title: "My plans · Con-Fuzion". Tabs, history and screen readers tell pages apart by it.
 * Set by the page that is showing, since only it knows whether it has loaded, wasn't found or failed.
 * Nothing (`undefined`) leaves the title alone, for a page whose child says it. Going to another page
 * puts the plain name back first, so a page that sets none doesn't keep the last one's. A person's
 * words go in through `isolate`.
 */
export function usePageTitle(title: string | undefined) {
  useEffect(() => {
    if (!title) return;
    document.title = `${title} · ${APP_NAME}`;
    return () => {
      document.title = APP_NAME;
    };
  }, [title]);
}
