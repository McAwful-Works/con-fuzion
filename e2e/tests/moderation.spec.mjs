import { randomUUID } from 'node:crypto';
import {
  expectSignedOut,
  expectSignInRefused,
  findUser,
  fitsWidth,
  grantRoles,
  joinAdmin,
  joinModerator,
  openReport,
  queueEntry,
  signInAgain,
} from './admin.mjs';
import { expect, test } from './hooks.mjs';
import { apiWrite, crowd, errorType, joinEvent, openEvent, userId } from './rsvp.mjs';
import {
  bell,
  createEvent,
  eventStatus,
  expectFeed,
  expectSchedule,
  openInbox,
} from './social.mjs';
import { isolated } from './support.mjs';

// M5 (D-015): the MFA gate, role grants, reports and hiding, suspensions and bans. Each test signs in several users,
// so the default 30 seconds is tight on a slow runner.
test.describe.configure({ timeout: 120_000 });

/** What `GET /api/me` says about the player's roles. */
async function myRoles({ page }) {
  const response = await page.request.get('/api/me');
  expect(response.status()).toBe(200);
  const { roles, mfaRequired } = (await response.json()).body;
  return { roles: [...roles].sort(), mfaRequired };
}

/** The status of an admin API read as the player. */
const adminStatus = async ({ page }, path) =>
  (await page.request.get(`/api/admin${path}`)).status();

/** The sidebar's link to the admin area. */
const moderationLink = ({ page }) => page.getByRole('link', { name: 'Moderation' });

/** `days` from today as a date input takes it. Contexts run in UTC. */
const dayFromNow = (days) =>
  new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

test.describe('roles', () => {
  test('37. a moderator without Discord 2FA acts as a plain user: no admin link or page, a 403 from the API', async ({
    join,
  }) => {
    const admin = await joinAdmin(join);
    const user = await join('no-mfa', []); // Discord reports 2FA off
    await grantRoles(admin, user, ['MODERATOR']);
    await signInAgain(user);

    expect(await myRoles(user)).toEqual({ roles: ['USER'], mfaRequired: true });
    await expect(user.page.getByRole('note')).toContainText(
      'Your moderator tools are switched off',
    );
    await expect(moderationLink(user)).toHaveCount(0);
    await user.page.goto('/admin');
    await expect(user.page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await expect(user.page.getByRole('heading', { name: 'Moderation' })).toHaveCount(0);

    for (const path of ['/reports', '/reports/1', '/users?q=e2e', '/audit']) {
      const response = await user.page.request.get(`/api/admin${path}`);
      expect(response.status(), path).toBe(403);
      expect(await errorType(response)).toBe('FORBIDDEN');
    }
    // A write is refused too, with a valid CSRF token, so it's the role that is missing.
    const hide = await apiWrite(user, 'POST', `/admin/events/${randomUUID()}/hide`, {
      reason: 'No',
    });
    expect(hide.status()).toBe(403);

    // The same account with 2FA on: the role takes effect at the next sign-in.
    await user.page.goto('/you');
    await user.page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(user.page).toHaveURL(/\/welcome$/);
    await signInAgain(user, { mfaEnabled: true });

    expect(await myRoles(user)).toEqual({ roles: ['MODERATOR', 'USER'], mfaRequired: false });
    await expect(moderationLink(user)).toBeVisible();
    await expect(user.page.getByRole('note')).toHaveCount(0);
    expect(await adminStatus(user, '/reports')).toBe(200);
  });

  test('38. an admin grants MODERATOR in the admin area: the user is signed out, and signs in again with the role', async ({
    join,
  }) => {
    const admin = await joinAdmin(join);
    const user = await join('promoted', [], { mfaEnabled: true });
    expect(await myRoles(user)).toEqual({ roles: ['USER'], mfaRequired: false });
    expect(await adminStatus(user, '/reports')).toBe(403);

    const card = await findUser(admin, user);
    await card.getByRole('button', { name: `Roles for ${user.name}` }).click();
    await card.getByRole('checkbox', { name: 'Moderator' }).check();
    await card.getByRole('button', { name: 'Save roles' }).click();
    await expect(card.getByText(`Roles for ${isolated(user.name)} saved.`)).toBeVisible();

    // The change ends their sessions (D-015), so the old one can't carry the new role.
    await expectSignedOut(user);
    await signInAgain(user);

    expect(await myRoles(user)).toEqual({ roles: ['MODERATOR', 'USER'], mfaRequired: false });
    expect(await adminStatus(user, '/reports')).toBe(200);
    // A moderator, not an admin.
    expect(await adminStatus(user, '/audit')).toBe(403);
    await moderationLink(user).click();
    const sections = user.page.getByRole('navigation', { name: 'Moderation sections' });
    await expect(sections.getByRole('link')).toHaveText(['Reports', 'Users']);
  });
});

test.describe('reports and hidden events', () => {
  test('39. report, queue, hide: attendees lose the event silently, the host sees why, resolving tells the reporter', async ({
    join,
  }) => {
    const admin = await joinAdmin(join);
    const moderator = await joinModerator(join, admin);
    const { con, host, guests } = await crowd(join, 3);
    const [reporter, attendee, onlooker] = guests;
    const title = `Reported meetup ${host.user.id}`;
    const note = 'This looks like an advert.';
    const reason = 'Advertising is not a meetup.';
    const id = await createEvent(host, { title, audience: { guilds: [con.name] } });
    await joinEvent(reporter, id, 'Joined');
    await joinEvent(attendee, id, 'Joined');

    // Before the hide they all see it, so "gone" below means something.
    for (const player of [reporter, attendee]) {
      await expectFeed(player, { sees: [title] });
      await expectSchedule(player, { sees: [title] });
    }
    await expectFeed(onlooker, { sees: [title] });

    await openEvent(reporter, id);
    await reporter.page.getByRole('button', { name: 'Report event' }).click();
    const sheet = reporter.page.getByRole('form', { name: `Report “${title}”` });
    await sheet.getByRole('radio', { name: 'Spam or a scam' }).check();
    await sheet.getByLabel('Anything else we should know? (optional)').fill(note);
    await sheet.getByRole('button', { name: 'Send report' }).click();
    await expect(reporter.page.getByText('Thanks. The moderators will look at it.')).toBeVisible();

    // The moderator is told, and works the report from the queue.
    await openInbox(moderator);
    const received = moderator.page
      .getByRole('listitem')
      .filter({ hasText: 'A new report is waiting for review.' });
    await received.getByRole('link', { name: 'Open reports' }).click();
    await openReport(moderator, `Event: ${isolated(title)}`);
    const detail = moderator.page.getByRole('article');
    await expect(detail).toContainText('Spam or a scam');
    await expect(detail).toContainText(note);

    await detail.getByRole('button', { name: 'Hide event', exact: true }).click();
    await detail.getByLabel('Reason (the host reads it)').fill(reason);
    await detail.getByRole('button', { name: 'Hide', exact: true }).click();
    await expect(detail.getByText('Event hidden.')).toBeVisible();

    // Gone for everyone who could see it, joined or not: the API, the page, the feed and My plans.
    for (const player of [reporter, attendee, onlooker]) {
      expect(await eventStatus(player, id), player.name).toBe(404);
      expect((await player.page.request.get(`/api/events/${id}/spots`)).status()).toBe(404);
      await player.page.goto(`/events/${id}`);
      await expect(player.page.getByRole('heading', { name: 'Event not found' })).toBeVisible();
      await expectFeed(player, { hidden: [title] });
      await expectSchedule(player, { hidden: [title] });
    }
    // Silently: nobody who was going, or could have, is told. Neither is the reporter, yet.
    for (const player of [reporter, attendee, onlooker]) {
      await openInbox(player);
      await expect(player.page.getByText('Nothing yet.')).toBeVisible();
    }

    // The host still has it, with a banner that gives the reason, and a notification.
    await openEvent(host, id);
    const banner = host.page
      .getByRole('status')
      .filter({ hasText: 'The moderators hid this event.' });
    await expect(banner).toContainText(`Reason: ${reason}`);
    await openInbox(host);
    const toHost = host.page.getByRole('listitem');
    await expect(toHost).toHaveCount(1);
    await expect(toHost).toContainText(`“${isolated(title)}” was hidden by the moderators.`);
    await expect(toHost).toContainText(`Reason: ${isolated(reason)}`);

    await detail.getByRole('button', { name: 'Resolve report' }).click();
    await detail.getByRole('radio', { name: 'Actioned' }).check();
    await detail.getByLabel('Note for moderators (optional)').fill('Hidden as advertising.');
    await detail.getByRole('button', { name: 'Resolve', exact: true }).click();
    await expect(detail.getByText('Report resolved.')).toBeVisible();

    // It has moved from the open queue to the actioned one (newest first, so it's on the first page).
    await detail.getByRole('link', { name: 'Back to reports' }).click();
    await moderator.page.getByRole('link', { name: 'Actioned', exact: true }).click();
    await expect(queueEntry(moderator, 'Actioned reports', title)).toBeVisible();

    // The reporter hears that it was reviewed, and nothing about what was reported or done.
    await reporter.page.goto('/');
    await expect(bell(reporter)).toHaveAccessibleName('Inbox, 1 unread');
    await openInbox(reporter);
    const reviewed = reporter.page.getByRole('listitem');
    await expect(reviewed).toHaveCount(1);
    await expect(reviewed).toContainText(
      'The moderators reviewed a report you sent. Thank you for telling us.',
    );
    await expect(reviewed).not.toContainText(title);
    await expect(reviewed).not.toContainText(reason);
    await expect(reviewed.getByRole('link')).toHaveCount(0);

    // The host never hears of the report: the hide is still their only notification.
    await openInbox(host);
    await expect(host.page.getByRole('listitem')).toHaveCount(1);
  });

  // The layout, which unit tests can't see.
  test('46. the report sits beside the queue on desktop, and replaces it on a phone', async ({
    join,
  }) => {
    const admin = await joinAdmin(join);
    const reporter = await join('layout-reporter', []);
    const reported = await join('layout-reported', []);
    const sent = await apiWrite(reporter, 'POST', '/reports', {
      targetType: 'USER',
      targetId: await userId(reported),
      reason: 'HARASSMENT',
      note: null,
    });
    expect(sent.status()).toBe(204);
    const title = `Person: ${isolated(reported.name)}`;
    const { page } = admin;

    await page.goto('/admin');
    await openReport(admin, title);
    const table = page.getByRole('table', { name: 'Open reports' });
    const detail = page.getByRole('article');
    await expect(detail).toContainText(title);
    const queue = await table.boundingBox();
    const beside = await detail.boundingBox();
    expect(beside.x).toBeGreaterThan(queue.x + queue.width);
    // The shell's column is wider here than on other pages (52.5rem, 840px).
    expect((await page.getByRole('main').boundingBox()).width).toBeGreaterThan(900);
    expect(await fitsWidth(admin)).toBe(true);

    await page.setViewportSize({ width: 375, height: 800 });
    await expect(table).toHaveCount(0);
    await expect(detail).toBeVisible();
    expect(await fitsWidth(admin)).toBe(true);

    await detail.getByRole('link', { name: 'Back to reports' }).click();
    const cards = page.getByRole('list', { name: 'Open reports' });
    await expect(cards.getByRole('link').filter({ hasText: title })).toBeVisible();
    await expect(detail).toHaveCount(0);
    expect(await fitsWidth(admin)).toBe(true);
  });

  test('65. a form in the report panel adds no second scrollbar, and every button can be reached', async ({
    join,
  }) => {
    const admin = await joinAdmin(join);
    const { con, host, guests } = await crowd(join, 1);
    const title = `Tall report ${host.user.id}`;
    const id = await createEvent(host, {
      title,
      audience: { guilds: [con.name] },
    });
    const sent = await apiWrite(guests[0], 'POST', '/reports', {
      targetType: 'EVENT',
      targetId: id,
      reason: 'UNSAFE',
      note: 'A long note. '.repeat(70),
    });
    expect(sent.status()).toBe(204);
    const { page } = admin;
    const detail = page.getByRole('article');

    for (const [width, height] of [
      [1440, 900],
      [1024, 768],
    ]) {
      await page.setViewportSize({ width, height });
      await page.goto('/admin');
      await openReport(admin, `Event: ${isolated(title)}`);
      await expect(page.getByRole('heading', { level: 2, name: /^Report \d+$/ })).toBeFocused();
      // A queue longer than the panel, scrolled part of the way down: the hard case for a tall panel.
      await page.getByRole('region', { name: 'Reports' }).evaluate((queue) => {
        queue.style.height = '8000px';
      });
      await page.evaluate(() => window.scrollTo(0, 1500));
      await detail.getByRole('button', { name: 'Cancel event' }).click();
      const form = detail.getByRole('form', { name: 'Cancel event' });
      await form.getByLabel('Reason (the host reads it)').fill('Not a public space.');

      const scrollers = await page.evaluate(() =>
        [...document.querySelectorAll('main, main *')]
          .filter(
            (el) =>
              el.tagName !== 'TEXTAREA' &&
              /auto|scroll/.test(getComputedStyle(el).overflowY) &&
              el.scrollHeight > el.clientHeight,
          )
          .map((el) => el.className),
      );
      expect(scrollers).toEqual([]);
      // Taller than the window, or this would show nothing.
      expect((await detail.boundingBox()).height).toBeGreaterThan(height);

      // With the mouse wheel, down to the last button and back up to the first link.
      await page.mouse.move(width - 200, height / 2);
      const wheelTo = (target, delta) =>
        expect(async () => {
          await page.mouse.wheel(0, delta);
          await expect(target).toBeInViewport({ ratio: 1, timeout: 200 });
        }).toPass({ timeout: 15_000 });
      await wheelTo(detail.getByRole('button', { name: 'Resolve report' }), 250);
      // Without going all the way to the end of the queue.
      const left = await page.evaluate(
        () => document.documentElement.scrollHeight - window.innerHeight - window.scrollY,
      );
      expect(left).toBeGreaterThan(500);
      await wheelTo(detail.getByRole('link', { name: 'Back to reports' }), -250);

      // With the keyboard, from the first link to the last button.
      await detail.getByRole('link', { name: 'Back to reports' }).focus();
      const last = detail.getByRole('button', { name: 'Resolve report' });
      for (let i = 0; i < 20; i += 1) {
        await page.keyboard.press('Tab');
        // The browser only brings a text box's caret into view, so part of one is enough.
        const focused = page.locator(':focus');
        const isText = await focused.evaluate((el) => el.tagName === 'TEXTAREA');
        await expect(focused).toBeInViewport({ ratio: isText ? 0.1 : 1 });
        if (await last.evaluate((el) => el === document.activeElement)) break;
      }
      await expect(last).toBeFocused();
      await detail.getByRole('button', { name: 'Never mind' }).click();
      await expect(detail.getByRole('heading', { name: /^Report \d+$/ })).toBeVisible();
    }
  });

  test('67. a tall report opens at its top, with the queue where it was: at its end, from another, and after Back', async ({
    join,
  }) => {
    const admin = await joinAdmin(join);
    const { con, host, guests } = await crowd(join, 1);
    const title = `Far down ${host.user.id}`;
    const id = await createEvent(host, { title, audience: { guilds: [con.name] } });
    const sent = await apiWrite(guests[0], 'POST', '/reports', {
      targetType: 'EVENT',
      targetId: id,
      reason: 'UNSAFE',
      note: 'A long note. '.repeat(70),
    });
    expect(sent.status()).toBe(204);
    const { page } = admin;
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/admin');
    await openReport(admin, `Event: ${isolated(title)}`);
    const first = Number(new URL(page.url()).pathname.split('/').pop());
    const { body: real } = await (await page.request.get(`/api/admin/reports/${first}`)).json();

    // A queue of as many rows as wanted: copies of this report under other IDs, then the report itself.
    let copies = 40;
    const longer = { ...real, note: 'A much longer note. '.repeat(45) };
    const ids = () => [...Array.from({ length: copies }, (_, i) => 900_000 + i), first];
    await page.route('**/api/admin/reports?status=OPEN&limit=20', (route) =>
      route.fulfill({
        json: {
          responseType: 'REPORT_PAGE',
          body: { items: ids().map((n) => ({ ...real, id: n })), nextCursor: null },
        },
      }),
    );
    await page.route(/\/api\/admin\/reports\/9\d{5}$/, (route) =>
      route.fulfill({
        json: {
          responseType: 'REPORT',
          body: { ...longer, id: Number(route.request().url().split('/').pop()) },
        },
      }),
    );
    await page.route('**/api/admin/reports?status=DISMISSED&limit=20', (route) =>
      route.fulfill({
        json: { responseType: 'REPORT_PAGE', body: { items: [], nextCursor: null } },
      }),
    );
    const scrollY = () => page.evaluate(() => Math.round(window.scrollY));
    /** How far the page can scroll. */
    const scrollable = () =>
      page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
    const entry = (n) =>
      page.getByRole('table', { name: 'Open reports' }).locator(`a[href="/admin/reports/${n}"]`);
    const heading = (n) => page.getByRole('heading', { level: 2, name: `Report ${n}` });
    /** Without Playwright first scrolling the row into view, which would move what's being measured. */
    const choose = (n) => entry(n).evaluate((link) => link.click());
    const toEnd = async () => {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForTimeout(300);
      return scrollY();
    };
    /** Report `n` has its heading focused and in view, with the page where it was, once its size has settled. */
    const opens = async (n, at) => {
      await expect(heading(n)).toBeFocused();
      await page.waitForTimeout(300);
      await expect(heading(n)).toBeInViewport({ ratio: 1 });
      expect(await scrollY()).toBe(at);
    };

    const backFromEvent = async (y) => {
      await page.getByRole('link', { name: 'Open event' }).evaluate((link) => link.click());
      await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
      await page.goBack();
      await expect(heading(first)).toBeVisible();
      await expect.poll(scrollY).toBe(y);
      await page.waitForTimeout(300);
      await expect(heading(first)).toBeInViewport({ ratio: 1 });
      expect(await scrollY()).toBe(y);
    };

    // The last report, with the page at its end.
    await page.goto('/admin');
    await expect(entry(first)).toBeVisible();
    let at = await toEnd();
    expect(at).toBeGreaterThan(1000);
    await choose(first);
    await opens(first, at);
    expect((await page.getByRole('article').boundingBox()).height).toBeGreaterThan(768);

    // Open the event and come back, as a normal review step: the report is at its top again, with the page
    // at the end of the room made for it.
    at = await toEnd();
    await backFromEvent(at);

    // From the end of that room, to others: not yet loaded, and loaded.
    at = await toEnd();
    await choose(900_039);
    await opens(900_039, at);
    at = await toEnd();
    await choose(first);
    await opens(first, at);

    // And from well before its end.
    await page.evaluate(() => window.scrollTo(0, 600));
    await page.waitForTimeout(300);
    await backFromEvent(600);

    // Back from another report, chosen at the end of the room and left at the page's top.
    at = await toEnd();
    await choose(900_039);
    await opens(900_039, at);
    at = await toEnd();
    await choose(first);
    await opens(first, at);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(300);
    await page.goBack();
    await expect(heading(900_039)).toBeVisible();
    await page.waitForTimeout(300);
    await expect(heading(900_039)).toBeInViewport({ ratio: 1 });
    expect(await scrollY()).toBe(at);

    // Closed, then back at the top with a short list: no room is left over under it.
    await page.getByRole('link', { name: 'Back to reports' }).evaluate((link) => link.click());
    await expect(page.getByText('Choose a report to see it here.')).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(300);
    await page.getByRole('link', { name: 'Dismissed' }).click();
    await expect(page.getByText('No dismissed reports.')).toBeVisible();
    await page.waitForTimeout(300);
    expect(await scrollable()).toBe(0);

    // A queue shorter than the reports: from further down one, to the other.
    copies = 2;
    await page.goto('/admin');
    await choose(first);
    await expect(heading(first)).toBeFocused();
    await page.evaluate(() => window.scrollTo(0, 250));
    await page.waitForTimeout(300);
    at = await scrollY();
    expect(at).toBeGreaterThan(200);
    for (const n of [900_000, first, 900_000]) {
      await choose(n);
      await opens(n, at);
    }
  });

  test('66. cancelling a reported event takes its actions away, and keeps the message and the focus', async ({
    join,
  }) => {
    const admin = await joinAdmin(join);
    const { con, host, guests } = await crowd(join, 1);
    const title = `Cancelled report ${host.user.id}`;
    const id = await createEvent(host, { title, audience: { guilds: [con.name] } });
    const sent = await apiWrite(guests[0], 'POST', '/reports', {
      targetType: 'EVENT',
      targetId: id,
      reason: 'UNSAFE',
      note: null,
    });
    expect(sent.status()).toBe(204);
    const { page } = admin;
    const actions = page.getByRole('button', { name: /^(Hide|Unhide|Cancel) event$/ });

    await page.goto('/admin');
    await openReport(admin, `Event: ${isolated(title)}`);
    const detail = page.getByRole('article');
    await expect(detail.getByRole('button', { name: 'Cancel event' })).toBeVisible();
    // With the keyboard, so a lost focus would strand it at the top of the page.
    await detail.getByRole('button', { name: 'Cancel event' }).press('Enter');
    const form = detail.getByRole('form', { name: 'Cancel event' });
    await form.getByLabel('Reason (the host reads it)').fill('Not a public space.');
    await form.getByRole('button', { name: 'Cancel it' }).press('Enter');
    const message = detail.getByText('Event cancelled.');
    await expect(actions).toHaveCount(0);
    await expect(message).toBeVisible();
    await expect(message).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(detail.getByRole('button', { name: 'Resolve report' })).toBeFocused();

    // And when it's opened again.
    await page.reload();
    await expect(detail.getByRole('button', { name: 'Resolve report' })).toBeVisible();
    await expect(actions).toHaveCount(0);
  });

  test('68. Hide and Unhide follow the event’s state, for this moderator and for another', async ({
    join,
  }) => {
    const admin = await joinAdmin(join);
    const first = await joinModerator(join, admin);
    const second = await joinModerator(join, admin);
    const { con, host, guests } = await crowd(join, 1);
    const title = `Hidden report ${host.user.id}`;
    const reason = 'Not a public space.';
    const id = await createEvent(host, { title, audience: { guilds: [con.name] } });
    const sent = await apiWrite(guests[0], 'POST', '/reports', {
      targetType: 'EVENT',
      targetId: id,
      reason: 'UNSAFE',
      note: null,
    });
    expect(sent.status()).toBe(204);
    const actions = ({ page }) =>
      page.getByRole('button', { name: /^(Hide|Unhide|Cancel) event$/ });
    const open = async (moderator) => {
      await moderator.page.goto('/admin');
      await openReport(moderator, `Event: ${isolated(title)}`);
      return moderator.page.getByRole('article');
    };
    /** With the keyboard, so a focus that's lost would strand it at the top of the page. */
    const press = async (moderator, verb, note) => {
      const detail = moderator.page.getByRole('article');
      await detail.getByRole('button', { name: `${verb} event`, exact: true }).press('Enter');
      const form = detail.getByRole('form', { name: `${verb} event` });
      if (note) await form.getByLabel('Reason (the host reads it)').fill(note);
      await form.getByRole('button', { name: verb, exact: true }).press('Enter');
    };
    /** The buttons, in order, and the message with the focus, from which Tab goes on down the panel. */
    const shows = async (moderator, buttons, message) => {
      await expect(actions(moderator)).toHaveText(buttons);
      const done = moderator.page.getByRole('article').getByText(message, { exact: true });
      await expect(done).toBeFocused();
      await moderator.page.keyboard.press('Tab');
      await expect(moderator.page.getByRole('button', { name: 'Resolve report' })).toBeFocused();
    };

    await open(first);
    await expect(actions(first)).toHaveText(['Hide event', 'Cancel event']);
    await press(first, 'Hide', reason);
    await shows(first, ['Unhide event', 'Cancel event'], 'Event hidden.');
    await first.page.reload();
    await expect(actions(first)).toHaveText(['Unhide event', 'Cancel event']);

    // Another moderator who has done nothing to it is offered Unhide, and not Hide.
    await open(second);
    await expect(actions(second)).toHaveText(['Unhide event', 'Cancel event']);
    await press(second, 'Unhide');
    await shows(second, ['Hide event', 'Cancel event'], 'Event unhidden.');
    expect(await eventStatus(guests[0], id)).toBe(200);

    // And the first one sees that, once their page is loaded again.
    await first.page.reload();
    await expect(actions(first)).toHaveText(['Hide event', 'Cancel event']);
  });

  test('50. users and the audit log are tables on desktop and cards on a phone', async ({
    join,
  }) => {
    const admin = await joinAdmin(join);
    const user = await join('listed', []);
    const { page } = admin;
    const person = await findUser(admin, user);

    // The narrowest desktop, with a form open inside the table.
    await page.setViewportSize({ width: 1024, height: 800 });
    await person.getByRole('button', { name: `Ban ${user.name}` }).click();
    await expect(person.getByRole('form', { name: `Ban ${user.name}` })).toBeVisible();
    expect(await fitsWidth(admin)).toBe(true);

    await page.setViewportSize({ width: 375, height: 800 });
    const cards = page.getByRole('list', { name: 'Search results' });
    await expect(cards.getByRole('heading', { name: user.name })).toBeVisible();
    await expect(page.getByRole('table')).toHaveCount(0);
    expect(await fitsWidth(admin)).toBe(true);

    // The admin's own role grant is there at least, so the log is never empty.
    await page.goto('/admin/audit');
    await expect(page.getByRole('list', { name: 'Audit entries' })).toBeVisible();
    expect(await fitsWidth(admin)).toBe(true);

    await page.setViewportSize({ width: 1024, height: 800 });
    await expect(page.getByRole('table', { name: 'Audit entries' })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Audit entries' })).toHaveCount(0);
    expect(await fitsWidth(admin)).toBe(true);
  });
});

test.describe('suspensions and bans', () => {
  test('40. a suspension signs the user out and refuses sign-in, and lifting it lets them back in', async ({
    join,
  }) => {
    const admin = await joinAdmin(join);
    const moderator = await joinModerator(join, admin);
    const user = await join('suspended', []);
    const id = await userId(user);

    const card = await findUser(moderator, user);
    await card.getByRole('button', { name: `Suspend ${user.name}` }).click();
    await card.getByLabel('Suspended until').fill(dayFromNow(7));
    await card.getByLabel('Reason (the person never sees it)').fill('Cooling off.');
    await card.getByRole('button', { name: 'Suspend', exact: true }).click();
    await expect(card.getByText(`${isolated(user.name)} is suspended.`)).toBeVisible();

    await expectSignedOut(user);
    await expectSignInRefused(user);

    await card.getByRole('button', { name: `Unsuspend ${user.name}` }).click();
    await card.getByRole('button', { name: 'Unsuspend', exact: true }).click();
    const message = card.getByText(`${isolated(user.name)} is no longer suspended.`);
    await expect(message).toBeVisible();
    // The button goes with the suspension, and focus stays here rather than going with it.
    await expect(card.getByRole('button', { name: `Unsuspend ${user.name}` })).toHaveCount(0);
    await expect(card).not.toContainText('Suspended until');
    await expect(message).toBeFocused();
    // Nobody is signed in by it.
    await expectSignedOut(user);
    await signInAgain(user);
    expect(await userId(user)).toBe(id);
  });

  test('41. a ban cancels the user’s upcoming event, tells the people going and waiting, and refuses sign-in', async ({
    join,
  }) => {
    const admin = await joinAdmin(join);
    const { con, host, guests } = await crowd(join, 2);
    const [going, waiting] = guests;
    const title = `Banned host ${host.user.id}`;
    const reason = 'Repeated harassment.';
    const id = await createEvent(host, { title, capacity: 2, audience: { guilds: [con.name] } });
    await joinEvent(going, id, 'Joined');
    await joinEvent(waiting, id, 'Waitlisted #1');
    await expectFeed(going, { sees: [title] });

    const card = await findUser(admin, host);
    await card.getByRole('button', { name: `Ban ${host.name}` }).click();
    await card.getByLabel('Reason (the person never sees it)').fill(reason);
    await card.getByLabel(`Type the Discord ID ${host.user.id} to confirm`).fill(host.user.id);
    await card.getByRole('button', { name: 'Ban', exact: true }).click();
    await expect(card.getByText(`${isolated(host.name)} is banned.`)).toBeVisible();

    await expectSignedOut(host);
    await expectSignInRefused(host);

    for (const player of [going, waiting]) {
      await openInbox(player);
      const told = player.page.getByRole('listitem');
      await expect(told).toHaveCount(1);
      // The usual cancel notice: no reason, and nothing about moderators or the ban.
      await expect(told).toContainText(`“${isolated(title)}” was cancelled.`);
      await expect(told).not.toContainText(reason);
      await player.page.goto(`/events/${id}`);
      await expect(player.page.getByText('This event was cancelled.')).toBeVisible();
      await expectFeed(player, { hidden: [title] });
    }
  });
});
