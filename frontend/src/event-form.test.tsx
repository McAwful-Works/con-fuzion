import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { components } from './api/schema';
import { utcToZonedLocal } from './features/events/time';
import {
  envelope,
  errorEnvelope,
  fakeUpdates,
  guilds,
  jsonResponse,
  me,
  mockApi,
  onDesktop,
  renderApp,
  type RecordedCall,
  typeStart,
} from './test-utils';

type Schemas = components['schemas'];

const START = new Date(Date.now() + 30 * 86_400_000);
START.setUTCSeconds(0, 0);

const mine: Schemas['EventResponse'] = {
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  title: 'My panel',
  description: null,
  location: 'Hall B',
  locationHidden: false,
  locationVisibility: 'VIEWERS',
  tag: 'Karaoke night',
  host: { id: me.id, displayName: 'Con Goer', avatarUrl: me.avatarUrl },
  isHost: true,
  myStatus: 'CONFIRMED',
  status: 'PUBLISHED',
  hiddenReason: null,
  audience: [{ type: 'FRIENDS', label: null, guildId: null, circleId: null, userId: null }],
  capacity: 20,
  spotsLeft: 14,
  visibleBecause: null,
  signupOpensAt: null,
  // Not one of the presets: set through the old free-text field.
  confirmWindowMinutes: 45,
  startsAt: START.toISOString(),
  endsAt: null,
  timeZone: 'America/Chicago',
};

function signedIn(extra: (call: RecordedCall) => Response | undefined = () => undefined) {
  return mockApi((call) => {
    const custom = extra(call);
    if (custom) return custom;
    if (call.path === '/api/me') return envelope('ME', me);
    if (call.path === '/api/me/guilds') return envelope('GUILD_LIST', { guilds });
    if (call.path === '/api/circles') return envelope('CIRCLE_LIST', { circles: [] });
    if (call.path.startsWith('/api/events/')) return envelope('EVENT', mine);
    if (call.method === 'POST' && call.path === '/api/events') return envelope('EVENT', mine);
    return undefined;
  });
}

const field = (label: string) => screen.getByLabelText(label);
const fill = (label: string, value: string) =>
  fireEvent.change(field(label), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const chip = (name: string) => screen.getByRole('button', { name });
const preview = () => within(screen.getByRole('region', { name: 'Preview in Discover' }));

/** The new-meetup form, filled in far enough to be accepted. */
async function newMeetup() {
  renderApp('/events/new');
  await screen.findByLabelText('Title');
  fill('Title', 'Panel');
  fill('Location', 'Room 4');
  const soon = new Date(Date.now() + 10 * 86_400_000).toISOString();
  typeStart(utcToZonedLocal(soon, 'America/Chicago'));
  fireEvent.click(field('All my friends'));
}

async function sent(calls: RecordedCall[], method = 'POST') {
  await waitFor(() => expect(calls.some((c) => c.method === method)).toBe(true));
  return calls.find((c) => c.method === method)!.body as Schemas['EventRequest'];
}

// The desktop page. The phone's steps are in event-steps.test.tsx.
beforeEach(onDesktop);

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  delete (navigator as { serviceWorker?: unknown }).serviceWorker;
});

describe('the tag chips', () => {
  it('sends a preset, and none once it is tapped again', async () => {
    const calls = signedIn();
    await newMeetup();

    click('Food');
    click('Music');
    expect(chip('Music')).toHaveAttribute('aria-pressed', 'true');
    expect(chip('Food')).toHaveAttribute('aria-pressed', 'false');
    click('Music');
    expect(chip('Music')).toHaveAttribute('aria-pressed', 'false');
    click('Tabletop');
    click('Create meetup');

    expect((await sent(calls)).tag).toBe('Tabletop');
  });

  it('opens a text box for Other, without carrying a preset into it', async () => {
    const calls = signedIn();
    await newMeetup();
    expect(screen.queryByLabelText('Your tag')).toBeNull();

    click('Food');
    click('Other');
    expect(field('Your tag')).toHaveValue('');
    fill('Your tag', '  Karaoke ');
    expect(preview().getByText('Karaoke')).toBeInTheDocument();
    click('Create meetup');

    expect((await sent(calls)).tag).toBe('Karaoke');
  });

  it('opens an event with its own tag on Other, and drops the tag for a preset', async () => {
    const calls = signedIn();
    renderApp(`/events/${mine.id}/edit`);

    expect(await screen.findByLabelText('Your tag')).toHaveValue('Karaoke night');
    expect(chip('Other')).toHaveAttribute('aria-pressed', 'true');
    click('Panel');
    expect(screen.queryByLabelText('Your tag')).toBeNull();
    click('Save changes');

    expect((await sent(calls, 'PATCH')).tag).toBe('Panel');
  });
});

describe('the spots', () => {
  it('has no limit until the switch is on, then steps from 8', async () => {
    const calls = signedIn();
    await newMeetup();
    expect(screen.queryByLabelText('Capacity')).toBeNull();
    expect(preview().queryByText(/of \d+ left/)).toBeNull();

    fireEvent.click(field('Limit the spots'));
    expect(field('Capacity')).toHaveValue('8');
    click('More spots');
    click('Fewer spots');
    click('Fewer spots');
    expect(field('Capacity')).toHaveValue('7');
    // Off and on again returns to what was there.
    fireEvent.click(field('Limit the spots'));
    fireEvent.click(field('Limit the spots'));
    expect(field('Capacity')).toHaveValue('7');
    click('Create meetup');

    expect((await sent(calls)).capacity).toBe(7);
  });

  it('keeps the stepper between 2 and 10,000', async () => {
    signedIn();
    await newMeetup();
    fireEvent.click(field('Limit the spots'));

    fill('Capacity', '2');
    expect(chip('Fewer spots')).toHaveAttribute('aria-disabled', 'true');
    click('Fewer spots');
    expect(field('Capacity')).toHaveValue('2');
    fill('Capacity', '10000');
    expect(chip('More spots')).toHaveAttribute('aria-disabled', 'true');
    click('More spots');
    expect(field('Capacity')).toHaveValue('10000');
    fill('Capacity', '99999');
    click('Fewer spots');
    expect(field('Capacity')).toHaveValue('10000');
    // An emptied field steps back to the smallest.
    fill('Capacity', '');
    click('More spots');
    expect(field('Capacity')).toHaveValue('2');
  });

  it('refuses a limit with no number, in today’s words', async () => {
    const calls = signedIn();
    await newMeetup();
    fireEvent.click(field('Limit the spots'));
    fill('Capacity', '');
    click('Create meetup');

    expect(
      await screen.findByText('Capacity must be a whole number from 2 to 10000.'),
    ).toBeInTheDocument();
    expect(field('Capacity')).toHaveAttribute('aria-invalid', 'true');
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('removes an event’s limit when the switch is turned off', async () => {
    const calls = signedIn();
    renderApp(`/events/${mine.id}/edit`);
    expect(await screen.findByLabelText('Capacity')).toHaveValue('20');

    fireEvent.click(field('Limit the spots'));
    expect(screen.queryByLabelText('Capacity')).toBeNull();
    click('Save changes');

    expect((await sent(calls, 'PATCH')).capacity).toBeNull();
  });

  it('keeps an event’s own offer window as a choice', async () => {
    const calls = signedIn();
    renderApp(`/events/${mine.id}/edit`);

    expect(await screen.findByLabelText('Time to accept an offer')).toHaveValue('45');
    fill('Time to accept an offer', '60');
    expect(screen.getByRole('option', { name: '45 minutes' })).toBeInTheDocument();
    fill('Time to accept an offer', '45');
    click('Save changes');

    expect((await sent(calls, 'PATCH')).confirmWindowMinutes).toBe(45);
  });

  it('has an offer window only while the spots are limited, and keeps it meanwhile', async () => {
    const calls = signedIn();
    renderApp(`/events/${mine.id}/edit`);
    await screen.findByLabelText('Title');
    fill('Time to accept an offer', '120');

    fireEvent.click(field('Limit the spots'));
    expect(screen.queryByLabelText('Time to accept an offer')).toBeNull();
    fireEvent.click(field('Limit the spots'));
    expect(field('Time to accept an offer')).toHaveValue('120');
    fireEvent.click(field('Limit the spots'));
    click('Save changes');

    expect(await sent(calls, 'PATCH')).toMatchObject({ capacity: null, confirmWindowMinutes: 120 });
  });

  it('offers only windows from 10 minutes to 24 hours', async () => {
    signedIn();
    renderApp('/events/new');
    fireEvent.click(await screen.findByLabelText('Limit the spots'));
    const select = field('Time to accept an offer');

    const options = within(select).getAllByRole<HTMLOptionElement>('option');
    expect(options.map((o) => o.value)).toEqual([
      '10',
      '15',
      '30',
      '60',
      '120',
      '240',
      '720',
      '1440',
    ]);
  });
});

describe('the preview', () => {
  it('follows the form, and can’t be used to leave it', async () => {
    signedIn();
    renderApp('/events/new');
    await screen.findByLabelText('Title');
    expect(preview().getByText('Your meetup’s title')).toBeInTheDocument();
    expect(preview().getByText(/The time is an example/)).toBeInTheDocument();

    fill('Title', 'Board games');
    fill('Location', 'Table 4');
    typeStart('2030-07-01T18:00');
    click('Tabletop');

    expect(preview().getByRole('heading', { name: 'Board games' })).toBeInTheDocument();
    expect(preview().getByText('Table 4')).toBeInTheDocument();
    expect(preview().getByText('Tabletop')).toBeInTheDocument();
    expect(preview().getByText(/6:00.*CDT/)).toBeInTheDocument();
    expect(preview().queryByText(/The time is an example/)).toBeNull();
    expect(preview().getByRole('link').closest('[inert]')).not.toBeNull();

    fireEvent.click(field('Hide the location until people are confirmed'));
    expect(preview().queryByText('Table 4')).toBeNull();
    expect(preview().getByText('Location shared with confirmed attendees')).toBeInTheDocument();
  });

  it('names the chosen day, in the event’s zone, once there is one', async () => {
    // Saturday in Chicago, and already Sunday in UTC.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2030-06-01T17:00:00Z') });
    signedIn();
    renderApp('/events/new');
    await screen.findByLabelText('Title');
    const day = () => preview().queryByText(/day, \w{3} \d+$/);
    expect(day()).toBeNull();

    // A time alone isn't a day, and a day alone is.
    click('8:00 PM');
    expect(day()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /June 8, 2030,/ }));
    expect(day()).toHaveTextContent(/^Saturday, Jun 8$/);
    expect(day()!.closest('[inert]')).toBeNull();
    typeStart('2030-06-09T23:30');
    expect(day()).toHaveTextContent(/^Sunday, Jun 9$/);
    fill('Starts', '');
    expect(day()).toBeNull();
  });

  it('names a day picked before its time, over a card that says its time is an example', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2030-06-01T17:00:00Z') });
    signedIn();
    renderApp('/events/new');
    await screen.findByLabelText('Title');

    fireEvent.click(screen.getByRole('button', { name: /June 8, 2030,/ }));

    expect(preview().getByText('Saturday, Jun 8')).toBeInTheDocument();
    expect(preview().getByText(/The time is an example/)).toBeInTheDocument();
  });

  it('counts the host’s own spot, and on an edit the spots already taken', async () => {
    signedIn();
    const router = renderApp('/events/new');
    await screen.findByLabelText('Title');
    expect(preview().getByText('No limit')).toBeInTheDocument();
    fireEvent.click(field('Limit the spots'));
    expect(preview().getByText('7 of 8 left')).toBeInTheDocument();

    // Back to how it opened, so leaving doesn't ask. 6 of 20 are taken, so a limit of 10 leaves 4.
    fireEvent.click(field('Limit the spots'));
    await router.navigate(`/events/${mine.id}/edit`);
    await waitFor(() => expect(preview().getByText('14 of 20 left')).toBeInTheDocument());
    fill('Capacity', '10');
    expect(preview().getByText('4 of 10 left')).toBeInTheDocument();
  });

  it('says who it’s visible to', async () => {
    signedIn();
    renderApp('/events/new');
    const visible = within(await screen.findByRole('region', { name: 'Visible to' }));
    expect(visible.getByText(/Nobody can see this event yet/)).toBeInTheDocument();

    fireEvent.click(field('All my friends'));

    expect(visible.getByText(/visible to your friends\./)).toBeInTheDocument();
  });
});

describe('your own time', () => {
  it('shows it once the event’s zone reads differently', async () => {
    signedIn();
    renderApp('/events/new');
    await screen.findByLabelText('Title');
    typeStart('2030-07-01T18:00');
    // The new event starts in the viewer's own zone.
    expect(screen.queryByText(/^Your time: .*CDT/, { selector: 'span' })).toBeNull();

    const zone = field('Time zone');
    fireEvent.change(zone, { target: { value: 'new york' } });
    fireEvent.keyDown(zone, { key: 'Enter' });

    expect(
      within(screen.getByRole('region', { name: 'When' })).getByText(/^Your time: 5:00.*CDT/),
    ).toBeInTheDocument();
  });
});

describe('a server’s audience card', () => {
  it('swaps in the initial when the server icon fails to load', async () => {
    const iconUrl = 'https://cdn.discordapp.com/icons/1/gone.png';
    signedIn(({ path }) =>
      path === '/api/me/guilds'
        ? envelope('GUILD_LIST', { guilds: [{ ...guilds[2]!, iconUrl }] })
        : undefined,
    );
    renderApp('/events/new');

    const checkbox = await screen.findByRole('checkbox', { name: 'Cosplay Corner' });
    const card = checkbox.closest('label')!;
    const icon = card.querySelector('img')!;
    expect(icon).toHaveAttribute('src', iconUrl);

    fireEvent.error(icon);

    expect(card.querySelector('img')).toBeNull();
    const initial = within(card).getByText('C');
    expect(initial).toHaveAttribute('aria-hidden', 'true');
    expect(initial).toHaveClass('size-10', 'rounded-control', 'bg-tag', 'text-tag-ink');
  });
});

describe('opening the editor at who can see it', () => {
  it('focuses that section', async () => {
    signedIn();
    renderApp(`/events/${mine.id}/edit#audience`);

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Who can see this' })).toHaveFocus(),
    );
  });

  it('leaves the page at the top otherwise', async () => {
    signedIn();
    renderApp(`/events/${mine.id}/edit`);
    await screen.findByLabelText('Title');

    expect(document.body).toHaveFocus();
  });
});

describe('leaving the form', () => {
  const asks = () => screen.queryByRole('alertdialog', { name: 'Leave without saving?' });
  /** What a reload or a closed tab would do: true when the browser asks first. */
  const reloadAsks = () => !fireEvent(window, new Event('beforeunload', { cancelable: true }));

  /** The form, reached from People. */
  async function open(path: string) {
    signedIn(({ path: api }) =>
      api.startsWith('/api/plans') || api.startsWith('/api/events?')
        ? envelope('EVENT_LIST', { events: [], nextCursor: null })
        : undefined,
    );
    const router = renderApp('/people');
    await screen.findByRole('main');
    await act(() => router.navigate(path));
    await screen.findByLabelText('Title');
    return router;
  }
  const back = (router: ReturnType<typeof renderApp>) => act(() => router.navigate(-1));

  it.each(['/events/new', `/events/${mine.id}/edit`])(
    'asks nothing on %s until something has changed, or once it has changed back',
    async (path) => {
      const router = await open(path);
      const title = (field('Title') as HTMLInputElement).value;
      expect(reloadAsks()).toBe(false);

      fill('Title', 'Changed');
      expect(reloadAsks()).toBe(true);
      fill('Title', title);
      fireEvent.click(field('All my friends'));
      fireEvent.click(field('All my friends'));

      expect(reloadAsks()).toBe(false);
      await back(router);
      expect(asks()).toBeNull();
      expect(router.state.location.pathname).toBe('/people');
    },
  );

  it('asks on Back, and Stay keeps what was entered', async () => {
    const router = await open('/events/new');
    fill('Title', 'Panel');

    await back(router);
    expect(asks()).toBeInTheDocument();
    click('Stay');

    expect(asks()).toBeNull();
    expect(router.state.location.pathname).toBe('/events/new');
    expect(field('Title')).toHaveValue('Panel');
    // And asks again the next time.
    await back(router);
    expect(asks()).toBeInTheDocument();
  });

  it('asks before a notification tapped while the app is open takes the page away', async () => {
    // The service worker hands the tapped notification's address to the open window (public/push-sw.js).
    const worker = Object.assign(new EventTarget(), { ready: new Promise(() => {}) });
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: worker });
    try {
      const router = await open('/events/new');
      fill('Title', 'Panel');
      act(() => {
        worker.dispatchEvent(
          new MessageEvent('message', { data: { type: 'NOTIFICATION_CLICK', url: '/inbox' } }),
        );
      });

      expect(
        await screen.findByRole('alertdialog', { name: 'Leave without saving?' }),
      ).toBeVisible();
      click('Stay');
      expect(router.state.location.pathname).toBe('/events/new');
      expect(field('Title')).toHaveValue('Panel');
    } finally {
      delete (navigator as { serviceWorker?: unknown }).serviceWorker;
    }
  });

  it('asks before the update note’s Refresh reloads, and a save after Stay works', async () => {
    const updates = fakeUpdates();
    const reload = vi.fn();
    const router = await open(`/events/${mine.id}/edit`);
    vi.stubGlobal('location', { ...window.location, reload });
    fill('Title', 'Panel');
    const worker = updates.arrives();

    fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
    worker.becomes('activated');
    expect(asks()).toBeInTheDocument();
    click('Stay');

    expect(asks()).toBeNull();
    expect(reload).not.toHaveBeenCalled();
    expect(field('Title')).toHaveValue('Panel');
    expect(screen.getByText('A new version of Con-Fuzion is ready.')).toBeInTheDocument();
    // The browser still guards its own reload.
    expect(reloadAsks()).toBe(true);
    // The version has already been switched, and Refresh still works.
    click('Refresh');
    expect(asks()).toBeInTheDocument();
    click('Stay');
    click('Save changes');
    await waitFor(() => expect(router.state.location.pathname).toBe(`/events/${mine.id}`));
    expect(reload).not.toHaveBeenCalled();
    // Nothing to lose any more.
    click('Refresh');
    expect(reload).toHaveBeenCalledOnce();
  });

  it('reloads once Leave is the answer to Refresh, and the browser doesn’t ask again', async () => {
    const updates = fakeUpdates();
    await open('/events/new');
    const browserAsked: boolean[] = [];
    const reload = vi.fn(() => browserAsked.push(reloadAsks()));
    vi.stubGlobal('location', { ...window.location, reload });
    fill('Title', 'Panel');
    const worker = updates.arrives();

    fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
    worker.becomes('activated');
    click('Leave');

    expect(browserAsked).toEqual([false]);
  });

  it('stays when the dialog is closed with Escape', async () => {
    const router = await open('/events/new');
    fill('Title', 'Panel');
    await back(router);

    // What the browser does on Escape.
    act(() => (asks() as HTMLDialogElement).close());

    expect(asks()).toBeNull();
    await back(router);
    expect(asks()).toBeInTheDocument();
  });

  it('asks on a link, and Leave follows it', async () => {
    const router = await open('/events/new');
    fill('Title', 'Panel');

    fireEvent.click(screen.getAllByRole('link', { name: 'My plans' })[0]!);
    expect(asks()).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/events/new');
    click('Leave');

    await waitFor(() => expect(router.state.location.pathname).toBe('/plans'));
    expect(reloadAsks()).toBe(false);
  });

  it('counts a day picked without a time as a change', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2030-06-01T17:00:00Z') });
    const router = await open('/events/new');
    fireEvent.click(screen.getByRole('button', { name: /June 8, 2030,/ }));

    await back(router);

    expect(asks()).toBeInTheDocument();
  });

  it('doesn’t ask on a link to the page itself, which keeps the form', async () => {
    const router = await open('/events/new');
    fill('Title', 'Panel');

    await act(() => router.navigate('/events/new'));

    expect(asks()).toBeNull();
    expect(field('Title')).toHaveValue('Panel');
  });

  it.each([
    ['/events/new', 'Create meetup'],
    [`/events/${mine.id}/edit`, 'Save changes'],
  ])('doesn’t ask after a save on %s', async (path, save) => {
    const router = await open(path);
    fill('Title', 'Panel');
    fill('Location', 'Room 4');
    if (path === '/events/new') {
      const soon = new Date(Date.now() + 10 * 86_400_000).toISOString();
      typeStart(utcToZonedLocal(soon, 'America/Chicago'));
      fireEvent.click(field('All my friends'));
    }

    click(save);

    await waitFor(() => expect(router.state.location.pathname).toBe(`/events/${mine.id}`));
    expect(asks()).toBeNull();
    expect(reloadAsks()).toBe(false);
  });

  it('doesn’t wait for the lists once it’s saved, so nothing can ask meanwhile', async () => {
    const router = await open('/events/new');
    const answer = globalThis.fetch;
    let saved = false;
    vi.stubGlobal('fetch', (url: RequestInfo, init?: RequestInit) => {
      if (saved && String(url).includes('scope=attending')) return new Promise(() => {});
      saved ||= init?.method === 'POST';
      return answer(url, init);
    });
    fill('Title', 'Panel');
    fill('Location', 'Room 4');
    const soon = new Date(Date.now() + 10 * 86_400_000).toISOString();
    typeStart(utcToZonedLocal(soon, 'America/Chicago'));
    fireEvent.click(field('All my friends'));

    click('Create meetup');

    await waitFor(() => expect(router.state.location.pathname).toBe(`/events/${mine.id}`));
  });

  it('asks after a save that failed', async () => {
    const router = renderAppWithFailingSave();
    await screen.findByLabelText('Title');
    fill('Title', 'Panel');
    click('Save changes');
    await screen.findByText('Something went wrong. Try again.');

    await act(() => router.navigate('/people'));

    expect(asks()).toBeInTheDocument();
  });

  function renderAppWithFailingSave() {
    signedIn(({ method }) => (method === 'PATCH' ? jsonResponse(errorEnvelope, 500) : undefined));
    return renderApp(`/events/${mine.id}/edit`);
  }
});

describe('a refetch behind the form', () => {
  /** The Edit form, with every later read of the event answered by `status`. */
  async function openThenFail(status: number) {
    let failing = false;
    const calls = signedIn(({ method, path }) =>
      failing && method === 'GET' && path === `/api/events/${mine.id}`
        ? jsonResponse(errorEnvelope, status)
        : undefined,
    );
    renderApp(`/events/${mine.id}/edit`);
    await screen.findByLabelText('Title');
    failing = true;
    return calls;
  }

  /** Coming back to the tab, which refetches what the page shows. */
  async function comeBack(calls: RecordedCall[]) {
    const reads = () =>
      calls.filter((c) => c.method === 'GET' && c.path === `/api/events/${mine.id}`).length;
    const before = reads();
    fireEvent(window, new Event('visibilitychange'));
    await waitFor(() => expect(reads()).toBe(before + 1));
    // Lets the answer reach the page.
    await act(() => new Promise((done) => setTimeout(done, 20)));
  }

  it('keeps the form and what was typed when it fails, and still saves', async () => {
    const calls = await openThenFail(500);
    fill('Title', 'Renamed');

    await comeBack(calls);

    expect(field('Title')).toHaveValue('Renamed');
    expect(screen.queryByRole('alert')).toBeNull();
    click('Save changes');
    expect((await sent(calls, 'PATCH')).title).toBe('Renamed');
  });

  it.each([400, 404])('says the event isn’t there when it gets a %d', async (status) => {
    const calls = await openThenFail(status);
    fill('Title', 'Renamed');

    await comeBack(calls);

    expect(await screen.findByRole('heading', { name: 'Event not found' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Title')).toBeNull();
  });

  it.each([400, 404])('says the same when the first read gets a %d', async (status) => {
    signedIn(({ path }) =>
      path === `/api/events/${mine.id}` ? jsonResponse(errorEnvelope, status) : undefined,
    );
    renderApp(`/events/${mine.id}/edit`);

    expect(await screen.findByRole('heading', { name: 'Event not found' })).toBeInTheDocument();
  });

  it('shows the error when the event never loaded', async () => {
    let failing = true;
    signedIn(({ path }) =>
      failing && path === `/api/events/${mine.id}` ? jsonResponse(errorEnvelope, 500) : undefined,
    );
    renderApp(`/events/${mine.id}/edit`);
    await screen.findByText('Something went wrong. Try again.');

    failing = false;
    click('Try again');

    expect(await screen.findByLabelText('Title')).toHaveValue(mine.title);
  });
});

describe('going from one event’s form to another’s', () => {
  const other = { ...mine, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', title: 'My other panel' };

  /** My event's form, with the other one cached. Each form waits for its event to load again. */
  async function open(save?: () => Response) {
    const calls = signedIn((call) => {
      if (call.method === 'PATCH' && save) return save();
      return call.path === `/api/events/${other.id}` ? envelope('EVENT', other) : undefined;
    });
    const router = renderApp(`/events/${other.id}/edit`);
    expect(await screen.findByLabelText('Title')).toHaveValue(other.title);
    await act(() => router.navigate(`/events/${mine.id}/edit`));
    await waitFor(() => expect(field('Title')).toHaveValue(mine.title));
    return { calls, router };
  }

  it('shows and saves the second one’s values', async () => {
    const { calls, router } = await open();

    await act(() => router.navigate(`/events/${other.id}/edit`));

    expect(await screen.findByLabelText('Title')).toHaveValue(other.title);
    click('Save changes');
    expect((await sent(calls, 'PATCH')).title).toBe(other.title);
    expect(calls.find((c) => c.method === 'PATCH')!.path).toBe(`/api/events/${other.id}`);
  });

  it('leaves a failed save’s error behind', async () => {
    const { router } = await open(() => jsonResponse(errorEnvelope, 500));
    click('Save changes');
    await screen.findByText('Something went wrong. Try again.');

    await act(() => router.navigate(`/events/${other.id}/edit`));

    expect(await screen.findByLabelText('Title')).toHaveValue(other.title);
    expect(screen.queryByText('Something went wrong. Try again.')).toBeNull();
  });

  it('isn’t touched by the first one’s save when that answers later', async () => {
    const { calls, router } = await open();
    const answer = globalThis.fetch;
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    vi.stubGlobal('fetch', async (url: RequestInfo, init?: RequestInit) => {
      const response = await answer(url, init);
      if (init?.method === 'PATCH') await held;
      return response;
    });
    click('Save changes');
    await sent(calls, 'PATCH');
    await act(() => router.navigate(`/events/${other.id}/edit`));

    release();
    // Lets the answer reach the page.
    await act(() => new Promise((done) => setTimeout(done, 20)));

    expect(router.state.location.pathname).toBe(`/events/${other.id}/edit`);
    expect(field('Title')).toHaveValue(other.title);
  });
});

describe('a meetup that can’t be saved, on desktop', () => {
  // jsdom has no `scrollIntoView`.
  const into = vi.fn();
  beforeEach(() => {
    Element.prototype.scrollIntoView = into;
  });
  afterEach(() => {
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    into.mockClear();
  });

  it('takes the focus to the first field with an error, and brings its message into view', async () => {
    signedIn();
    renderApp('/events/new');
    await screen.findByLabelText('Title');

    click('Create meetup');

    expect(screen.getByText('There are 4 things to fix.')).toBeInTheDocument();
    expect(field('Title')).toHaveFocus();
    expect(into).toHaveBeenCalled();
    expect(into.mock.contexts.at(-1)).toHaveTextContent('Give your event a title.');

    fill('Title', 'Panel');
    click('Create meetup');
    expect(field('Location')).toHaveFocus();
  });

  it('goes on to the start time, then the audience', async () => {
    signedIn();
    renderApp('/events/new');
    await screen.findByLabelText('Title');
    fill('Title', 'Panel');
    fill('Location', 'Room 4');

    click('Create meetup');
    expect(screen.getByRole('group', { name: 'Start time' })).toHaveAccessibleDescription(
      'Choose when it starts.',
    );
    expect(screen.getByRole('button', { name: '10:00 AM' })).toHaveFocus();

    const soon = new Date(Date.now() + 10 * 86_400_000).toISOString();
    typeStart(utcToZonedLocal(soon, 'America/Chicago'));
    click('Create meetup');
    expect(field('All my friends')).toHaveFocus();
  });

  it('takes the focus when something that passed has failed by the time it’s sent', async () => {
    signedIn();
    renderApp('/events/new');
    await screen.findByLabelText('Title');
    fill('Title', 'Panel');
    fill('Location', 'Room 4');
    fireEvent.click(field('All my friends'));
    typeStart(utcToZonedLocal(new Date(Date.now() - 86_400_000).toISOString(), 'America/Chicago'));

    click('Create meetup');

    expect(field('Starts')).toHaveFocus();
  });
});
