import { expect, test } from './hooks.mjs';
import { createEvent } from './social.mjs';
import { crowd, joinEvent, openEvent, panel } from './rsvp.mjs';

// Zoom, a phone held sideways, high contrast and the notch (#269). Unit tests can't see any of it: jsdom has no
// layout, no media queries and no forced colors.
test.describe.configure({ timeout: 120_000 });

/** A guest of one open event, and the event's page. */
async function guestOfEvent(join, title) {
  const { con, host, guests } = await crowd(join, 1);
  const [guest] = guests;
  const id = await createEvent(host, {
    title: `${title} ${host.user.id.slice(-6)}`,
    capacity: 3,
    audience: { guilds: [con.name] },
  });
  return { guest, id, host };
}

/** How a bar sits: where the page puts it, and whether it moves when the page scrolls. */
async function bars(page) {
  return page.evaluate(() => {
    const out = {};
    for (const name of ['topbar', 'tabbar', 'actionbar']) {
      const bar = document.querySelector(`[data-${name}]`);
      if (!bar || getComputedStyle(bar).display === 'none') continue;
      const box = bar.getBoundingClientRect();
      out[name] = {
        position: getComputedStyle(bar).position,
        top: Math.round(box.top),
        bottom: Math.round(box.bottom),
        height: Math.round(box.height),
        docTop: Math.round(box.top + window.scrollY),
      };
    }
    return out;
  });
}

/** What the page shows at the bottom and at the top edge of the window, at its middle. */
const coveredBy = (page, edge) =>
  page.evaluate((where) => {
    const y = where === 'top' ? 1 : window.innerHeight - 2;
    const hit = document.elementFromPoint(window.innerWidth / 2, y);
    return (
      hit?.closest('[data-topbar],[data-tabbar],[data-actionbar]')?.getAttributeNames()[0] ?? null
    );
  }, edge);

const scrollTo = (page, y) => page.evaluate((to) => window.scrollTo(0, to), y);
const scrollEnd = (page) => scrollTo(page, 1e6);

test('78. in a short window the top bar and the action bar scroll with the page, and nothing covers it', async ({
  join,
}) => {
  const { guest, id } = await guestOfEvent(join, 'Short window');
  const { page } = guest;
  await joinEvent(guest, id, 'Joined');
  await page.setViewportSize({ width: 320, height: 256 });
  await openEvent(guest, id);

  // The Leave question is the tallest the bar gets: at 320 × 256 it used to leave 15 pixels of the page.
  await panel(guest).getByRole('button', { name: 'Leave', exact: true }).click();
  const question = page.getByRole('alertdialog');
  await expect(question).toBeVisible();

  for (const size of [
    { width: 320, height: 256 },
    { width: 844, height: 390 },
    { width: 956, height: 440 },
  ]) {
    await page.setViewportSize(size);
    await scrollTo(page, 0);
    const top = await bars(page);
    // Neither bar is pinned: the top bar is the first thing on the page, the action bar the last.
    expect(top.topbar.position).toBe('static');
    expect(top.actionbar.position).toBe('static');
    expect(top.topbar.top).toBe(0);
    expect(top.actionbar.top).toBeGreaterThan(top.topbar.bottom);
    expect(await coveredBy(page, 'bottom')).toBeNull();

    // Scrolled down, the top bar has gone and the page has the whole window.
    await scrollTo(page, top.topbar.height + 20);
    expect((await bars(page)).topbar.bottom).toBeLessThan(0);
    expect(await coveredBy(page, 'top')).toBeNull();

    // At the end, the bar is at the end of the page, whole, and everything in it can be reached.
    await scrollEnd(page);
    const end = await bars(page);
    expect(end.actionbar.bottom).toBeLessThanOrEqual(size.height);
    const stay = question.getByRole('button', { name: 'Stay' });
    await stay.scrollIntoViewIfNeeded();
    await expect(stay).toBeInViewport({ ratio: 1 });

    // The page doesn't hold back the focus either: nothing is left to clear.
    expect(
      await page.evaluate(() => {
        const style = getComputedStyle(document.documentElement);
        return [style.scrollPaddingTop, style.scrollPaddingBottom];
      }),
    ).toEqual(['auto', 'auto']);
  }
});

test('79. a phone held upright keeps its bars on screen, and the page asks for the layout to be left alone by the keyboard', async ({
  join,
  browser,
  baseURL,
}) => {
  const { guest, id } = await guestOfEvent(join, 'Upright');
  const { page } = guest;
  await page.setViewportSize({ width: 320, height: 568 });
  await openEvent(guest, id);
  await expect(panel(guest).getByRole('button', { name: 'Join', exact: true })).toBeEnabled();
  await scrollTo(page, 0);
  let seen = await bars(page);
  expect(seen.topbar.position).toBe('sticky');
  expect(seen.actionbar.position).toBe('sticky');
  expect(seen.actionbar.bottom).toBe(568);
  await scrollEnd(page);
  seen = await bars(page);
  expect(seen.topbar.top).toBe(0);
  expect(seen.actionbar.bottom).toBe(568);
  // The focus is kept clear of them.
  expect(
    await page.evaluate(() => getComputedStyle(document.documentElement).scrollPaddingTop),
  ).toBe('72px');

  // A phone held upright in a browser tab has about 460px of page (Safari on a small iPhone): still pinned.
  await page.setViewportSize({ width: 320, height: 460 });
  await scrollTo(page, 0);
  seen = await bars(page);
  expect(seen.topbar.position).toBe('sticky');
  expect(seen.actionbar.position).toBe('sticky');
  expect(seen.actionbar.bottom).toBe(460);
  expect(
    await page.evaluate(() => getComputedStyle(document.documentElement).scrollPaddingTop),
  ).toBe('72px');
  await page.setViewportSize({ width: 320, height: 568 });

  // My plans: the tab bar is pinned, and in a short window it ends the page instead.
  await page.goto('/plans');
  await expect(page.getByRole('heading', { level: 1, name: 'My plans' })).toBeVisible();
  seen = await bars(page);
  expect(seen.tabbar.position).toBe('fixed');
  expect(seen.tabbar.bottom).toBe(568);
  await page.setViewportSize({ width: 320, height: 256 });
  seen = await bars(page);
  expect(seen.tabbar.position).toBe('static');
  expect(seen.topbar.position).toBe('static');
  expect(seen.tabbar.top).toBeGreaterThanOrEqual(256);
  expect(await coveredBy(page, 'bottom')).toBeNull();
  await scrollEnd(page);
  seen = await bars(page);
  expect(seen.tabbar.bottom).toBe(256);

  // A visitor's top bar on the welcome page keeps to one row on the smallest phone, so nothing grew there.
  const visitor = await browser.newContext({ baseURL, viewport: { width: 320, height: 568 } });
  try {
    const welcome = await visitor.newPage();
    await welcome.goto('/welcome');
    await expect(welcome.locator('[data-topbar]')).toBeVisible();
    expect((await bars(welcome)).topbar.height).toBeLessThanOrEqual(70);
  } finally {
    await visitor.close();
  }

  // The browser tells the page to leave the layout alone when the keyboard opens, where it can: a window that
  // shrank under a keyboard would otherwise cross the height at which the bars let go.
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute(
    'content',
    /interactive-widget=resizes-visual/,
  );
});

test('80. in a short window the field with the focus is not behind a bar', async ({ join }) => {
  const { guest } = await guestOfEvent(join, 'Focus');
  const { page } = guest;
  for (const size of [
    { width: 320, height: 256 },
    { width: 844, height: 390 },
    { width: 956, height: 440 },
  ]) {
    await page.setViewportSize(size);
    await page.goto('/events/new');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect((await bars(page)).actionbar.position).toBe('static');
    // Walk the first step with the keyboard: every control that takes the focus is at least partly in the
    // window, and what is on top at the middle of its visible part is the control, so no bar is over it.
    let visited = 0;
    for (let i = 0; i < 12; i += 1) {
      await page.keyboard.press('Tab');
      const state = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return null;
        const box = el.getBoundingClientRect();
        const left = Math.max(box.left, 0);
        const right = Math.min(box.right, window.innerWidth);
        const top = Math.max(box.top, 0);
        const bottom = Math.min(box.bottom, window.innerHeight);
        const shown = right > left && bottom > top;
        const hit = shown && document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
        return {
          name: el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 30),
          shown,
          topmost: Boolean(hit) && (el === hit || el.contains(hit) || hit.contains(el)),
        };
      });
      if (!state) continue;
      visited += 1;
      expect(state, `${size.width}x${size.height}, Tab ${i + 1}: ${state.name}`).toMatchObject({
        shown: true,
        topmost: true,
      });
    }
    expect(visited, `${size.width}x${size.height}: controls reached by Tab`).toBeGreaterThanOrEqual(
      8,
    );
  }
});

/**
 * Answers My plans with one plan for each of `overrides`, each a copy of the first real plan with those fields
 * changed, so that a page can show kinds and counts that would take a long time to make through the app. It
 * wraps `fetch` in the page, because the service worker answers before `page.route` could.
 */
async function fakePlans(page, overrides) {
  await page.addInitScript((changes) => {
    const real = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await real(input, init);
      const url = new URL(typeof input === 'string' ? input : input.url, location.origin);
      if (url.pathname !== '/api/events' || url.searchParams.get('scope') !== 'attending') {
        return response;
      }
      const json = await response.clone().json();
      const [first] = json.body.events;
      json.body.events = changes.map((change, i) => ({
        ...first,
        id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        title: `Plan ${i + 1}`,
        ...change,
      }));
      json.body.nextCursor = null;
      return new Response(JSON.stringify(json), {
        status: 200,
        headers: response.headers,
      });
    };
  }, overrides);
}

/** `count` overrides, `edit(index)` giving each one's changes. */
const plans = (count, edit = () => ({})) => Array.from({ length: count }, (_, i) => edit(i));

/** A guest with one plan: an event they joined. */
async function guestWithAPlan(join) {
  const { guest, id } = await guestOfEvent(join, 'Plan');
  await joinEvent(guest, id, 'Joined');
  return guest;
}

/** The computed color of a system color such as `Highlight`, as this page resolves it. */
const systemColor = (page, name) =>
  page.evaluate((keyword) => {
    const probe = document.createElement('i');
    probe.style.color = keyword;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, name);

const style = (locator, ...properties) =>
  locator.evaluate((el, names) => {
    const computed = getComputedStyle(el);
    return Object.fromEntries(names.map((name) => [name, computed.getPropertyValue(name)]));
  }, properties);

const background = async (locator) =>
  (await style(locator, 'background-color'))['background-color'];

test('81. in high contrast, what is selected or on is shown with the system highlight', async ({
  join,
}) => {
  const guest = await guestWithAPlan(join);
  const { page } = guest;
  await page.emulateMedia({ forcedColors: 'active' });
  // Five kinds of plan, on one day: the calendar gets a dot for each.
  await fakePlans(
    page,
    plans(5, (i) => ({
      isHost: i === 3,
      status: i === 4 ? 'CANCELLED' : 'PUBLISHED',
      myStatus: ['CONFIRMED', 'WAITLISTED', 'OFFERED', 'CONFIRMED', 'CONFIRMED'][i],
    })),
  );

  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto('/plans?view=calendar');
  await expect(page.getByRole('grid')).toBeVisible();
  const highlight = await systemColor(page, 'Highlight');
  const canvas = await systemColor(page, 'Canvas');
  const text = await systemColor(page, 'CanvasText');
  expect(highlight).not.toBe(canvas);

  // Segments and views: the selected one is filled, the others aren't.
  const which = page.getByRole('group', { name: 'Which plans' });
  expect(await background(which.getByRole('button', { name: /^All/ }))).toBe(highlight);
  expect(await background(which.getByRole('button', { name: /^Going/ }))).not.toBe(highlight);
  const view = page.getByRole('group', { name: 'View' });
  expect(await background(view.getByRole('button', { name: 'Calendar' }))).toBe(highlight);
  expect(await background(view.getByRole('button', { name: 'List' }))).not.toBe(highlight);

  // The tab bar's current place.
  const tabs = page.getByRole('navigation', { name: 'Main' });
  expect(await background(tabs.getByRole('link', { name: 'My plans' }))).toBe(highlight);
  expect(await background(tabs.getByRole('link', { name: 'Discover' }))).not.toBe(highlight);

  // The calendar: today is picked, then another day. Today keeps a border, and only the picked day is filled.
  await page.getByRole('button', { name: 'Today' }).click();
  const today = page.locator('[data-day][aria-current="date"]');
  const other = page.locator('[data-day]:not([aria-current="date"])').nth(12);
  expect(await style(today, 'background-color', 'border-top-color')).toEqual({
    'background-color': highlight,
    'border-top-color': text,
  });
  await other.click();
  expect(await style(today, 'border-top-color')).toEqual({
    'border-top-color': text,
  });
  expect(await background(today)).not.toBe(highlight);
  expect(await style(other, 'background-color', 'border-top-color')).toEqual({
    'background-color': highlight,
    'border-top-color': canvas,
  });
  const plain = page.locator('[data-day]:not([aria-current="date"])').nth(13);
  expect(await style(plain, 'border-top-color', 'border-top-width')).toEqual({
    'border-top-color': canvas,
    'border-top-width': '2px',
  });

  // The dots' key tells the kinds apart by shape, since their colors are gone.
  const shapes = new Set();
  for (const kind of ['going', 'waiting', 'offer', 'hosting', 'cancelled']) {
    const dot = page.getByRole('list', { name: 'Dot colors' }).locator(`[data-dot="${kind}"]`);
    const { 'background-color': fill, ...shape } = await style(
      dot,
      'background-color',
      'border-top-width',
      'border-top-left-radius',
      'clip-path',
      'height',
    );
    // A ring is empty inside, every other shape is filled.
    expect(/^rgba\(.*, 0\)$/.test(fill)).toBe(kind === 'waiting');
    shapes.add(JSON.stringify(shape));
  }
  expect(shapes.size).toBe(5);

  // On desktop, the sidebar marks the current place.
  await page.setViewportSize({ width: 1440, height: 900 });
  const side = page.getByRole('navigation', { name: 'Main' });
  expect(await background(side.getByRole('link', { name: 'My plans' }))).toBe(highlight);
  expect(await background(side.getByRole('link', { name: 'Discover' }))).not.toBe(highlight);

  // A switch: on is a highlighted track with a light knob, off an empty track with a dark one.
  await page.goto('/events/new');
  const host = side.getByRole('link', { name: 'Host a meetup' });
  expect(await background(host)).toBe(highlight);
  // Its focus ring is in the system's text color, which shows on the page whatever the theme.
  await page.keyboard.press('Shift');
  await host.focus();
  expect((await style(host, 'outline-style', 'outline-color'))['outline-color']).toBe(text);
  expect((await style(host, 'outline-style'))['outline-style']).toBe('solid');
  const limit = page.getByRole('switch', { name: 'Limit the spots' });
  const knob = (el) => el.evaluate((node) => getComputedStyle(node, '::before').backgroundColor);
  await expect(limit).toHaveAttribute('aria-checked', 'false');
  expect(await background(limit)).not.toBe(highlight);
  expect(await knob(limit)).toBe(text);
  await limit.click();
  await expect(limit).toHaveAttribute('aria-checked', 'true');
  expect(await background(limit)).toBe(highlight);
  expect(await knob(limit)).toBe(await systemColor(page, 'HighlightText'));

  // A chip is filled when it is on, in the form's tags.
  const tag = page.getByRole('group', { name: /Tags?/ }).getByRole('button').first();
  await tag.click();
  await expect(tag).toHaveAttribute('aria-pressed', 'true');
  expect(await background(tag)).toBe(highlight);
});

test('82. outside high contrast the dots keep their colors and nothing is filled with the highlight', async ({
  join,
}) => {
  const guest = await guestWithAPlan(join);
  const { page } = guest;
  await fakePlans(page, plans(2));
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto('/plans?view=calendar');
  const dot = page.getByRole('list', { name: 'Dot colors' }).locator('[data-dot="going"]');
  expect(await style(dot, 'background-color', 'border-top-width')).toEqual({
    'background-color': 'rgb(21, 145, 93)',
    'border-top-width': '0px',
  });
  // Nothing of high contrast leaks out: the selected segment, day and today keep their own look.
  expect(await background(page.getByRole('button', { name: /^All/ }))).toBe('rgb(255, 255, 255)');
  const days = page.locator('[data-day]');
  const picked = page.locator('[role="gridcell"][aria-selected="true"] > button');
  expect(await style(picked, 'background-color', 'border-top-width')).toEqual({
    'background-color': 'rgb(29, 22, 48)',
    'border-top-width': '0px',
  });
  expect(await style(days.nth(14), 'border-top-width', 'forced-color-adjust')).toEqual({
    'border-top-width': '0px',
    'forced-color-adjust': 'auto',
  });
});

test('83. My plans never scrolls sideways at 320px, with three-digit counts and the text at 200%', async ({
  join,
}) => {
  const guest = await guestWithAPlan(join);
  const { page } = guest;
  await page.setViewportSize({ width: 320, height: 640 });
  for (const count of [40, 140]) {
    await fakePlans(
      page,
      plans(count, (i) => ({ myStatus: ['CONFIRMED', 'WAITLISTED'][i % 2], isHost: i % 5 === 0 })),
    );
    for (const [size, view] of [
      ['100%', '/plans'],
      ['200%', '/plans'],
      ['100%', '/plans?view=calendar'],
      ['200%', '/plans?view=calendar'],
    ]) {
      await page.goto(view);
      await expect(page.getByRole('heading', { level: 1, name: 'My plans' })).toBeVisible();
      await page.evaluate((fontSize) => {
        document.documentElement.style.fontSize = fontSize;
      }, size);
      const group = page.getByRole('group', { name: 'Which plans' });
      await expect(group.getByRole('button', { name: `All ${count}` })).toBeVisible();
      const where = `${count} plans, ${view}, text at ${size}`;
      const { sideways, frame, outside } = await page.evaluate(() => {
        const frame = document.querySelector('[aria-label="Which plans"]').getBoundingClientRect();
        const outside = [...document.querySelectorAll('[aria-label="Which plans"] > *')].filter(
          (el) => {
            const box = el.getBoundingClientRect();
            return box.left < frame.left - 0.5 || box.right > frame.right + 0.5;
          },
        ).length;
        return {
          sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          frame: frame.width,
          outside,
        };
      });
      expect(sideways, `${where}: the page scrolls by ${sideways}px`).toBeLessThanOrEqual(0);
      expect(outside, `${where}: segments outside their frame (${frame}px)`).toBe(0);
    }
  }
});

test('84. on desktop the focus ring on the current "Host a meetup" is not the current mark', async ({
  join,
}) => {
  const guest = await guestWithAPlan(join);
  const { page } = guest;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/events/new');
  const host = page.getByRole('navigation', { name: 'Main' }).getByRole('link', {
    name: 'Host a meetup',
  });
  await expect(host).toHaveAttribute('aria-current', 'page');
  const ring = (el) =>
    style(
      el,
      'outline-style',
      'outline-width',
      'outline-offset',
      'outline-color',
      'border-top-color',
    );
  const marked = await ring(host);
  // The focus arrives by the keyboard.
  await page.keyboard.press('Shift');
  await host.focus();
  await expect(host).toBeFocused();
  const focused = await ring(host);
  // The mark is the border, which is what the page's own button has when it isn't the current one.
  expect(marked['outline-style']).toBe('none');
  expect(focused['border-top-color']).toBe(marked['border-top-color']);
  expect(marked['border-top-color']).not.toBe('rgb(29, 22, 48)');
  // The ring is something else, outside the mark and with a gap.
  expect(focused['outline-style']).toBe('solid');
  expect(focused['outline-width']).toBe('2px');
  expect(Number.parseFloat(focused['outline-offset'])).toBeGreaterThanOrEqual(3);
  // And the same button when it isn't the current one has no such border.
  await page.goto('/');
  const elsewhere = page.getByRole('navigation', { name: 'Main' }).getByRole('link', {
    name: 'Host a meetup',
  });
  expect((await ring(elsewhere))['border-top-color']).toBe('rgb(29, 22, 48)');
});

test('85. sideways, the bars and the page keep clear of the notch', async ({ join }) => {
  const { guest, id } = await guestOfEvent(join, 'Notch');
  const { page } = guest;
  const left = 47;
  const right = 47;
  // The safe areas of a phone held on its side: the notch on one side, the rounded corner on the other.
  const cdp = await page.context().newCDPSession(page);
  await page.setViewportSize({ width: 844, height: 390 });
  await cdp.send('Emulation.setSafeAreaInsetsOverride', {
    insets: { top: 0, left, bottom: 21, right },
  });
  await openEvent(guest, id);
  const edge = (selector) =>
    page.evaluate((sel) => {
      const el = document.querySelector(sel);
      const box = el.getBoundingClientRect();
      // The leftmost and rightmost content of the bar or page: its text and controls.
      const kids = [...el.querySelectorAll('*')].filter(
        (k) =>
          k.getBoundingClientRect().width > 0 &&
          (el.matches('[data-actionbar]') || !k.closest('[data-actionbar]')),
      );
      return {
        left: box.left,
        right: window.innerWidth - box.right,
        inner: Math.min(...kids.map((k) => k.getBoundingClientRect().left)),
        innerRight:
          window.innerWidth - Math.max(...kids.map((k) => k.getBoundingClientRect().right)),
      };
    }, selector);

  // The bars reach the edges of the screen, and what is in them doesn't.
  for (const selector of ['[data-topbar]', '[data-actionbar]']) {
    const bar = await edge(selector);
    expect(bar.left, selector).toBe(0);
    expect(bar.right, selector).toBe(0);
    expect(bar.inner, selector).toBeGreaterThanOrEqual(left);
    expect(bar.innerRight, selector).toBeGreaterThanOrEqual(right);
  }
  const body = await edge('main');
  expect(body.inner).toBeGreaterThanOrEqual(left);
  expect(body.innerRight).toBeGreaterThanOrEqual(right);

  // The tab bar too, on My plans.
  await page.goto('/plans');
  await expect(page.getByRole('heading', { level: 1, name: 'My plans' })).toBeVisible();
  await page.setViewportSize({ width: 844, height: 600 });
  const tabs = await edge('[data-tabbar]');
  expect(tabs.left).toBe(0);
  expect(tabs.right).toBe(0);
  expect(tabs.inner).toBeGreaterThanOrEqual(left);
  expect(tabs.innerRight).toBeGreaterThanOrEqual(right);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);
});
