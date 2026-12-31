import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { components } from './api/schema';
import { formatUnread } from './api/notifications';
import { createQueryClient } from './api/queryClient';
import { describeNotification } from './features/notifications/describe';
import { formatDeadline } from './features/rsvp/signup';
import {
  envelope,
  errorEnvelope,
  jsonResponse,
  me,
  mockApi,
  renderApp,
  setConnection,
} from './test-utils';
import type { RecordedCall } from './test-utils';
import { isolate } from './components/isolate';

type Schemas = components['schemas'];
type Notification = Schemas['NotificationResponse'];
type Event = Schemas['EventResponse'];

/** Renders the inbox and says when a query it asks for besides itself has been answered. */
function renderInbox() {
  const client = createQueryClient();
  const router = renderApp('/inbox', client);
  const answered = async (key: string[], status: 'success' | 'error') => {
    await waitFor(() => expect(client.getQueryState(key)?.status).toBe(status));
    // React Query tells the components on the next tick.
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  };
  return { router, answered };
}
const PLANS = ['events', 'list', 'plans'];
const FRIENDS = ['social', 'friends'];

const EVENT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const now = Date.now();

function note(id: number, over: Partial<Notification> = {}): Notification {
  return {
    id,
    type: 'EVENT_CANCELLED',
    eventId: EVENT_ID,
    read: false,
    createdAt: new Date(now - id * 60_000).toISOString(),
    payload: { eventTitle: 'Cosplay photo walk' },
    ...over,
  };
}

function page(items: Notification[], unreadCount: number, nextCursor: string | null = null) {
  return envelope('NOTIFICATION_PAGE', { items, nextCursor, unreadCount });
}

function signedIn(handler: (call: RecordedCall) => Response | undefined) {
  return mockApi((call) => {
    const custom = handler(call);
    if (custom) return custom;
    if (call.path === '/api/me') return envelope('ME', me);
    return undefined;
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
});

/** The sidebar's link: the tab bar has the same one, and jsdom shows both. */
async function findInboxLink(name: string) {
  const [sidebar] = await screen.findAllByRole('navigation', { name: 'Main' });
  return within(sidebar!).findByRole('link', { name });
}

describe('describeNotification', () => {
  it('writes each type from its payload alone', () => {
    const at = (n: Notification) => describeNotification(n, now, true);
    const soon = new Date(now + 600_000).toISOString();
    const past = new Date(now - 600_000).toISOString();
    expect(
      at(note(1, { type: 'SPOT_OFFERED', payload: { eventTitle: 'Walk', offerExpiresAt: soon } })),
    ).toMatch(/offered a spot in “\u2068Walk\u2069”\. Accept before/);
    expect(
      at(note(1, { type: 'SPOT_OFFERED', payload: { eventTitle: 'Walk', offerExpiresAt: past } })),
    ).toMatch(/The deadline was/);
    expect(at(note(2, { type: 'SPOT_CONFIRMED', payload: { eventTitle: 'Walk' } }))).toBe(
      `You’re confirmed for “${isolate('Walk')}”.`,
    );
    expect(
      at(
        note(3, {
          type: 'EVENT_CHANGED',
          payload: { eventTitle: 'Walk', changes: ['START', 'LOCATION'], startsAt: soon },
        }),
      ),
    ).toMatch(/“\u2068Walk\u2069” changed: the start time and the location\. It now starts /);
    expect(at(note(4, { payload: { eventTitle: 'Walk' } }))).toBe(
      `“${isolate('Walk')}” was cancelled.`,
    );
    expect(
      at(note(5, { type: 'EVENT_REMINDER', payload: { eventTitle: 'Walk', startsAt: soon } })),
    ).toMatch(/“\u2068Walk\u2069” starts soon, /);
    expect(
      at(note(6, { type: 'FRIEND_ACCEPTED', eventId: null, payload: { friendId: 'x' } })),
    ).toBe('A friend invite you sent was accepted.');
    expect(at(note(7, { type: 'RSVP_REMOVED', payload: { eventTitle: 'Walk' } }))).toBe(
      `You’re no longer on the list for “${isolate('Walk')}”.`,
    );
  });

  it('names the friend who accepted, when given the name', () => {
    const accepted = note(1, {
      type: 'FRIEND_ACCEPTED',
      eventId: null,
      payload: { friendId: 'x' },
    });
    expect(describeNotification(accepted, now, false, 'Ivy')).toBe(
      `${isolate('Ivy')} accepted your friend invite.`,
    );
  });

  it('drops the deadline from an offer that was answered or lost before it', () => {
    const offer = (minutes: number) =>
      note(1, {
        type: 'SPOT_OFFERED',
        payload: {
          eventTitle: 'Walk',
          offerExpiresAt: new Date(now + minutes * 60_000).toISOString(),
        },
      });
    expect(describeNotification(offer(10), now, false)).toBe(
      `You were offered a spot in “${isolate('Walk')}”.`,
    );
    expect(describeNotification(offer(-10), now, false)).toMatch(
      /“\u2068Walk\u2069”\. The deadline was /,
    );
  });

  // Three zones, so at least two aren’t the one the tests run in.
  const startsAt = '2026-11-30T20:00:00Z';
  const words = (type: 'EVENT_CHANGED' | 'EVENT_REMINDER', timeZone?: string) =>
    describeNotification(
      note(1, { type, payload: { eventTitle: 'Walk', startsAt, timeZone, changes: ['START'] } }),
      now,
      false,
    );
  /** What `formatDeadline` says: the same start in the zone the tests run in. */
  const here = formatDeadline(startsAt);

  it.each([
    ['UTC', 'Mon, Nov 30, 8:00 PM UTC'],
    ['America/Chicago', 'Mon, Nov 30, 2:00 PM CST'],
    ['Asia/Tokyo', 'Tue, Dec 1, 5:00 AM GMT+9'],
  ])('gives a changed or reminded start in the event’s zone, %s', (zone, start) => {
    expect(words('EVENT_CHANGED', zone)).toBe(
      `“${isolate('Walk')}” changed: the start time. It now starts ${start}.`,
    );
    expect(words('EVENT_REMINDER', zone)).toBe(`“${isolate('Walk')}” starts soon, ${start}.`);
  });

  it.each([undefined, '', 'Not/AZone', '+05:30'])(
    'gives it in the device’s zone when the zone is %s',
    (zone) => {
      expect(words('EVENT_CHANGED', zone)).toContain(`It now starts ${here}.`);
      expect(words('EVENT_REMINDER', zone)).toContain(`starts soon, ${here}.`);
    },
  );

  it('keeps an offer’s deadline in the device’s zone, even with a zone beside it', () => {
    const payload = { eventTitle: 'Walk', offerExpiresAt: startsAt, timeZone: 'Asia/Tokyo' };
    const offer = note(1, { type: 'SPOT_OFFERED', payload });
    const at = Date.parse(startsAt);
    expect(describeNotification(offer, at - 1, true)).toContain(`Accept before ${here}.`);
    expect(describeNotification(offer, at, false)).toContain(`The deadline was ${here}.`);
  });

  it('shows 100 unread as 99+', () => {
    expect(formatUnread(7)).toBe('7');
    expect(formatUnread(99)).toBe('99');
    expect(formatUnread(100)).toBe('99+');
  });
});

describe('the unread badge', () => {
  it('shows the count from unreadCount in the navigation, and 99+ at the cap', async () => {
    let unread = 3;
    const calls = signedIn((call) =>
      call.path.startsWith('/api/notifications') ? page([], unread) : undefined,
    );
    renderApp('/inbox');

    const link = await findInboxLink('Inbox, 3 unread');
    expect(link).toHaveAttribute('href', '/inbox');
    expect(calls.some((c) => c.path === '/api/notifications?limit=1')).toBe(true);

    unread = 100;
    // Coming back to the tab checks again, whatever the timer says.
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    expect(await findInboxLink('Inbox, 99+ unread')).toBeVisible();
  });

  it('clears after the inbox is read, even when its first count was still loading', async () => {
    // A fresh page starts the badge's count and the inbox together. Here the count is read before
    // the inbox is marked read but arrives after it, so the badge has to fetch again, not keep it.
    let releaseFirstCount = () => {};
    let read = false;
    let counts = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        if (path === '/api/me') return envelope('ME', me);
        if (init?.method === 'POST' && path === '/api/notifications/read') {
          await waitFor(() => expect(counts).toBe(1));
          read = true;
          return new Response(null, { status: 204 });
        }
        if (path === '/api/notifications?limit=1') {
          counts += 1;
          if (counts > 1) return page([], read ? 0 : 1);
          await new Promise<void>((resolve) => {
            releaseFirstCount = resolve;
          });
          return page([], 1);
        }
        if (path.startsWith('/api/notifications')) return page([note(12)], 1);
        throw new Error(`Unmocked request: ${init?.method ?? 'GET'} ${path}`);
      }),
    );
    renderApp('/inbox');

    await waitFor(() => expect(counts).toBe(2));
    releaseFirstCount();
    expect(await findInboxLink('Inbox')).toBeVisible();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByRole('link', { name: 'Inbox, 1 unread' })).toBeNull();
  });

  it('has no badge when everything is read', async () => {
    signedIn((call) => (call.path.startsWith('/api/notifications') ? page([], 0) : undefined));
    renderApp('/inbox');
    expect(await findInboxLink('Inbox')).toBeVisible();
  });
});

describe('the inbox', () => {
  it('lists newest first and marks everything read up to the newest ID on screen', async () => {
    const items = [note(12), note(11, { read: true, type: 'SPOT_CONFIRMED' }), note(9)];
    const calls = signedIn((call) => {
      if (call.method === 'POST' && call.path === '/api/notifications/read')
        return new Response(null, { status: 204 });
      if (call.path.startsWith('/api/notifications')) return page(items, 2);
      return undefined;
    });

    renderApp('/inbox');

    expect(await screen.findByRole('heading', { level: 1, name: 'Inbox' })).toBeVisible();
    const entries = await screen.findAllByRole('listitem');
    expect(entries).toHaveLength(3);
    expect(entries[0]).toHaveTextContent(`“${isolate('Cosplay photo walk')}” was cancelled.`);
    expect(entries[1]).toHaveTextContent(
      `You’re confirmed for “${isolate('Cosplay photo walk')}”.`,
    );
    // Unread entries are marked in words, not colour alone.
    expect(entries[0]).toHaveTextContent('New');
    expect(entries[1]).not.toHaveTextContent('New');

    await waitFor(() =>
      expect(calls.filter((c) => c.path === '/api/notifications/read')).toHaveLength(1),
    );
    expect(calls.find((c) => c.path === '/api/notifications/read')?.body).toEqual({ upTo: 12 });
    // Marking read doesn't reshuffle the list the person is reading.
    expect(entries[0]).toHaveTextContent('New');
  });

  it('sends nothing when everything on screen is already read', async () => {
    const calls = signedIn((call) =>
      call.path.startsWith('/api/notifications') ? page([note(5, { read: true })], 0) : undefined,
    );
    renderApp('/inbox');
    await screen.findByText(/was cancelled/);
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('loads older entries with Load more, using the cursor', async () => {
    const calls = signedIn((call) => {
      if (call.method === 'POST') return new Response(null, { status: 204 });
      if (call.path.includes('cursor=abc')) return page([note(3, { read: true })], 0);
      if (call.path.startsWith('/api/notifications?limit=20')) return page([note(5)], 1, 'abc');
      if (call.path.startsWith('/api/notifications')) return page([], 1);
      return undefined;
    });
    renderApp('/inbox');

    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));

    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2));
    expect(calls.some((c) => c.path.includes('cursor=abc'))).toBe(true);
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('opens an event that still exists', async () => {
    signedIn((call) => {
      if (call.method === 'POST') return new Response(null, { status: 204 });
      if (call.path === `/api/events/${EVENT_ID}`)
        return jsonResponse({ responseType: 'ERROR', body: { errorType: 'X' } }, 500);
      if (call.path.startsWith('/api/notifications')) return page([note(5)], 1);
      return undefined;
    });
    const router = renderApp('/inbox');

    fireEvent.click(await screen.findByRole('link', { name: 'View event' }));

    // Not a 404, so it goes on: the event page says what it has to say.
    await waitFor(() => expect(router.state.location.pathname).toBe(`/events/${EVENT_ID}`));
  });

  it.each([
    ['opens', 500, `/events/${EVENT_ID}`],
    ['says when it can no longer open', 404, '/inbox'],
  ])('%s the event a removal was about', async (_name, code, path) => {
    signedIn((call) => {
      if (call.method === 'POST') return new Response(null, { status: 204 });
      if (call.path === `/api/events/${EVENT_ID}`) return jsonResponse(errorEnvelope, code);
      if (call.path.startsWith('/api/notifications'))
        return page([note(5, { type: 'RSVP_REMOVED' })], 1);
      return undefined;
    });
    const router = renderApp('/inbox');

    const text = await screen.findByText(
      /You’re no longer on the list for “\u2068Cosplay photo walk\u2069”\./,
    );
    const entry = text.closest('li')!;
    const icon = entry.querySelector('svg')!;
    expect(icon).toHaveAttribute('aria-hidden', 'true');
    expect(icon).toHaveClass('lucide-user-minus');
    expect(icon.parentElement).toHaveClass('bg-surface-sunken', 'text-ink-muted');
    fireEvent.click(within(entry).getByRole('link', { name: 'View event' }));

    if (code === 404)
      expect(await screen.findByText('This event is no longer available.')).toBeVisible();
    await waitFor(() => expect(router.state.location.pathname).toBe(path));
  });

  it('says "no longer available" when the event now returns 404, and stays here', async () => {
    signedIn((call) => {
      if (call.method === 'POST') return new Response(null, { status: 204 });
      if (call.path === `/api/events/${EVENT_ID}`) return jsonResponse(errorEnvelope, 404);
      if (call.path.startsWith('/api/notifications')) return page([note(5)], 1);
      return undefined;
    });
    const router = renderApp('/inbox');

    fireEvent.click(await screen.findByRole('link', { name: 'View event' }));

    expect(await screen.findByText('This event is no longer available.')).toBeVisible();
    expect(router.state.location.pathname).toBe('/inbox');
    expect(screen.queryByRole('link', { name: 'View event' })).toBeNull();
  });

  const quiet = (items: Notification[], unread = 1) =>
    signedIn((call) => {
      if (call.method === 'POST') return new Response(null, { status: 204 });
      if (call.path === `/api/events/${EVENT_ID}`) return jsonResponse(errorEnvelope, 500);
      if (call.path.startsWith('/api/notifications')) return page(items, unread);
      return undefined;
    });

  /** A group's entries, by its heading. */
  const group = (name: string) =>
    within(screen.getByRole('region', { name })).getAllByRole('listitem');

  it('groups today’s entries apart from earlier ones', async () => {
    const lastWeek = new Date(now - 7 * 86_400_000).toISOString();
    quiet([
      note(12, { createdAt: new Date().toISOString() }),
      note(4, { type: 'SPOT_CONFIRMED', createdAt: lastWeek }),
    ]);
    renderApp('/inbox');

    await screen.findByRole('region', { name: 'Today' });
    expect(group('Today')).toHaveLength(1);
    expect(group('Today')[0]).toHaveTextContent('was cancelled');
    expect(group('Earlier')).toHaveLength(1);
    expect(group('Earlier')[0]).toHaveTextContent('You’re confirmed');
  });

  it('leaves out a group with nothing in it', async () => {
    quiet([note(4, { createdAt: new Date(now - 7 * 86_400_000).toISOString() })]);
    renderApp('/inbox');

    await screen.findByRole('region', { name: 'Earlier' });
    expect(screen.queryByRole('region', { name: 'Today' })).toBeNull();
  });

  const offerNote = (id: number, deadlineMs: number, over: Partial<Notification> = {}) =>
    note(id, {
      ...over,
      type: 'SPOT_OFFERED',
      payload: { eventTitle: 'Walk', offerExpiresAt: new Date(now + deadlineMs).toISOString() },
    });

  /** The fields of a plan the Inbox reads. */
  const plan = (myStatus: Event['myStatus'], status: Event['status'] = 'PUBLISHED') => ({
    id: EVENT_ID,
    myStatus,
    status,
  });

  /** An inbox with one offer that's still inside its deadline; `plans` answers My plans. */
  const withOffer = (plans: () => Response, over: Partial<Notification> = {}) =>
    signedIn((call) => {
      if (call.method === 'POST') return new Response(null, { status: 204 });
      if (call.path === `/api/events/${EVENT_ID}`) return jsonResponse(errorEnvelope, 500);
      if (call.path.startsWith('/api/events?scope=attending')) return plans();
      if (call.path.startsWith('/api/notifications')) return page([offerNote(5, 600_000, over)], 1);
      return undefined;
    });

  /** A page of plans that the server sent at `sentAt`. */
  const planPageAt = (sentAt: number, ...events: object[]) => {
    const response = envelope('EVENT_PAGE', { events, nextCursor: null });
    response.headers.set('Date', new Date(sentAt).toUTCString());
    return response;
  };
  const planPage = (...events: object[]) => planPageAt(Date.now(), ...events);
  const reviewLink = () => screen.queryByRole('link', { name: 'Review offer' });
  /** The offer's words, which go with its link. */
  const expectWords = (words: RegExp) =>
    expect(screen.getByText(/You were offered a spot/).lastChild).toHaveTextContent(words);
  const OPEN = /^You were offered a spot in “\u2068Walk\u2069”\. Accept before .+\.$/;
  const CLOSED = /^You were offered a spot in “\u2068Walk\u2069”\.$/;
  const PAST = /^You were offered a spot in “\u2068Walk\u2069”\. The deadline was .+\.$/;

  it('offers Review offer on an open offer, which opens the event', async () => {
    withOffer(() => planPage(plan('OFFERED')));
    const { router, answered } = renderInbox();

    await answered(PLANS, 'success');
    expectWords(OPEN);
    fireEvent.click(screen.getByRole('link', { name: 'Review offer' }));

    await waitFor(() => expect(router.state.location.pathname).toBe(`/events/${EVENT_ID}`));
  });

  it.each<[string, object[]]>([
    ['accepted', [plan('CONFIRMED')]],
    ['declined or expired, so it isn’t in your plans', []],
    ['lost by joining again, at the back of the line', [plan('WAITLISTED')]],
    ['for an event that’s been cancelled', [plan('OFFERED', 'CANCELLED')]],
  ])('offers only View event once the offer is %s', async (_, events) => {
    withOffer(() => planPage(...events));
    renderApp('/inbox');

    expect(await screen.findByRole('link', { name: 'View event' })).toBeInTheDocument();
    expect(reviewLink()).toBeNull();
    expectWords(CLOSED);
  });

  it.each<[string, 'success' | 'error', () => Response]>([
    ['can’t be loaded', 'error', () => jsonResponse(errorEnvelope, 500)],
    // The service worker answers a slow or failed request from its saved copy, with its old date.
    ['are a copy saved before the offer', 'success', () => planPageAt(now - 3_600_000)],
    ['don’t say when they were sent', 'success', () => envelope('EVENT_PAGE', { events: [] })],
  ])('keeps Review offer when your plans %s', async (_, status, plans) => {
    withOffer(plans);
    const { answered } = renderInbox();

    await answered(PLANS, status);
    expect(reviewLink()).toBeInTheDocument();
    expectWords(OPEN);
  });

  // `Date` has whole seconds and the offer's time doesn't: both can be from the same second.
  const second = Math.floor(now / 1000) * 1000 - 300_000;
  const offeredAt = { createdAt: new Date(second + 600).toISOString() };

  it.each<[string, object[]]>([
    ['accepted', [plan('CONFIRMED')]],
    ['declined or expired', []],
    ['cancelled with its event', [plan('OFFERED', 'CANCELLED')]],
  ])('offers only View event on an offer made and %s within a second', async (_, events) => {
    withOffer(() => planPageAt(second, ...events), offeredAt);
    renderApp('/inbox');

    expect(await screen.findByRole('link', { name: 'View event' })).toBeInTheDocument();
    expect(reviewLink()).toBeNull();
    expectWords(CLOSED);
  });

  it.each<[string, number, object[]]>([
    ['from its own second, when you were still in line', second, [plan('WAITLISTED')]],
    ['from its own second, with the offer open', second, [plan('OFFERED')]],
    ['from the second before it', second - 1000, [plan('CONFIRMED')]],
  ])('keeps Review offer when your plans are %s', async (_, sentAt, events) => {
    withOffer(() => planPageAt(sentAt, ...events), offeredAt);
    const { answered } = renderInbox();

    await answered(PLANS, 'success');
    expect(reviewLink()).toBeInTheDocument();
    expectWords(OPEN);
  });

  it('keeps Review offer until plans newer than the offer arrive, not trusting older ones', async () => {
    // My plans is loaded first, without the offer: it hadn't been made yet.
    let loads = 0;
    let release = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        if (path === '/api/me') return envelope('ME', me);
        if (init?.method === 'POST') return new Response(null, { status: 204 });
        if (path.startsWith('/api/events?scope=attending')) {
          loads += 1;
          if (loads > 1) await new Promise<void>((resolve) => (release = resolve));
          // The first copy was sent before the offer was made.
          return planPageAt(loads > 1 ? Date.now() : now - 3_600_000);
        }
        if (path.startsWith('/api/notifications')) return page([offerNote(5, 600_000)], 1);
        throw new Error(`Unmocked request: ${init?.method ?? 'GET'} ${path}`);
      }),
    );
    const router = renderApp('/plans');
    await screen.findByRole('heading', { name: 'Nothing planned yet' });

    await act(() => router.navigate('/inbox'));
    await screen.findByRole('link', { name: 'Review offer' });
    await waitFor(() => expect(loads).toBe(2));
    expect(reviewLink()).toBeInTheDocument();
    expectWords(OPEN);

    release();
    expect(await screen.findByRole('link', { name: 'View event' })).toBeInTheDocument();
    expectWords(CLOSED);
  });

  it('offers no review once the deadline has passed, and asks for no plans', async () => {
    const calls = quiet([offerNote(5, -600_000)]);
    renderApp('/inbox');

    expect(await screen.findByRole('link', { name: 'View event' })).toBeInTheDocument();
    expect(reviewLink()).toBeNull();
    expectWords(PAST);
    await act(async () => {});
    expect(calls.some((c) => c.path.startsWith('/api/events'))).toBe(false);
  });

  const ivy = {
    id: '22222222-2222-4222-8222-222222222222',
    // Names are user text: this one must show as it's written.
    displayName: '<b>Ivy</b>',
    avatarUrl: 'https://cdn.discordapp.com/embed/avatars/2.png',
  };
  const accepted = note(7, {
    type: 'FRIEND_ACCEPTED',
    eventId: null,
    payload: { friendId: ivy.id },
  });

  const withFriends = (friends: () => Response) =>
    signedIn((call) => {
      if (call.method === 'POST') return new Response(null, { status: 204 });
      if (call.path === '/api/friends') return friends();
      if (call.path.startsWith('/api/notifications')) return page([accepted], 1);
      return undefined;
    });

  it('names the friend who accepted your invite, as plain text', async () => {
    withFriends(() => envelope('PERSON_LIST', { people: [ivy] }));
    renderApp('/inbox');

    const text = await screen.findByText(`${isolate('<b>Ivy</b>')} accepted your friend invite.`, {
      exact: false,
    });
    expect(text.querySelector('b')).toBeNull();
  });

  it.each<[string, 'success' | 'error', () => Response]>([
    ['they aren’t in your friends list', 'success', () => envelope('PERSON_LIST', { people: [] })],
    ['your friends can’t be loaded', 'error', () => jsonResponse(errorEnvelope, 500)],
  ])('names nobody when %s', async (_, status, friends) => {
    withFriends(friends);
    const { answered } = renderInbox();

    await answered(FRIENDS, status);
    expect(screen.getByRole('listitem')).toHaveTextContent(
      'A friend invite you sent was accepted.',
    );
  });

  it('asks for no friends list when no invite was accepted', async () => {
    const calls = quiet([note(5)]);
    renderApp('/inbox');

    await screen.findByText(/was cancelled/);
    await act(async () => {});
    expect(calls.some((c) => c.path === '/api/friends')).toBe(false);
  });

  it('goes straight to the event offline, which says it needs a connection', async () => {
    const calls = quiet([note(5)]);
    const router = renderApp('/inbox');
    const link = await screen.findByRole('link', { name: 'View event' });

    // The signal drops while the Inbox is open.
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => onlineManager.setOnline(false));
    fireEvent.click(link);

    await waitFor(() => expect(router.state.location.pathname).toBe(`/events/${EVENT_ID}`));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You’re offline. This needs a connection.',
    );
    expect(calls.some((c) => c.path === `/api/events/${EVENT_ID}`)).toBe(false);
  });

  it('opened offline shows no error for marking read, sends nothing later, and marks on the next visit', async () => {
    const items = [note(12), note(9)];
    const reads: unknown[] = [];
    const calls = mockApi((call) => {
      // The service worker's saved copy.
      if (call.path === '/api/me') return envelope('ME', me);
      if (!navigator.onLine) throw new TypeError('Failed to fetch');
      if (call.method === 'POST' && call.path === '/api/notifications/read') {
        reads.push(call.body);
        return new Response(null, { status: 204 });
      }
      if (call.path.startsWith('/api/notifications')) return page(items, 2);
      return undefined;
    });
    // Loaded earlier in the visit, then the signal drops before the Inbox is opened.
    const client = createQueryClient();
    client.setQueryData(['notifications', 'list'], {
      pages: [{ items, nextCursor: null, unreadCount: 2 }],
      pageParams: [undefined],
    });
    setConnection(false);
    onlineManager.setOnline(false);
    const router = renderApp('/inbox', client);

    expect(await screen.findAllByRole('listitem')).toHaveLength(2);
    // Tried once, and failed at once: `calls` has every attempt, `reads` only what reached the server.
    const attempts = () => calls.filter((c) => c.path === '/api/notifications/read');
    await waitFor(() => expect(attempts()).toHaveLength(1));
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
    // Nobody tapped anything: the offline banner says enough.
    expect(screen.queryByRole('alert')).toBeNull();

    setConnection(true);
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
    expect(reads).toEqual([]);
    expect(screen.queryByRole('alert')).toBeNull();

    await act(() => router.navigate('/you'));
    await act(() => router.navigate('/inbox'));
    await waitFor(() => expect(reads).toEqual([{ upTo: 12 }]));
  });

  it('takes the dots off with Mark all read, and keeps the keyboard on the button', async () => {
    const calls = quiet([note(12), note(9)], 2);
    renderApp('/inbox');

    expect(await screen.findByText('2 unread')).toBeInTheDocument();
    expect(document.querySelectorAll('[data-unread]')).toHaveLength(2);
    const button = screen.getByRole('button', { name: 'Mark all read' });
    button.focus();
    fireEvent.click(button);

    await waitFor(() => expect(document.querySelectorAll('[data-unread]')).toHaveLength(0));
    expect(screen.queryByText('2 unread')).toBeNull();
    expect(within(screen.getByRole('main')).getByRole('status')).toHaveTextContent(
      'All marked as read.',
    );
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveFocus();
    const posts = calls.filter((c) => c.method === 'POST');
    expect(posts.at(-1)?.body).toEqual({ upTo: 12 });
    // Pressed again, there is nothing to send.
    fireEvent.click(button);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(posts.length);
  });

  it('says so when there is nothing yet', async () => {
    signedIn((call) => (call.path.startsWith('/api/notifications') ? page([], 0) : undefined));
    renderApp('/inbox');
    expect(await screen.findByText(/Nothing yet/)).toBeVisible();
  });
});
