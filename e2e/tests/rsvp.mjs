// Helpers for the M3 RSVP specs: opening an event, joining, leaving, removing, and writes to the API with the CSRF
// header the way the SPA sends it. Everything a person can do goes through the real UI.

import { expect } from '@playwright/test';
import { createEvent } from './social.mjs';
import { guild, isolated } from './support.mjs';

/** A guest's action on an event page (the bar on phones, the side card on desktop). The host has none. */
export const panel = ({ page }) => page.getByRole('region', { name: 'Spots and signup' });

/** The facts card of an event page: when, where, and the spot counts. */
export const facts = ({ page }) => page.getByRole('region', { name: 'Event details' });

/** Opens an event page and waits for its title and facts to load. */
export async function openEvent(player, eventId) {
  await player.page.goto(`/events/${eventId}`);
  await expect(player.page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(facts(player)).toBeVisible();
}

/** Presses Join (waiting for the button to unlock) and waits for `expected`: "Joined" or "Waitlisted #N". */
export async function joinEvent(player, eventId, expected) {
  await openEvent(player, eventId);
  const join = panel(player).getByRole('button', { name: 'Join', exact: true });
  await expect(join).toBeEnabled({ timeout: 20_000 });
  await join.click();
  await expect(panel(player).getByText(expected, { exact: true })).toBeVisible();
}

/** Reopens the event page and checks the viewer's own status line. */
export async function expectStatus(player, eventId, expected) {
  await openEvent(player, eventId);
  await expect(panel(player).getByText(expected, { exact: true })).toBeVisible();
}

/**
 * Reloads the event until the facts card shows `text`. The counts in `/spots` can be up to a second old (the
 * backend's counts cache), and the page only refetches them on a poll, so a count read straight after a change
 * needs a fresh look.
 */
export async function expectSpots(player, eventId, text) {
  await expect(async () => {
    await openEvent(player, eventId);
    await expect(facts(player).getByText(text)).toBeVisible({ timeout: 1_500 });
  }).toPass({ timeout: 20_000 });
}

/** The signed-in player's own user ID (the one the API uses, not their Discord ID). */
export async function userId({ page }) {
  const response = await page.request.get('/api/me');
  expect(response.status()).toBe(200);
  return (await response.json()).body.id;
}

/** Leave, then confirm. */
export async function leaveEvent(player) {
  await panel(player).getByRole('button', { name: 'Leave', exact: true }).click();
  await player.page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Leave', exact: true })
    .click();
  await expect(panel(player).getByRole('button', { name: 'Join', exact: true })).toBeVisible();
}

/** On the host's event page: Remove next to `who`, then confirm. */
export async function removeAttendee(host, who) {
  await host.page.getByRole('button', { name: `Remove ${isolated(who.name)}` }).click();
  await host.page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Remove', exact: true })
    .click();
  await expect(host.page.getByRole('alertdialog')).toHaveCount(0);
}

/** The "Going (N)" heading of the attendee list, and the host's "Waitlist N" tab. */
export const goingHeading = ({ page }, n) =>
  page.getByRole('heading', { name: `Going (${n})`, exact: true });
export const waitlistTab = ({ page }, n) =>
  page.getByRole('button', { name: `Waitlist ${n}`, exact: true });

/**
 * Waits for the attendee list to show exactly these names, in order: `confirmed` (the host first) and `waitlist`
 * (empty when the viewer gets no waitlist, or nobody is waiting). The host's lists are behind tabs, and the Going
 * tab is left open.
 */
export async function expectAttendees({ page }, { confirmed, waitlist }) {
  const names = (list) => page.getByRole('list', { name: list }).getByRole('listitem');
  await expect(names(/^Going \(/)).toContainText(confirmed);
  const tabs = page.getByRole('group', { name: 'Guest lists' });
  if (waitlist.length === 0) {
    await expect(tabs.getByRole('button', { name: /^Waitlist [1-9]/ })).toHaveCount(0);
    return;
  }
  await tabs.getByRole('button', { name: /^Waitlist / }).click();
  await expect(names(/^Waitlist \(/)).toContainText(waitlist);
  await tabs.getByRole('button', { name: /^Going / }).click();
}

/**
 * A write to `/api` as `player`, with the CSRF token from their cookie in `X-XSRF-TOKEN` (the SPA's own client does
 * the same). Returns the Playwright response.
 */
export async function apiWrite(player, method, path, body) {
  const cookie = (await player.context.cookies()).find((c) => c.name === 'XSRF-TOKEN');
  expect(cookie, 'the SPA has set the XSRF-TOKEN cookie').toBeTruthy();
  return player.page.request.fetch(`/api${path}`, {
    method,
    headers: { 'X-XSRF-TOKEN': decodeURIComponent(cookie.value) },
    data: body,
  });
}

/** The D-010 error envelope's `errorType` of a failed response, after checking the envelope's shape. */
export async function errorType(response) {
  const envelope = await response.json();
  expect(envelope.responseType).toBe('ERROR');
  expect(envelope.body.errorMessage).toBeTruthy();
  expect(envelope.body.correlationId).toBeTruthy();
  return envelope.body.errorType;
}

// One server per test, so no test sees the events another leaves in the shared database.
let serverCounter = 0;
export function server(name) {
  serverCounter += 1;
  const run = String(Date.now()).slice(-9);
  return guild(`6${run}${String(serverCounter).padStart(4, '0')}0000`, name);
}

/** A host and `count` guests who all see the server's events, because everyone is discoverable in it. */
export async function crowd(join, count) {
  const con = server('Con Hall');
  const host = await join('host', [con], { discoverable: [con.name] });
  const guests = [];
  for (let i = 1; i <= count; i += 1) {
    guests.push(await join(`guest${i}`, [con], { discoverable: [con.name] }));
  }
  return { con, host, guests };
}

/**
 * A freed spot is offered to the next person in line (D-014). For the M3 tests, which are not about the accept UI (offers.spec.mjs
 * covers that), this checks that `player` is offered the spot (`/spots`) and accepts it through the API.
 */
export async function acceptOffer(player, eventId) {
  const spots = await player.page.request.get(`/api/events/${eventId}/spots`);
  expect(spots.status()).toBe(200);
  expect((await spots.json()).body.myStatus).toBe('OFFERED');
  const accepted = await apiWrite(player, 'POST', `/events/${eventId}/rsvp/accept`);
  expect(accepted.status()).toBe(200);
  expect((await accepted.json()).body.status).toBe('CONFIRMED');
}

/** A full event: capacity 3 (the host and two guests), then two more guests on the waitlist, in that order. */
export async function fullEvent(join, extra = {}) {
  const { con, host, guests } = await crowd(join, 4);
  const title = `Full house ${host.user.id.slice(-6)}`;
  const id = await createEvent(host, {
    title,
    capacity: 3,
    audience: { guilds: [con.name] },
    ...extra,
  });
  const [a, b, c, d] = guests;
  await joinEvent(a, id, 'Joined');
  await joinEvent(b, id, 'Joined');
  await joinEvent(c, id, 'Waitlisted #1');
  await joinEvent(d, id, 'Waitlisted #2');
  return { host, a, b, c, d, id, title, con };
}
