import { once } from 'node:events';
import { createServer } from 'node:http';
import { expect, test as base } from './hooks.mjs';

// The new version note (D-020). A service worker counts as new when its script changes, so this serves the jar's
// frontend again on another port and adds a line to `sw.js` when the test says so. Playwright can't change that script
// itself: it doesn't route the browser's own update checks.
const test = base.extend({
  app: async ({ request }, use) => {
    const load = async (path) => {
      const answer = await request.get(path);
      const type = answer.headers()['content-type'];
      return { status: answer.status(), type, body: await answer.body() };
    };
    const script = (await load('/sw.js')).body.toString();
    // Every file the worker imports or keeps for offline.
    const kept = [...script.matchAll(/url:"([^"]+)"/g)].map(([, url]) => url);
    const files = new Map();
    for (const name of ['sw.js', `${script.match(/workbox-\w+/)[0]}.js`, ...kept]) {
      files.set(`/${name}`, await load(`/${name}`));
    }
    const page = files.get('/index.html');
    const signedOut = await load('/api/me');

    let release = 1;
    const server = createServer(({ url }, response) => {
      const file = files.get(url) ?? (url.startsWith('/api/') ? signedOut : page);
      response.writeHead(file.status, { 'Content-Type': file.type });
      response.end(url === '/sw.js' ? `${script}\n// Release ${release}` : file.body);
    }).listen(0);
    await once(server, 'listening');
    await use({ url: `http://localhost:${server.address().port}`, release: () => (release += 1) });
    server.closeAllConnections();
    server.close();
  },
});

const note = (page) => page.getByText('A new version of Con-Fuzion is ready.');
const refresh = (page) => page.getByRole('button', { name: 'Refresh' });

/** Marks the page, which a reload would undo. */
const mark = (page) => page.evaluate(() => void (window.marked = true));
const marked = (page) => page.evaluate(() => window.marked === true);

const workerIsActive = (page) =>
  page.evaluate(async () => void (await navigator.serviceWorker.ready));

test('71. a new version shows a note in every tab, and only the tab that taps Refresh reloads', async ({
  app,
  context,
}) => {
  const one = await context.newPage();
  await one.goto(`${app.url}/welcome`);
  await workerIsActive(one);
  await expect(note(one)).toBeHidden();
  // From here on the first version's worker serves the pages.
  await one.reload();
  const two = await context.newPage();
  await two.goto(`${app.url}/welcome?tab=two`);
  await workerIsActive(two);
  await mark(one);

  app.release();
  // A page load looks for a new version.
  await two.reload();
  await mark(two);
  await expect(note(one)).toBeVisible();
  await expect(note(two)).toBeVisible();

  await refresh(two).click();
  await expect.poll(() => marked(two)).toBe(false);
  await expect(two).toHaveURL(`${app.url}/welcome?tab=two`);
  await expect(two.getByRole('main')).toBeVisible();
  await expect(note(two)).toBeHidden();
  expect(await marked(one)).toBe(true);
  await expect(note(one)).toBeVisible();

  // The new version has already taken over, and this tab can still switch to it.
  await refresh(one).click();
  await expect.poll(() => marked(one)).toBe(false);
  await expect(note(one)).toBeHidden();
});
