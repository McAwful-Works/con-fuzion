import { expect, test } from './hooks.mjs';
import { befriend, bell, createEvent, openInbox } from './social.mjs';
import { crowd, fullEvent, joinEvent, leaveEvent, openEvent, panel, server } from './rsvp.mjs';
import { isolated } from './support.mjs';

// What the Inbox, offline pages and counts say (#174). Each test signs in several users, so the default 30 seconds
// is tight on a slow runner.
test.describe.configure({ timeout: 90_000 });

const OFFLINE = 'You’re offline. This needs a connection.';

test('60. a meetup opened offline says it needs a connection, after the signal drops and after a reload', async ({
  join,
}) => {
  const { con, host, guests } = await crowd(join, 1);
  const [me] = guests;
  const title = `No signal ${me.user.id.slice(-6)}`;
  const id = await createEvent(host, { title, audience: { guilds: [con.name] } });
  await joinEvent(me, id, 'Joined');

  await me.page.goto('/plans');
  await me.page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  // From this load on the worker serves the page, and keeps what the page fetches. The meetup itself isn't
  // opened again, so nothing in memory can show it.
  await me.page.reload();
  const card = me.page.getByRole('link', { name: new RegExp(`^${title}`) });
  await expect(card).toBeVisible();

  // The signal drops on My plans, then the meetup is opened.
  await me.context.setOffline(true);
  await card.click();
  await expect(me.page).toHaveURL(new RegExp(`/events/${id}$`));
  await expect(me.page.getByRole('alert')).toHaveText(OFFLINE);
  await expect(me.page.getByRole('status', { name: 'Loading the event' })).toHaveCount(0);

  // It loads by itself once the connection is back.
  await me.context.setOffline(false);
  await expect(me.page.getByRole('heading', { level: 1, name: title })).toBeVisible();

  // Reloading while offline: the app shell and who's signed in come from the saved copy, the meetup doesn't.
  await me.context.setOffline(true);
  await me.page.reload();
  // Once the request has failed there's a way to ask again, and it still says why.
  await expect(me.page.getByRole('button', { name: 'Try again' })).toBeVisible({
    timeout: 20_000,
  });
  await expect(me.page.getByRole('alert')).toContainText(OFFLINE);

  // My plans still reads from the saved copy.
  await me.page.goto('/plans');
  await expect(card).toBeVisible();

  await me.context.setOffline(false);
});

test('61. a held spot counts as taken, and the Inbox drops Review offer once it’s accepted', async ({
  join,
}) => {
  const { a, c, d, id } = await fullEvent(join);
  await openEvent(a, id);
  await leaveEvent(a);

  // c holds the freed spot: two are going, and three spots are taken.
  const who = d.page.getByRole('region', { name: 'Who’s going' });
  await expect(async () => {
    await openEvent(d, id);
    await expect(who.getByText('3 spots taken')).toBeVisible({ timeout: 1_500 });
  }).toPass({ timeout: 20_000 });
  await expect(who.getByText(/^\d+ going$/)).toHaveCount(0);

  await openInbox(c);
  const entry = c.page.getByRole('listitem');
  await expect(entry).toContainText('Accept before');
  await c.page.getByRole('link', { name: 'Review offer' }).click();
  await panel(c).getByRole('button', { name: 'Accept spot' }).click();
  await expect(panel(c).getByText('Joined', { exact: true })).toBeVisible();

  // Back through the app, which still has what it loaded before, and again from a fresh load.
  await bell(c).click();
  await expect(entry.getByRole('link', { name: 'View event' })).toBeVisible();
  await expect(entry.getByRole('link', { name: 'Review offer' })).toHaveCount(0);
  await c.page.reload();
  await expect(entry.getByRole('link', { name: 'View event' })).toBeVisible();
  await expect(entry.getByRole('link', { name: 'Review offer' })).toHaveCount(0);
  await expect(entry).not.toContainText('Accept before');
});

test('62. the Inbox names a new friend, and a cancelled meetup isn’t counted as upcoming', async ({
  join,
  baseURL,
}) => {
  const con = server('Friend Hall');
  const inviter = await join('inviter', [con], { discoverable: [con.name] });
  const friend = await join('friend', [con]);
  await befriend(inviter, friend, baseURL);

  await openInbox(inviter);
  await expect(inviter.page.getByRole('listitem')).toContainText(
    `${isolated(friend.name)} accepted your friend invite.`,
  );

  const id = await createEvent(inviter, { title: 'Rained off', audience: { friends: true } });
  await createEvent(inviter, { title: 'Still on', days: 3, audience: { friends: true } });
  await openEvent(inviter, id);
  await inviter.page.getByRole('button', { name: 'Cancel event' }).click();
  await inviter.page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Cancel event', exact: true })
    .click();
  await expect(inviter.page.getByRole('alertdialog')).toHaveCount(0);

  await inviter.page.goto('/plans');
  await expect(inviter.page.getByText('1 upcoming')).toBeVisible();
  await expect(inviter.page.getByRole('link', { name: /^Rained off/ })).toBeVisible();
});

test('70. Leave confirmed with no signal fails at once, and isn’t sent once the signal is back', async ({
  join,
}) => {
  const { con, host, guests } = await crowd(join, 1);
  const [me] = guests;
  const id = await createEvent(host, {
    title: `Stay put ${me.user.id.slice(-6)}`,
    audience: { guilds: [con.name] },
  });
  await joinEvent(me, id, 'Joined');
  // Answers the server gave to a Leave. A request the browser couldn't send has none.
  const leaves = [];
  me.page.on('response', (response) => {
    const { pathname } = new URL(response.url());
    if (response.request().method() === 'DELETE' && pathname === `/api/events/${id}/rsvp`) {
      leaves.push(response.status());
    }
  });

  await panel(me).getByRole('button', { name: 'Leave', exact: true }).click();
  const dialog = me.page.getByRole('alertdialog');
  await me.context.setOffline(true);
  await dialog.getByRole('button', { name: 'Leave', exact: true }).click();
  await expect(dialog.getByRole('alert')).toHaveText(OFFLINE);
  await expect(dialog.getByRole('button', { name: 'Leave', exact: true })).toBeEnabled();

  // Back online, the page asks for the spots again: a held Leave would have gone by then.
  const spots = me.page.waitForResponse((r) => r.url().endsWith(`/api/events/${id}/spots`));
  await me.context.setOffline(false);
  await spots;
  expect(leaves).toEqual([]);
  await openEvent(me, id);
  await expect(panel(me).getByText('Joined', { exact: true })).toBeVisible();

  await leaveEvent(me);
  expect(leaves).toEqual([204]);
});
