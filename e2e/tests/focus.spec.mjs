import { crowd, goingHeading, openEvent, panel } from './rsvp.mjs';
import { createEvent } from './social.mjs';
import { mixedGuilds, newUser, signIn, isolated } from './support.mjs';
import { expect, test } from './hooks.mjs';

// A browser drops the focus from a button that becomes `disabled`, which jsdom doesn't.

/** Holds back requests of this method and path until `release`, and counts them. */
async function hold(page, method, path) {
  let count = 0;
  let release;
  const released = new Promise((resolve) => {
    release = resolve;
  });
  await page.route(path, async (route) => {
    if (route.request().method() !== method) return route.fallback();
    count += 1;
    await released;
    return route.continue();
  });
  return { release, count: () => count };
}

test('75. Join keeps the focus while it saves, and a second press sends nothing', async ({
  join,
}) => {
  const { con, host, guests } = await crowd(join, 1);
  const [guest] = guests;
  const id = await createEvent(host, {
    title: 'Keyboard club',
    audience: { guilds: [con.name] },
  });
  await openEvent(guest, id);
  const joining = await hold(guest.page, 'POST', '**/rsvp');
  const button = panel(guest).getByRole('button', {
    name: 'Join',
    exact: true,
  });
  await expect(button).toBeEnabled();
  await button.press('Enter');
  await expect(button).toBeDisabled();
  await expect(button).toBeFocused();
  await guest.page.keyboard.press('Enter');
  await guest.page.keyboard.press('Space');
  await button.click({ force: true });
  await expect(button).toBeFocused();
  joining.release();
  await expect(panel(guest).getByText('Joined', { exact: true })).toBeVisible();
  expect(joining.count()).toBe(1);
});

test('76. a server switch keeps the focus while it saves and after, and a second press sends nothing', async ({
  page,
}) => {
  await signIn(page, newUser('switch'), mixedGuilds());
  const saving = await hold(page, 'PUT', '**/api/me/guilds/*');
  const toggle = page.getByRole('switch', { name: /^Alpha Squad/ });
  await toggle.press('Space');
  await expect(toggle).toBeDisabled();
  await expect(toggle).toBeFocused();
  await page.keyboard.press('Space');
  // The whole row is the switch's label. Forced, because Playwright waits for the switch to be enabled.
  await page.getByText('Alpha Squad').click({ force: true });
  saving.release();
  await expect(toggle).toBeEnabled();
  await expect(toggle).toBeChecked();
  await expect(toggle).toBeFocused();
  expect(saving.count()).toBe(1);

  // Held down, Enter repeats.
  for (let i = 0; i < 8; i += 1) {
    await page.keyboard.down('Enter');
    await page.waitForTimeout(100);
  }
  await page.keyboard.up('Enter');
  await expect(toggle).not.toBeChecked();
  expect(saving.count()).toBe(2);
});

test('77. closing Leave with Escape goes back to Leave, and leaving or a removed row passes the focus on', async ({
  join,
}) => {
  const { con, host, guests } = await crowd(join, 1);
  const [guest] = guests;
  const id = await createEvent(host, {
    title: 'Focus club',
    audience: { guilds: [con.name] },
  });
  await openEvent(guest, id);
  const button = (name) => panel(guest).getByRole('button', { name, exact: true });
  await expect(button('Join')).toBeEnabled();
  await button('Join').press('Enter');
  await expect(panel(guest).getByText('Joined', { exact: true })).toBeFocused();

  const dialog = guest.page.getByRole('alertdialog');
  await button('Leave').press('Enter');
  await expect(dialog.getByRole('button', { name: 'Stay' })).toBeFocused();
  await guest.page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(button('Leave')).toBeFocused();

  await button('Leave').press('Enter');
  await dialog.getByRole('button', { name: 'Leave', exact: true }).press('Enter');
  await expect(button('Join')).toBeFocused();
  await button('Join').press('Enter');
  await expect(panel(guest).getByText('Joined', { exact: true })).toBeVisible();

  // The guest is the last row on the host's list.
  await openEvent(host, id);
  await host.page.getByRole('button', { name: `Remove ${isolated(guest.name)}` }).press('Enter');
  await host.page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Remove', exact: true })
    .press('Enter');
  await expect(goingHeading(host, 1)).toBeFocused();
});
