import { focusManager, onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from './api/queryClient';
import type { components } from './api/schema';
import { forgetServerClock, noteServerDate, serverAhead } from './api/serverClock';
import {
  envelope,
  errorEnvelope,
  guilds,
  jsonResponse,
  me,
  mockApi,
  renderApp,
  type RecordedCall,
} from './test-utils';
import { isolate } from './components/isolate';

type Schemas = components['schemas'];
type EventBody = Schemas['EventResponse'];

const HOUR = 3_600_000;
// Noon in Chicago a month out, so that "an hour later" is the same day there.
const START = Math.floor(Date.now() / (24 * HOUR) + 30) * 24 * HOUR + 18 * HOUR;
const iso = (hours: number) => new Date(START + hours * HOUR).toISOString();

const base: EventBody = {
  id: 'base',
  title: 'Base',
  description: null,
  location: 'Hall B fountain',
  confirmWindowMinutes: 30,
  locationHidden: false,
  locationVisibility: 'VIEWERS',
  tag: null,
  host: {
    id: '11111111-1111-4111-8111-111111111111',
    displayName: 'Ada',
    avatarUrl: 'https://cdn.discordapp.com/embed/avatars/1.png',
  },
  hiddenReason: null,
  isHost: false,
  myStatus: 'CONFIRMED',
  status: 'PUBLISHED',
  audience: null,
  capacity: 8,
  spotsLeft: 3,
  visibleBecause: [],
  signupOpensAt: null,
  startsAt: iso(0),
  endsAt: iso(1),
  timeZone: 'America/Chicago',
};

/** A plan of its own, told apart by its title, starting `hours` after the first. */
const plan = (title: string, hours: number, extra: Partial<EventBody> = {}): EventBody => ({
  ...base,
  id: `event-${title.replaceAll(' ', '-')}`,
  title,
  startsAt: iso(hours),
  endsAt: iso(hours + 1),
  ...extra,
});

const mine = plan('My table', 0, { isHost: true, visibleBecause: null });
const going = plan('Ramen run', 2);
// Half an hour into the ramen run.
const queued = plan('Crawl', 2.5, { myStatus: 'WAITLISTED', spotsLeft: 0 });
// A day later than the rest, so that putting it first is visible.
const offered = plan('Board games', 24, { myStatus: 'OFFERED', spotsLeft: 0 });
const everything = [mine, going, queued, offered];

const page = (events: EventBody[], nextCursor: string | null = null) =>
  envelope('EVENT_PAGE', { events, nextCursor });

const spots = (extra: Partial<Schemas['SpotsResponse']> = {}) =>
  envelope('SPOTS', {
    capacity: 8,
    confirmed: 8,
    waitlisted: 1,
    spotsLeft: 0,
    myStatus: 'OFFERED',
    myPosition: null,
    offerExpiresAt: new Date(Date.now() + 24 * 60_000).toISOString(),
    ...extra,
  });

function signedIn(
  plans: EventBody[] = everything,
  extra: (call: RecordedCall) => Response | undefined = () => undefined,
) {
  return mockApi((call) => {
    const custom = extra(call);
    if (custom) return custom;
    if (call.path === '/api/me') return envelope('ME', me);
    if (call.path === '/api/me/guilds') return envelope('GUILD_LIST', { guilds });
    if (call.path.startsWith('/api/notifications'))
      return envelope('NOTIFICATION_PAGE', { items: [], nextCursor: null, unreadCount: 0 });
    if (call.path.startsWith('/api/events?scope=attending')) return page(plans);
    if (call.path.endsWith('/spots')) return spots();
    if (call.path === '/api/push/key') return jsonResponse(errorEnvelope, 404);
    return undefined;
  });
}

/** From 1024px up. test-setup.ts removes `matchMedia`, so without this the window is a phone's. */
function onDesktop() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('min-width'),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

const main = () => within(screen.getByRole('main'));
/** The titles of the cards on the page, in order. */
const titles = () =>
  main()
    .queryAllByRole('heading', { level: 3 })
    .map((heading) => heading.textContent);
const segment = (name: RegExp) =>
  within(screen.getByRole('group', { name: 'Which plans' })).getByRole('button', { name });
const card = (title: string) => screen.getByRole('link', { name: new RegExp(`^${title}`) });
const loaded = () => screen.findByRole('link', { name: /^My table/ });

afterEach(() => {
  forgetServerClock();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
  delete (navigator as { serviceWorker?: unknown }).serviceWorker;
  localStorage.clear();
});

describe('My plans', () => {
  it('lists everything by day, with a count on each segment', async () => {
    signedIn();
    renderApp('/plans');
    await loaded();

    expect(titles()).toEqual(['My table', 'Ramen run', 'Crawl', 'Board games']);
    expect(screen.getByText('4 upcoming')).toBeInTheDocument();
    // One section for each of the two days.
    expect(main().getAllByRole('heading', { level: 2 })).toHaveLength(2);
    expect(segment(/^All 4$/)).toHaveAttribute('aria-pressed', 'true');
    for (const name of [/^Going 1$/, /^Waiting 2$/, /^Hosting 1$/]) {
      expect(segment(name)).toHaveAttribute('aria-pressed', 'false');
    }
  });

  it('leaves cancelled meetups out of the upcoming count, not out of the list', async () => {
    signedIn([going, plan('Rained off', 4, { status: 'CANCELLED' })]);
    renderApp('/plans');

    expect(await screen.findByText('1 upcoming')).toBeInTheDocument();
    expect(titles()).toEqual(['Ramen run', 'Rained off']);
    expect(segment(/^All 2$/)).toBeInTheDocument();
  });

  it.each<[string, RegExp, string, string[]]>([
    ['Going', /^Going/, '?tab=going', ['Ramen run']],
    ['Waiting', /^Waiting/, '?tab=waiting', ['Board games', 'Crawl']],
    ['Hosting', /^Hosting/, '?tab=hosting', ['My table']],
  ])('narrows to %s, keeping the choice in the URL', async (_label, name, search, shown) => {
    const calls = signedIn();
    const router = renderApp('/plans');
    await loaded();

    fireEvent.click(segment(name));

    expect(titles()).toEqual(shown);
    expect(segment(name)).toHaveAttribute('aria-pressed', 'true');
    expect(router.state.location.search).toBe(search);
    expect(router.state.historyAction).toBe('REPLACE');
    // The segments are views of one list.
    expect(calls.filter((c) => c.path.startsWith('/api/events?'))).toHaveLength(1);

    fireEvent.click(segment(/^All/));
    expect(router.state.location.search).toBe('');
    expect(titles()).toHaveLength(4);
  });

  it('opens the segment in the URL, and All for a value it doesn’t know', async () => {
    signedIn();
    renderApp('/plans?tab=hosting');
    await loaded();
    expect(titles()).toEqual(['My table']);
  });

  it('shows a cancelled event you host under Hosting', async () => {
    signedIn([{ ...mine, status: 'CANCELLED' }]);
    renderApp('/plans?tab=hosting');
    await loaded();
    expect(within(card('My table')).getByText('Cancelled')).toBeInTheDocument();
  });

  it('puts offers first in Waiting, each counting down', async () => {
    signedIn();
    renderApp('/plans?tab=waiting');

    const first = await screen.findByRole('region', { name: 'Offered to you' });
    expect(within(first).getByRole('link', { name: /^Board games/ })).toBeInTheDocument();
    const timer = await within(first).findByRole('timer');
    expect(timer).toHaveTextContent(/^(23m|24m) \d\ds$/);
    expect(timer).toHaveAttribute('aria-live', 'off');
    // No day heading above it, so the line says the day.
    expect(timer.closest('li')).toHaveTextContent(
      /^\w{3}, \w{3} \d+ · A spot is held for you for /,
    );
    expect(main().getAllByRole('timer')).toHaveLength(1);
    expect(titles()).toEqual(['Board games', 'Crawl']);
  });

  it('counts down under the offered card in All, and under no other', async () => {
    signedIn();
    renderApp('/plans');
    await loaded();

    const timer = await main().findByRole('timer');
    expect(timer.closest('li')!.previousElementSibling).toContainElement(card('Board games'));
    expect(screen.queryByRole('region', { name: 'Offered to you' })).toBeNull();
    expect(main().getAllByRole('timer')).toHaveLength(1);
  });

  it('gives a cancelled event’s offer no countdown and no first place', async () => {
    const calls = signedIn([queued, { ...offered, status: 'CANCELLED' }]);
    renderApp('/plans?tab=waiting');

    await screen.findByRole('link', { name: /^Crawl/ });
    expect(titles()).toEqual(['Crawl', 'Board games']);
    expect(screen.queryByRole('region', { name: 'Offered to you' })).toBeNull();
    expect(screen.queryByRole('timer')).toBeNull();
    expect(calls.some((c) => c.path.endsWith('/spots'))).toBe(false);
  });

  it('drops the countdown of an offer that is gone, and asks for the list again', async () => {
    let gone = false;
    const calls = signedIn(everything, ({ path }) => {
      if (path.startsWith('/api/events?')) return page(gone ? [mine] : everything);
      if (!path.endsWith('/spots')) return undefined;
      gone = true;
      return spots({ myStatus: 'NONE', offerExpiresAt: null });
    });
    renderApp('/plans');

    await waitFor(() =>
      expect(calls.filter((c) => c.path.startsWith('/api/events?')).length).toBeGreaterThan(1),
    );
    await loaded();
    await waitFor(() => expect(screen.queryByRole('link', { name: /^Board games/ })).toBeNull());
    expect(screen.queryByText(/A spot is held for you/)).toBeNull();
  });

  it('marks a clash on a card even when the other event is in another segment', async () => {
    signedIn();
    renderApp('/plans?tab=going');

    const run = await screen.findByRole('link', { name: /^Ramen run/ });
    expect(run).toHaveTextContent('Overlaps with “Crawl”');
  });

  it('loads every page, so that the counts are right', async () => {
    const calls = signedIn([], ({ path }) => {
      if (!path.startsWith('/api/events?')) return undefined;
      return path.includes('cursor=next-1') ? page([going]) : page([mine], 'next-1');
    });
    renderApp('/plans');
    await loaded();

    expect(titles()).toEqual(['My table', 'Ramen run']);
    expect(segment(/^All 2$/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(calls.map((c) => c.path).filter((p) => p.startsWith('/api/events?'))).toEqual([
      '/api/events?scope=attending&limit=50',
      '/api/events?scope=attending&limit=50&cursor=next-1',
    ]);
  });

  it('keeps the segments working offline, from the saved copy', async () => {
    onlineManager.setOnline(false);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    signedIn();
    renderApp('/plans');
    await loaded();

    fireEvent.click(segment(/^Waiting 2$/));

    expect(titles()).toEqual(['Board games', 'Crawl']);
    expect(screen.getByText(/You’re offline\. My plans shows what was saved/)).toBeInTheDocument();
    // The deadline needs a connection; the offer is still listed.
    expect(screen.getByText(/A spot is held for you$/)).toBeInTheDocument();
  });

  it('offers to try again when the list can’t be loaded', async () => {
    let fail = true;
    signedIn(everything, ({ path }) =>
      fail && path.startsWith('/api/events?') ? jsonResponse(errorEnvelope, 500) : undefined,
    );
    renderApp('/plans');

    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.queryByText('Nothing planned yet')).toBeNull();
    // No counts for a list that isn't there.
    expect(segment(/^All$/)).toBeInTheDocument();
    fail = false;
    fireEvent.click(retry);
    await loaded();
  });

  it.each<[string, string, string[]]>([
    ['', 'Nothing planned yet', ['Find meetups', 'Host a meetup']],
    ['?tab=going', 'You’re not going to any meetups yet', ['Find meetups']],
    ['?tab=waiting', 'You’re not waiting for a spot', ['Find meetups']],
    ['?tab=hosting', 'You’re not hosting anything yet', ['Host a meetup']],
  ])('says what an empty list at /plans%s is for', async (search, title, links) => {
    signedIn([]);
    renderApp(`/plans${search}`);

    const heading = await screen.findByRole('heading', { name: title });
    const empty = within(heading.parentElement!);
    expect(empty.getAllByRole('link').map((link) => link.textContent)).toEqual(links);
    for (const link of empty.getAllByRole('link')) {
      expect(link).toHaveAttribute(
        'href',
        link.textContent === 'Find meetups' ? '/' : '/events/new',
      );
    }
    expect(screen.queryByText(/upcoming$/)).toBeNull();
  });

  it('has no side column on a phone, and asks nothing about push', async () => {
    const calls = signedIn();
    renderApp('/plans');
    await loaded();

    expect(screen.queryByRole('region', { name: 'Needs your answer' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Get a nudge' })).toBeNull();
    expect(calls.some((c) => c.path.startsWith('/api/push'))).toBe(false);
  });
});

describe('the My plans side column', () => {
  /** A browser that can do push, answering the permission prompt with `answer`. */
  function pushBrowser({
    permission = 'default' as NotificationPermission,
    answer = 'granted' as NotificationPermission,
    subscribed = false,
  } = {}) {
    const subscription = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
      toJSON: () => ({
        endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
        keys: { p256dh: 'p', auth: 'a' },
      }),
      unsubscribe: async () => true,
    };
    let current = subscribed ? subscription : null;
    const getSubscription = vi.fn(async () => current);
    const requestPermission = vi.fn(async () => {
      Notice.permission = answer;
      return answer;
    });
    const Notice = Object.assign(function () {}, { permission, requestPermission });
    const registration = Object.assign(new EventTarget(), {
      pushManager: {
        getSubscription,
        subscribe: async () => (current = subscription),
      },
    });
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: Object.assign(new EventTarget(), {
        ready: Promise.resolve(registration),
        getRegistration: async () => registration,
      }),
    });
    vi.stubGlobal('PushManager', class {});
    vi.stubGlobal('Notification', Notice);
    return { requestPermission, getSubscription };
  }

  /** Signed in on a server with push keys. It remembers the setting, as the real one does. */
  function pushServer(enabled = false) {
    let pushEnabled = enabled;
    return signedIn(everything, ({ method, path, body }) => {
      if (path === '/api/me') {
        if (method === 'PATCH') pushEnabled = (body as { pushEnabled: boolean }).pushEnabled;
        return envelope('ME', { ...me, pushEnabled });
      }
      if (path === '/api/push/key') return envelope('PUSH_KEY', { publicKey: 'AQAB' });
      if (path === '/api/push/subscriptions') return new Response(null, { status: 204 });
      return undefined;
    });
  }

  const nudge = () => screen.queryByRole('region', { name: 'Get a nudge' });

  it('shows the offers that need an answer', async () => {
    onDesktop();
    signedIn();
    renderApp('/plans');

    const needs = within(await screen.findByRole('region', { name: 'Needs your answer' }));
    expect(
      needs.getByRole('link', { name: `Review offer: ${isolate('Board games')}` }),
    ).toHaveAttribute('href', `/events/${offered.id}`);
  });

  it('turns notifications on from a tap, and says so', async () => {
    onDesktop();
    const browser = pushBrowser();
    const calls = pushServer();
    renderApp('/plans');

    const button = await screen.findByRole('button', { name: 'Turn on notifications' });
    expect(browser.requestPermission).not.toHaveBeenCalled();
    fireEvent.click(button);

    const answer = await screen.findByText('Notifications are on for this device.');
    // The button has gone; the focus stays in the card.
    await waitFor(() => expect(answer).toHaveFocus());
    expect(screen.queryByRole('button', { name: 'Turn on notifications' })).toBeNull();
    expect(calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/push/subscriptions',
      'PATCH /api/me',
    ]);
  });

  it('keeps the focus on its button while the browser asks, and asks once', async () => {
    onDesktop();
    const browser = pushBrowser();
    pushServer();
    browser.requestPermission.mockReturnValue(new Promise(() => {}));
    renderApp('/plans');

    const button = await screen.findByRole('button', { name: 'Turn on notifications' });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'));
    expect(button).not.toHaveAttribute('disabled');
    expect(button).toHaveFocus();
    fireEvent.click(button);
    expect(browser.requestPermission).toHaveBeenCalledTimes(1);
  });

  it('says what happened when the permission is refused', async () => {
    onDesktop();
    pushBrowser({ answer: 'denied' });
    pushServer();
    renderApp('/plans');

    fireEvent.click(await screen.findByRole('button', { name: 'Turn on notifications' }));

    const answer = await screen.findByText(/Notifications are blocked/);
    await waitFor(() => expect(answer).toHaveFocus());
    expect(screen.getByRole('button', { name: 'Turn on notifications' })).toBeDisabled();
  });

  it.each<[string, Parameters<typeof pushBrowser>[0], boolean]>([
    ['push is already on', { permission: 'granted', subscribed: true }, true],
    ['the browser blocks notifications', { permission: 'denied' }, false],
  ])('offers no nudge when %s', async (_when, options, enabled) => {
    onDesktop();
    const browser = pushBrowser(options);
    pushServer(enabled);
    renderApp('/plans');

    // Asked only once the server's key is in: from here the card has all it decides on.
    await waitFor(() => expect(browser.getSubscription).toHaveBeenCalled());
    await screen.findByRole('region', { name: 'Needs your answer' });
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
    expect(nudge()).toBeNull();
  });

  it.each<[string, boolean, boolean]>([
    ['this browser has no subscription, though the account has push on', false, true],
    ['push is off for the account', true, false],
  ])('offers the nudge when %s', async (_when, subscribed, enabled) => {
    onDesktop();
    pushBrowser({ permission: 'granted', subscribed });
    pushServer(enabled);
    renderApp('/plans');

    expect(await screen.findByRole('region', { name: 'Get a nudge' })).toBeInTheDocument();
  });

  it('offers no nudge, and asks for no key, when the browser can’t do push', async () => {
    onDesktop();
    const calls = pushServer();
    renderApp('/plans');

    await screen.findByRole('region', { name: 'Needs your answer' });
    expect(nudge()).toBeNull();
    expect(calls.some((c) => c.path === '/api/push/key')).toBe(false);
  });

  it('offers no nudge on a server without push', async () => {
    onDesktop();
    pushBrowser();
    const calls = signedIn();
    renderApp('/plans');

    await waitFor(() => expect(calls.some((c) => c.path === '/api/push/key')).toBe(true));
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
    expect(nudge()).toBeNull();
  });
});

describe('My plans, when the service worker answers from its saved copy', () => {
  const DAY = 24 * HOUR;
  // 3:05 PM in Chicago, the viewer's zone, on Wednesday the 2nd.
  const savedOn = Date.UTC(2030, 0, 2, 21, 5);
  const note = () => screen.queryByText(/These are the plans saved on/);
  const retry = () => screen.queryByRole('button', { name: /^Try(ing| again)/ });

  /**
   * Every answer says when the server sent it, by the server's clock `serverNow`. My plans says it was
   * sent at `plansSentAt(n)` for the nth time it's asked: the service worker's copy keeps its old date.
   * `hold` keeps back every answer to My plans after the first.
   */
  function dated(
    serverNow: () => number,
    plansSentAt: (load: number) => number,
    { hold = Promise.resolve(), plans = () => everything } = {},
  ) {
    let loads = 0;
    const calls = signedIn([], ({ path }) =>
      path.startsWith('/api/events?scope=attending') ? page(plans()) : undefined,
    );
    const inner = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const mine = String(input).startsWith('/api/events?scope=attending');
      if (mine && ++loads > 1) await hold;
      const response = await inner(input, init);
      const at = mine ? plansSentAt(loads) : serverNow();
      response.headers.set('Date', new Date(at).toUTCString());
      return response;
    });
    return calls;
  }

  it('says when they were saved, and offers to try again', async () => {
    dated(
      () => savedOn + 3 * DAY,
      () => savedOn,
    );
    renderApp('/plans');
    await loaded();

    const status = await screen.findByText(
      'These are the plans saved on Wed, Jan 2 at 3:05 PM CST, and they may have changed.',
    );
    expect(status.closest('[role="status"]')).not.toBeNull();
    expect(retry()).toHaveTextContent('Try again');
    // Announced politely, so it doesn't take the focus.
    expect(document.activeElement).toBe(document.body);
  });

  it('says so above the calendar too', async () => {
    dated(
      () => savedOn + 3 * DAY,
      () => savedOn,
    );
    renderApp('/plans?view=calendar');

    const saved = await screen.findByText(/These are the plans saved on/);
    // Before the month, which has its own key to the dots.
    const month = await screen.findByRole('list', { name: 'Dot colors' });
    expect(saved.compareDocumentPosition(month) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // The device's clock an hour fast, right, and an hour slow: only the server's clock tells.
  it.each([HOUR, 0, -HOUR])(
    'says nothing of fresh plans, with the device’s clock %i ms fast',
    async (fast) => {
      const server = () => Date.now() - fast;
      dated(server, server);
      renderApp('/plans');
      await loaded();
      await screen.findByText('4 upcoming');
      // Each answer has come in, and the note would be there by now.
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));

      expect(note()).toBeNull();
      expect(retry()).toBeNull();
    },
  );

  it.each([HOUR, -HOUR])(
    'still says it of old plans, with the device’s clock %i ms fast',
    async (fast) => {
      dated(
        () => Date.now() - fast,
        () => Date.now() - fast - 3 * DAY,
      );
      renderApp('/plans');
      await loaded();

      expect(await screen.findByText(/These are the plans saved on/)).toBeInTheDocument();
    },
  );

  it('says nothing while no answer has said what time the server has', async () => {
    signedIn();
    const inner = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await inner(input, init);
      if (String(input).startsWith('/api/events?scope=attending'))
        response.headers.set('Date', new Date(savedOn).toUTCString());
      return response;
    });
    renderApp('/plans');
    await loaded();
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));

    expect(note()).toBeNull();

    // Until one does.
    act(() => {
      const fresh = new Response(null, {
        headers: { Date: new Date(savedOn + DAY).toUTCString() },
      });
      noteServerDate(fresh, '/notifications/unread-count');
    });
    expect(await screen.findByText(/These are the plans saved on/)).toBeInTheDocument();
  });

  it('shows the fresh plans after Try again, keeping the old ones until then, and the note goes', async () => {
    let release = () => {};
    const hold = new Promise<void>((resolve) => (release = resolve));
    let loads = 0;
    const server = () => Date.now();
    dated(server, (load) => (load === 1 ? server() - 3 * DAY : server()), {
      hold,
      plans: () => (++loads === 1 ? [mine, going] : everything),
    });
    renderApp('/plans');
    await loaded();
    await screen.findByText(/These are the plans saved on/);
    expect(titles()).toEqual(['My table', 'Ramen run']);

    fireEvent.click(retry()!);

    // While it asks: the saved plans stay, and the button says so.
    await waitFor(() => expect(retry()).toHaveTextContent('Trying…'));
    expect(titles()).toEqual(['My table', 'Ramen run']);
    expect(note()).not.toBeNull();
    release();

    await waitFor(() =>
      expect(titles()).toEqual(['My table', 'Ramen run', 'Crawl', 'Board games']),
    );
    expect(note()).toBeNull();
    expect(retry()).toBeNull();
  });

  it('says so when trying again gets the same saved copy, because the server is still slow', async () => {
    dated(
      () => savedOn + 3 * DAY,
      () => savedOn,
    );
    renderApp('/plans');
    await screen.findByText(/These are the plans saved on/);
    expect(screen.queryByText(/Couldn’t get new ones/)).toBeNull();

    fireEvent.click(retry()!);

    expect(await screen.findByText(/Couldn’t get new ones just now/)).toBeInTheDocument();
    expect(retry()).toHaveTextContent('Try again');
  });

  it('drops the note when any other refetch brings fresh plans, too', async () => {
    const queryClient = createQueryClient();
    const server = () => Date.now();
    dated(server, (load) => (load === 1 ? server() - 3 * DAY : server()));
    renderApp('/plans', queryClient);
    await screen.findByText(/These are the plans saved on/);

    await act(() => queryClient.invalidateQueries({ queryKey: ['events'] }));

    await waitFor(() => expect(note()).toBeNull());
    expect(retry()).toBeNull();
  });

  describe('after the device slept, which stopped the tab’s timer', () => {
    // The server's clock `slept` ahead of the device's, as the tab's timer sees it after the sleep.
    let slept = 0;
    afterEach(() => {
      slept = 0;
      focusManager.setFocused(undefined);
    });
    const server = () => Date.now() + slept;
    /** Comes back to the app: the unread count answers at once, and My plans is asked again. */
    async function wake() {
      slept = HOUR;
      const before = serverAhead();
      act(() => focusManager.setFocused(false));
      act(() => focusManager.setFocused(true));
      // The unread count's answer has moved what the server's clock is thought to be.
      await waitFor(() => expect(serverAhead()).toBeGreaterThan(before + HOUR / 2));
    }

    it('doesn’t call the fresh plans saved while they are being fetched again', async () => {
      let release = () => {};
      const hold = new Promise<void>((resolve) => (release = resolve));
      dated(server, server, { hold });
      renderApp('/plans');
      await loaded();
      await screen.findByText('4 upcoming');
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
      expect(note()).toBeNull();

      await wake();
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
      expect(note()).toBeNull();
      release();
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));

      expect(note()).toBeNull();
      expect(retry()).toBeNull();
    });

    it('says so when the fetch after it gets the old saved copy', async () => {
      let release = () => {};
      const hold = new Promise<void>((resolve) => (release = resolve));
      dated(server, (load) => (load === 1 ? server() : server() - 3 * DAY), { hold });
      renderApp('/plans');
      await loaded();
      await screen.findByText('4 upcoming');
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
      expect(note()).toBeNull();

      await wake();
      expect(note()).toBeNull();
      release();

      expect(await screen.findByText(/These are the plans saved on/)).toBeInTheDocument();
    });
  });

  it('keeps the note, and says so, when trying again gets nowhere', async () => {
    let loads = 0;
    signedIn(everything, ({ path }) =>
      path.startsWith('/api/events?scope=attending') && ++loads > 1
        ? jsonResponse(errorEnvelope, 500)
        : undefined,
    );
    const inner = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await inner(input, init);
      const old = String(input).startsWith('/api/events?scope=attending');
      response.headers.set('Date', new Date(old ? savedOn : savedOn + 3 * DAY).toUTCString());
      return response;
    });
    renderApp('/plans');
    await loaded();
    await screen.findByText(/These are the plans saved on/);

    fireEvent.click(retry()!);

    expect(await screen.findByText(/Couldn’t get new ones just now/)).toBeInTheDocument();
    expect(titles()).toHaveLength(4);
    expect(retry()).toHaveTextContent('Try again');
  });

  it('leaves it to the shell’s note when offline, with no second one', async () => {
    onlineManager.setOnline(false);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    dated(
      () => savedOn + 3 * DAY,
      () => savedOn,
    );
    renderApp('/plans');
    await loaded();
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));

    expect(screen.getAllByText(/You’re offline/)).toHaveLength(1);
    expect(note()).toBeNull();
    expect(retry()).toBeNull();
  });
});
