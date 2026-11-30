import { expect, test } from './hooks.mjs';
import { guild } from './support.mjs';

// Hosting on a phone (D-017): five steps. jsdom applies no CSS, and `createEvent` fills the desktop page.
test('51. on a phone a meetup is hosted in five steps, with Next in a bar at the bottom, and the event page opens the audience step', async ({
  join,
}) => {
  // A Discord-sized ID (18 digits) that no earlier run has used.
  const con = guild(`51${Date.now()}000`, 'Phone Con', { icon: null });
  const { page } = await join('phone', [con], { discoverable: 'all' });
  const height = 640;
  await page.setViewportSize({ width: 375, height });
  await page.goto('/events/new');

  const question = page.getByRole('heading', { level: 1 });
  const bar = page.locator('[data-actionbar]');
  /** The step's question, the bar along the bottom edge, and nothing scrolling sideways. */
  const onStep = async (text) => {
    await expect(question).toHaveText(text);
    const box = await bar.boundingBox();
    expect(Math.round(box.y + box.height)).toBe(height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  };
  const next = async (label) => {
    const button = page.getByRole('button', { name: `Next: ${label}` });
    await expect(button).toBeInViewport({ ratio: 1 });
    await button.click();
  };

  await onStep('What’s the plan?');
  await next('When');
  await expect(page.getByText('There are 2 things to fix.')).toBeVisible();
  const title = `Steps ${Date.now()}`;
  await page.getByLabel('Title').fill(title);
  await page.getByLabel('Location', { exact: true }).fill('Hall B, table 4');
  await next('When');

  await onStep('When is it?');
  // A move starts at the new step's question.
  await expect(question).toBeFocused();
  await expect(question).toBeInViewport({ ratio: 1 });
  // The day picked on the month grid, then a quick time (#159).
  const start = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
  const day = page.locator(`[data-day="${start.toISOString().slice(0, 10)}"]`);
  // At the very end of a month it can be past the last week shown.
  if (!(await day.isVisible())) await page.getByRole('button', { name: 'Next month' }).click();
  await day.click();
  await page.getByRole('button', { name: '6:00 PM' }).click();
  await next('Spots');

  await onStep('How many spots?');
  await page.getByRole('switch', { name: 'Limit the spots' }).click();
  await next('Who can see this');

  await onStep('Who can see it?');
  await page.getByRole('checkbox', { name: con.name }).check();
  await next('Review');

  await onStep('Look good?');
  await expect(page.getByRole('region', { name: 'Preview in Discover' })).toContainText(title);
  await page.getByRole('button', { name: 'Create meetup' }).click();
  await expect(page).toHaveURL(/\/events\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();

  await page.getByRole('link', { name: 'Change who can see it' }).click();
  await onStep('Who can see it?');
  await expect(question).toBeFocused();
  await expect(page.getByRole('checkbox', { name: con.name })).toBeChecked();
});

// jsdom has no history to go back through, no scrolling and no modal dialogs.
test('54. a phone is taken to the field to fix, and leaving a changed form asks first', async ({
  join,
}) => {
  const { page } = await join('leaver', []);
  await page.setViewportSize({ width: 375, height: 640 });
  await page.goto('/people');
  await page.getByRole('link', { name: 'Host', exact: true }).click();
  const question = page.getByRole('heading', { level: 1 });
  await expect(question).toHaveText('What’s the plan?');

  // Nothing entered, nothing asked: the top bar's arrow just leaves.
  const arrow = page.getByRole('button', { name: 'Back', exact: true });
  await arrow.click();
  await expect(page).toHaveURL(/\/people$/);
  await page.getByRole('link', { name: 'Host', exact: true }).click();

  await page.getByLabel('Title').fill('Unsaved');
  await page.getByLabel('Location', { exact: true }).fill('Hall B');
  const next = page.getByRole('button', { name: /^Next: / });
  await next.click();
  await expect(question).toHaveText('When is it?');
  await next.click();
  const message = page.getByText('Choose when it starts.', { exact: true });
  const chip = page.getByRole('button', { name: '10:00 AM' });
  await expect(chip).toBeFocused();
  /** Below the top bar and above the bottom one. */
  const clear = async (locator) => {
    const box = await locator.boundingBox();
    const top = await page.locator('[data-topbar]').boundingBox();
    const bottom = await page.locator('[data-actionbar]').boundingBox();
    expect(box.y).toBeGreaterThanOrEqual(top.y + top.height);
    expect(box.y + box.height).toBeLessThanOrEqual(bottom.y);
  };
  await clear(chip);
  await clear(message);

  const dialog = page.getByRole('alertdialog', { name: 'Leave without saving?' });
  const stay = dialog.getByRole('button', { name: 'Stay' });
  const leave = dialog.getByRole('button', { name: 'Leave' });
  const stayed = async () => {
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/\/events\/new$/);
    await expect(question).toHaveText('When is it?');
  };

  // The arrow, then the browser's Back, then both again after staying.
  for (const back of [() => arrow.click(), () => page.evaluate(() => history.back())]) {
    await back();
    await expect(stay).toBeFocused();
    await stay.click();
    await stayed();
    await back();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await stayed();
  }

  // A reload asks in the browser's own words.
  const prompt = page.waitForEvent('dialog');
  const reload = page.evaluate(() => location.reload());
  const asked = await prompt;
  expect(asked.type()).toBe('beforeunload');
  await asked.dismiss();
  await reload;
  await stayed();

  await page.evaluate(() => history.back());
  await leave.click();
  await expect(page).toHaveURL(/\/people$/);
  await expect(page.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();
});
