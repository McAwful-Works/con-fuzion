import { apiWrite, crowd, joinEvent, openEvent, panel } from './rsvp.mjs';
import { createEvent } from './social.mjs';
import { expect, test } from './hooks.mjs';

// What a screen reader is told (#268). In a browser, for where the focus really is when the news arrives.

test('86. a meetup announces a spot held for you, and leaves what the focus lands on to the focus', async ({
  join,
}) => {
  const { con, host, guests } = await crowd(join, 2);
  const [first, second] = guests;
  const id = await createEvent(host, {
    title: 'Loud and clear',
    capacity: 2,
    audience: { guilds: [con.name] },
  });
  await joinEvent(first, id, 'Joined');

  await openEvent(second, id);
  const region = panel(second).getByRole('status');
  const button = panel(second).getByRole('button', { name: 'Join', exact: true });
  await expect(button).toBeEnabled();
  await expect(region).toBeEmpty();
  // Everything the region holds from here on.
  await region.evaluate((el) => {
    window.heard = [];
    new MutationObserver(() => {
      if (el.textContent) window.heard.push(el.textContent);
    }).observe(el, { childList: true, characterData: true, subtree: true });
  });
  const heard = () => second.page.evaluate(() => window.heard);

  await button.press('Enter');
  await expect(panel(second).getByText('Waitlisted #1', { exact: true })).toBeFocused();
  await second.page.waitForTimeout(500);
  expect(await heard()).toEqual([]);

  expect((await apiWrite(first, 'DELETE', `/events/${id}/rsvp`)).status()).toBe(204);
  // As on coming back to the tab, which asks again.
  await expect(async () => {
    await second.page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    await expect(region).toContainText('A spot is held for you. Accept before', { timeout: 1_000 });
  }).toPass({ timeout: 20_000 });

  await panel(second).getByRole('button', { name: 'Decline' }).click();
  const dialog = second.page.getByRole('alertdialog');
  await expect(dialog).toHaveAccessibleDescription(/give up the spot/);
  await dialog.getByRole('button', { name: 'Keep the offer' }).press('Enter');

  const said = (await heard()).length;
  await panel(second).getByRole('button', { name: 'Accept spot' }).press('Enter');
  await expect(panel(second).getByText('Joined', { exact: true })).toBeFocused();
  await second.page.waitForTimeout(500);
  expect(await heard()).toHaveLength(said);
  await expect(region).toBeEmpty();
});
