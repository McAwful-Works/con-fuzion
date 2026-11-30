import { grantRoles, joinAdmin, signInAgain } from './admin.mjs';
import { expect, test } from './hooks.mjs';
import { apiWrite, crowd } from './rsvp.mjs';
import { createEvent, openFeed } from './social.mjs';

// Where a page sits and where it opens (#172), which unit tests can't see: jsdom neither lays out nor scrolls.
test.describe.configure({ timeout: 120_000 });

const scrollY = (page) => page.evaluate(() => Math.round(window.scrollY));

/** Two frames on, whatever a change of address renders has been drawn, and its scrolling done. */
const drawn = (page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );

/** Scrolls down to `y`, which the page must be tall enough for. */
async function scrollDown(page, y) {
  await page.evaluate((to) => window.scrollTo(0, to), y);
  expect(await scrollY(page)).toBe(y);
}

/** Clicks without Playwright first scrolling the target into view, which would move what's being measured. */
const press = (locator) => locator.evaluate((element) => element.click());

/**
 * Makes every page until the next load tall, so that a jump to the top shows even where a page's own content is
 * short.
 */
const makeTall = (page) =>
  page.evaluate(() => {
    document.body.style.minHeight = '3000px';
  });

const heading = (page, name, level = 1) => page.getByRole('heading', { level, name, exact: true });
const sidebar = (page) => page.getByRole('navigation', { name: 'Main' });

/** A host with one meetup of their own, and the server it's open to. */
async function hosting(join, title) {
  const { con, host } = await crowd(join, 0);
  const full = `${title} ${host.user.id.slice(-6)}`;
  const id = await createEvent(host, { title: full, audience: { guilds: [con.name] } });
  return { con, host, id, title: full };
}

test('55. a new page starts at its top, and Back returns to where you were', async ({ join }) => {
  const { con, host, id, title } = await hosting(join, 'Top of the page');
  const { page } = host;
  await createEvent(host, { title: `${title} again`, days: 3, audience: { guilds: [con.name] } });
  await page.goto(`/events/${id}`);
  await page.setViewportSize({ width: 1280, height: 500 });

  // As reported: from further down Edit to the Host form, which has nothing to load and so never
  // got short enough to bring the page back up by itself.
  await press(page.getByRole('link', { name: 'Edit event' }));
  await expect(heading(page, 'Edit meetup')).toBeVisible();
  await scrollDown(page, 500);
  await press(sidebar(page).getByRole('link', { name: 'Host a meetup' }));
  await expect(heading(page, 'New meetup')).toBeVisible();
  await expect.poll(() => scrollY(page)).toBe(0);
  await page.goBack();
  await expect(heading(page, 'Edit meetup')).toBeVisible();
  await expect.poll(() => scrollY(page)).toBe(500);

  // On a phone: from further down Discover to a meetup, and back with the top bar's Back.
  await page.setViewportSize({ width: 375, height: 400 });
  await openFeed(host);
  await scrollDown(page, 150);
  await press(page.locator(`main a[href="/events/${id}"]`));
  await expect(heading(page, title)).toBeVisible();
  await expect.poll(() => scrollY(page)).toBe(0);
  await press(page.getByRole('button', { name: 'Back', exact: true }));
  await expect(heading(page, 'Discover')).toBeVisible();
  await expect.poll(() => scrollY(page)).toBe(150);
});

test('56. changing a page’s query leaves it where it is: filters, search, segments and the calendar', async ({
  join,
}) => {
  const { con, host, id } = await hosting(join, 'Stay put');
  const guest = await join('reporter', [con], { discoverable: [con.name] });
  const report = await apiWrite(guest, 'POST', '/reports', {
    targetType: 'EVENT',
    targetId: id,
    reason: 'SPAM',
  });
  expect(report.status()).toBe(204);
  const { page } = host;
  await page.setViewportSize({ width: 1280, height: 600 });
  /** `control` has taken effect, the address says so, and the page hasn't moved. */
  const stays = async (on, control, state, address, y = 60) => {
    await press(control);
    await expect(on).toHaveURL(address);
    if (state) await expect(control).toHaveAttribute(...state);
    await drawn(on);
    expect(await scrollY(on)).toBe(y);
  };
  /** To another page through the sidebar, which starts at its top however tall it is. */
  const open = async (on, link, name) => {
    await press(sidebar(on).getByRole('link', { name: link }));
    await expect(heading(on, name)).toBeVisible();
    await expect.poll(() => scrollY(on)).toBe(0);
    await scrollDown(on, 60);
  };

  await openFeed(host);
  await makeTall(page);
  await scrollDown(page, 60);
  const spots = page.getByRole('button', { name: 'Has spots' });
  await stays(page, spots, ['aria-pressed', 'true'], /\?hasSpots=true$/);
  // Focus can move the page a little by itself, to show the field clear of the top: measure from there.
  const search = page.getByRole('searchbox', { name: 'Search meetups' });
  await search.focus();
  const focused = await scrollY(page);
  expect(focused).toBeGreaterThan(0);
  await search.fill('Stay');
  await expect(page).toHaveURL(/q=Stay/);
  await drawn(page);
  expect(await scrollY(page)).toBe(focused);

  await open(page, 'My plans', 'My plans');
  const waiting = page.getByRole('button', { name: /^Waiting/ });
  await stays(page, waiting, ['aria-pressed', 'true'], /\?tab=waiting$/);
  const calendar = page.getByRole('button', { name: 'Calendar', exact: true });
  await stays(page, calendar, ['aria-pressed', 'true'], /view=calendar/);

  await open(page, 'People', 'People');
  const circles = page
    .getByRole('navigation', { name: 'People lists' })
    .getByRole('link', { name: /^Circles/ });
  await stays(page, circles, ['aria-current', 'page'], /\?tab=circles$/);

  const admin = await joinAdmin(join);
  await admin.page.setViewportSize({ width: 1440, height: 600 });
  await admin.page.goto('/admin');
  const reports = admin.page.getByRole('table', { name: 'Open reports' }).getByRole('link');
  await expect(reports.first()).toBeVisible();
  await makeTall(admin.page);
  await scrollDown(admin.page, 60);
  const status = (name) =>
    admin.page.getByRole('navigation', { name: 'Report status' }).getByRole('link', { name });
  await stays(admin.page, status('Dismissed'), ['aria-current', 'page'], /status=DISMISSED$/);
  await stays(admin.page, status('Open'), ['aria-current', 'page'], /status=OPEN$/);
  // On desktop a report opens beside the queue, which stays where it was, and closes the same way.
  await expect(reports.first()).toBeVisible();
  await press(reports.first());
  await expect(admin.page.getByRole('heading', { level: 2, name: /^Report \d+$/ })).toBeFocused();
  await drawn(admin.page);
  expect(await scrollY(admin.page)).toBe(60);
  const close = admin.page.getByRole('link', { name: 'Back to reports' });
  await stays(admin.page, close, undefined, /\/admin$/);

  await press(admin.page.getByRole('link', { name: 'Users', exact: true }));
  const field = admin.page.getByLabel('Name, user ID or Discord ID');
  await expect(field).toBeVisible();
  await expect.poll(() => scrollY(admin.page)).toBe(0);
  await scrollDown(admin.page, 60);
  await field.fill(host.user.id);
  const submit = admin.page.getByRole('button', { name: 'Search', exact: true });
  await stays(admin.page, submit, undefined, new RegExp(`q=${host.user.id}$`));
});

test('57. the audience link opens Edit at “Who can see this”, on desktop and on a phone', async ({
  join,
}) => {
  const { host, id, title } = await hosting(join, 'Straight to the audience');
  const { page } = host;
  const link = page.getByRole('link', { name: 'Change who can see it' });

  await page.setViewportSize({ width: 1280, height: 500 });
  const audience = heading(page, 'Who can see this', 2);
  const landed = async () => {
    await expect(audience).toBeFocused();
    await expect(audience).toBeInViewport({ ratio: 1 });
    expect(await scrollY(page)).toBeGreaterThan(0);
  };
  // From a link, from further down the event, and Back returns there. Then again, with the form's
  // data already loaded.
  await page.goto(`/events/${id}`);
  await expect(heading(page, title)).toBeVisible();
  await makeTall(page);
  for (let visit = 0; visit < 2; visit += 1) {
    await scrollDown(page, 80);
    await press(link);
    await expect(page).toHaveURL(/\/edit#audience$/);
    await landed();
    await page.goBack();
    await expect(heading(page, title)).toBeVisible();
    await expect.poll(() => scrollY(page)).toBe(80);
  }
  // And straight from its address, with everything still to load.
  await page.goto(`/events/${id}/edit#audience`);
  await landed();

  // A phone opens the audience step, its question clear of the top bar.
  await page.setViewportSize({ width: 375, height: 640 });
  await page.goto(`/events/${id}`);
  await expect(heading(page, title)).toBeVisible();
  await makeTall(page);
  await scrollDown(page, 200);
  await press(link);
  const question = heading(page, 'Who can see it?');
  await expect(question).toBeFocused();
  await expect(question).toBeInViewport({ ratio: 1 });
  const bar = await page.locator('[data-topbar]').boundingBox();
  expect((await question.boundingBox()).y).toBeGreaterThanOrEqual(bar.y + bar.height);
});

test('58. from 1024px up the column is centred beside the sidebar, and the 2FA note lines up with it', async ({
  join,
}) => {
  // A moderator without Discord 2FA is who gets the note.
  const admin = await joinAdmin(join);
  const user = await join('centred', []);
  await grantRoles(admin, user, ['MODERATOR']);
  await signInAgain(user);
  const { page } = user;
  const SIDEBAR = 264;
  for (const width of [1024, 1440, 1990]) {
    await page.setViewportSize({ width, height: 800 });
    // Each page keeps its own widest: 70rem where there's a side column, else 52.5rem.
    for (const [path, name, widest] of [
      ['/', 'Discover', 1120],
      ['/inbox', 'Inbox', 840],
    ]) {
      await page.goto(path);
      await expect(heading(page, name)).toBeVisible();
      const side = await sidebar(page).boundingBox();
      expect([side.x, side.width]).toEqual([0, SIDEBAR]);
      const space = (await page.evaluate(() => document.documentElement.clientWidth)) - SIDEBAR;
      const column = await page.getByRole('main').boundingBox();
      expect(column.width).toBeCloseTo(Math.min(space, widest), 0);
      expect(column.x).toBeCloseTo(SIDEBAR + (space - column.width) / 2, 0);
      // The note is as wide as the column's content, 2.5rem in from each side.
      const note = await page.getByRole('note').boundingBox();
      expect(note.x).toBeCloseTo(column.x + 40, 0);
      expect(note.width).toBeCloseTo(column.width - 80, 0);
    }
  }
});

// Beside the form's own leave prompt (#173), which blocks the navigation the scrolling follows.
test('59. a changed form scrolled down: Stay leaves it as it was, Leave and a save open the next page where they should', async ({
  join,
}) => {
  const { con, host } = await crowd(join, 0);
  const { page } = host;
  await page.setViewportSize({ width: 1280, height: 500 });
  await openFeed(host);
  await makeTall(page);
  await scrollDown(page, 40);

  const dialog = page.getByRole('alertdialog', { name: 'Leave without saving?' });
  const answer = (name) => dialog.getByRole('button', { name }).click();
  const title = page.getByLabel('Title');
  const toForm = async () => {
    await press(sidebar(page).getByRole('link', { name: 'Host a meetup' }));
    await expect(heading(page, 'New meetup')).toBeVisible();
    await expect.poll(() => scrollY(page)).toBe(0);
  };
  /** Types a title, then goes further down, so the field that has the focus is out of view. */
  const change = async () => {
    await title.fill('Unsaved');
    await scrollDown(page, 400);
    await expect(title).toBeFocused();
    await expect(title).not.toBeInViewport();
  };
  /** `leave` asks, and Stay leaves the address, the scroll and what's typed as they were. */
  const stays = async (leave) => {
    await leave();
    await answer('Stay');
    await expect(dialog).toBeHidden();
    await drawn(page);
    await expect(page).toHaveURL(/\/events\/new$/);
    await expect(title).toHaveValue('Unsaved');
    expect(await scrollY(page)).toBe(400);
  };

  // The browser's Back, to the page before, at the position it was left in.
  await toForm();
  await change();
  const back = () => page.evaluate(() => history.back());
  await stays(back);
  await back();
  await answer('Leave');
  await expect(heading(page, 'Discover')).toBeVisible();
  await expect.poll(() => scrollY(page)).toBe(40);

  // A sidebar link, to the top of the new page.
  await toForm();
  await change();
  const people = () => press(sidebar(page).getByRole('link', { name: 'People' }));
  await stays(people);
  await people();
  await answer('Leave');
  await expect(heading(page, 'People')).toBeVisible();
  await expect.poll(() => scrollY(page)).toBe(0);

  // A save asks nothing, and opens the new meetup at its top.
  await toForm();
  const name = `Saved from further down ${host.user.id.slice(-6)}`;
  await title.fill(name);
  await page.getByLabel('Location', { exact: true }).fill('Hall B');
  await page.getByRole('button', { name: 'Other…' }).click();
  const inTwoDays = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
  await page.getByLabel('Starts').fill(inTwoDays.toISOString().slice(0, 16));
  await page.getByRole('checkbox', { name: con.name, exact: true }).check();
  await scrollDown(page, 400);
  await press(page.getByRole('button', { name: 'Create meetup' }));
  await expect(heading(page, name)).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect.poll(() => scrollY(page)).toBe(0);
});
