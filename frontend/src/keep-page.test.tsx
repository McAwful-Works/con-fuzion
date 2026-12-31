import { onlineManager, type QueryClient } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from './api/queryClient';
import type { components } from './api/schema';
import { ENDED_NOTE, UNKNOWN_NOTE } from './features/events/useHasEnded';
import {
  envelope,
  errorEnvelope,
  guilds,
  jsonResponse,
  me,
  mockApi,
  onDesktop,
  renderApp,
  type RecordedCall,
} from './test-utils';
import { isolate } from './components/isolate';

type Schemas = components['schemas'];
type Event = Schemas['EventResponse'];
type Person = Schemas['PersonResponse'];

const HOUR = 3_600_000;
const from = (ms: number) => new Date(Date.now() + ms).toISOString();

const ada: Person = {
  id: '11111111-1111-4111-8111-111111111111',
  displayName: 'Ada',
  avatarUrl: 'https://cdn.discordapp.com/embed/avatars/1.png',
};
const meAsPerson: Person = { id: me.id, displayName: 'Con Goer', avatarUrl: me.avatarUrl };
const walk: Event = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  title: 'Cosplay photo walk',
  description: null,
  location: 'Hall B fountain',
  confirmWindowMinutes: 30,
  locationHidden: false,
  locationVisibility: 'VIEWERS',
  tag: 'Photoshoot',
  host: ada,
  hiddenReason: null,
  isHost: false,
  myStatus: 'NONE',
  status: 'PUBLISHED',
  audience: null,
  spotsLeft: 7,
  visibleBecause: [],
  capacity: 10,
  signupOpensAt: null,
  startsAt: from(24 * HOUR),
  endsAt: from(26 * HOUR),
  timeZone: 'America/Chicago',
};
const mine: Event = {
  ...walk,
  host: meAsPerson,
  isHost: true,
  myStatus: 'CONFIRMED',
  visibleBecause: null,
  audience: [{ type: 'FRIENDS', label: null, guildId: null, circleId: null, userId: null }],
};
const crew: Schemas['CircleResponse'] = {
  id: '44444444-4444-4444-8444-444444444444',
  name: 'Cosplay crew',
  members: [ada],
};

/** The ways a refetch fails that don't mean the thing is gone. */
const failures: [string, () => Response][] = [
  [
    'the network',
    () => {
      throw new TypeError('Failed to fetch');
    },
  ],
  ['a 500', () => jsonResponse(errorEnvelope, 500)],
  ['a 429', () => jsonResponse(errorEnvelope, 429)],
];

/** Every GET but `/api/me`'s answers with this once it's set. */
let failing: (() => Response) | null = null;

/** Signed in; `answer` answers the rest, and `/spots` and the inbox have quiet defaults. */
function serve(answer: (call: RecordedCall) => Response | undefined) {
  return mockApi((call) => {
    if (call.path === '/api/me') return envelope('ME', me);
    if (failing && call.method === 'GET') return failing();
    const custom = answer(call);
    if (custom) return custom;
    if (call.path.startsWith('/api/notifications'))
      return envelope('NOTIFICATION_PAGE', { items: [], nextCursor: null, unreadCount: 0 });
    if (call.path.endsWith('/spots'))
      return envelope('SPOTS', {
        capacity: 10,
        confirmed: 1,
        waitlisted: 0,
        spotsLeft: 9,
        myStatus: 'CONFIRMED',
        myPosition: null,
        offerExpiresAt: null,
      });
    if (call.path.endsWith('/attendees'))
      return envelope('ATTENDEES', { confirmed: [meAsPerson], offered: [], waitlist: [] });
    if (call.path === '/api/me/guilds') return envelope('GUILD_LIST', { guilds });
    if (call.path === '/api/circles') return envelope('CIRCLE_LIST', { circles: [crew] });
    if (call.path === '/api/friends') return envelope('PERSON_LIST', { people: [ada] });
    if (call.path === '/api/blocks') return envelope('PERSON_LIST', { people: [ada] });
    if (call.path === `/api/circles/${crew.id}`) return envelope('CIRCLE', crew);
    return undefined;
  });
}

/** Refetches the queries under `key` with `failure` answering, the way a background refetch fails. */
async function failRefetch(
  queryClient: QueryClient,
  key: readonly unknown[],
  failure: () => Response,
) {
  failing = failure;
  await act(() => queryClient.refetchQueries({ queryKey: key }));
  expect(queryClient.getQueryState(key)?.status).toBe('error');
  // Lets the failure reach the page.
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
}

const eventKey = (id: string) => ['events', 'one', id];
const dock = () => document.querySelector<HTMLElement>('[data-actionbar]');

beforeEach(() => {
  failing = null;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
});

describe('a failed refetch', () => {
  it.each(failures)(
    'keeps the event page and a report being typed, after %s',
    async (_, failure) => {
      const queryClient = createQueryClient();
      serve(({ path }) =>
        path === `/api/events/${walk.id}` ? envelope('EVENT', walk) : undefined,
      );
      renderApp(`/events/${walk.id}`, queryClient);
      await screen.findByRole('heading', { level: 1, name: walk.title });
      fireEvent.click(screen.getByRole('button', { name: 'Report event' }));
      fireEvent.click(screen.getByLabelText('Spam or a scam'));
      fireEvent.change(screen.getByLabelText(/Anything else/), { target: { value: 'Flyers' } });

      await failRefetch(queryClient, eventKey(walk.id), failure);

      expect(screen.getByRole('heading', { level: 1, name: walk.title })).toBeInTheDocument();
      expect(screen.getByLabelText('Spam or a scam')).toBeChecked();
      expect(screen.getByLabelText(/Anything else/)).toHaveValue('Flyers');
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    },
  );

  it('loads a host’s own event page once on a cold load', async () => {
    const calls = serve(({ path }) =>
      path === `/api/events/${mine.id}` ? envelope('EVENT', mine) : undefined,
    );
    renderApp(`/events/${mine.id}`);
    await screen.findByRole('region', { name: 'Host actions' });
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));

    const loads = calls.filter((c) => c.method === 'GET' && c.path === `/api/events/${mine.id}`);
    expect(loads).toHaveLength(1);
  });

  it.each([400, 404])('still says the event isn’t there after a %d', async (status) => {
    const queryClient = createQueryClient();
    serve(({ path }) => (path === `/api/events/${walk.id}` ? envelope('EVENT', walk) : undefined));
    renderApp(`/events/${walk.id}`, queryClient);
    await screen.findByRole('heading', { level: 1, name: walk.title });

    await failRefetch(queryClient, eventKey(walk.id), () => jsonResponse(errorEnvelope, status));

    expect(screen.getByRole('heading', { name: 'Event not found' })).toBeInTheDocument();
  });

  it.each(failures)('keeps the host’s guest list, after %s', async (_, failure) => {
    const queryClient = createQueryClient();
    serve(({ path }) => (path === `/api/events/${mine.id}` ? envelope('EVENT', mine) : undefined));
    renderApp(`/events/${mine.id}`, queryClient);
    const tabs = within(await screen.findByRole('group', { name: 'Guest lists' }));

    await failRefetch(queryClient, ['events', 'attendees', mine.id], failure);

    expect(tabs.getByRole('button', { name: 'Going 1' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  const lists: [string, string, string[], () => Promise<HTMLElement>][] = [
    ['Friends', '/people', ['social', 'friends'], () => screen.findByText('Ada')],
    [
      'Circles',
      '/people?tab=circles',
      ['social', 'circles'],
      () => screen.findByRole('link', { name: /Cosplay crew/ }),
    ],
    [
      'Blocked',
      '/people?tab=blocked',
      ['social', 'blocks'],
      () => screen.findByRole('button', { name: `Unblock ${isolate('Ada')}` }),
    ],
    [
      'a circle’s page',
      `/circles/${crew.id}`,
      ['social', 'circles', crew.id],
      () => screen.findByRole('heading', { level: 1, name: 'Cosplay crew' }),
    ],
  ];
  describe.each(lists)('behind %s', (_, path, key, find) => {
    it.each(failures)('keeps what was shown, after %s', async (__, failure) => {
      const queryClient = createQueryClient();
      serve(() => undefined);
      renderApp(path, queryClient);
      const shown = await find();

      await failRefetch(queryClient, key, failure);

      expect(shown).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    });
  });
});

describe('the edit form', () => {
  const changed: Event = { ...mine, title: 'Renamed elsewhere', location: 'Room 12', capacity: 30 };
  const NOTE =
    'This event couldn’t be refreshed, so changes made to it elsewhere may be missing here.';

  beforeEach(onDesktop);

  /** The edit page, with `mine` saved from before and the server holding `current`. */
  function openEdit(current: () => Response) {
    const queryClient = createQueryClient();
    queryClient.setQueryData(eventKey(mine.id), mine);
    const calls = serve(({ method, path }) => {
      if (path !== `/api/events/${mine.id}`) return undefined;
      return method === 'PATCH' ? envelope('EVENT', changed) : current();
    });
    renderApp(`/events/${mine.id}/edit`, queryClient);
    return calls;
  }

  it('waits for the event, and fills in and saves what it holds now', async () => {
    let load = () => {};
    const held = new Promise<void>((resolve) => (load = resolve));
    const calls = openEdit(() => envelope('EVENT', changed));
    const answer = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === `/api/events/${mine.id}` && (init?.method ?? 'GET') === 'GET') {
        await held;
      }
      return answer(input, init);
    });

    await waitFor(() => expect(calls.some((c) => c.path === '/api/me')).toBe(true));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    // A loading state, not a form filled in from the copy saved before.
    expect(screen.queryByLabelText('Title')).toBeNull();
    load();

    expect(await screen.findByLabelText('Title')).toHaveValue('Renamed elsewhere');
    expect(screen.getByLabelText('Location')).toHaveValue('Room 12');
    expect(screen.queryByText(NOTE)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    const sent = calls.find((c) => c.method === 'PATCH')!.body as Schemas['EventRequest'];
    expect(sent).toMatchObject({ title: 'Renamed elsewhere', location: 'Room 12', capacity: 30 });
  });

  it('opens from the saved copy after the bound when the refresh hangs, and isn’t refilled by it', async () => {
    // The bound is 5 seconds; keep the test short.
    const wait = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      handler: TimerHandler,
      ms?: number,
      ...args: unknown[]
    ) => wait(handler, ms === 5_000 ? 50 : ms, ...args)) as typeof setTimeout);
    let load = () => {};
    const held = new Promise<void>((resolve) => (load = resolve));
    const calls = openEdit(() => envelope('EVENT', changed));
    const answer = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === `/api/events/${mine.id}` && (init?.method ?? 'GET') === 'GET') {
        await held;
      }
      return answer(input, init);
    });

    // Not at once: the refresh may still arrive.
    await act(() => new Promise((resolve) => wait(resolve, 10)));
    expect(screen.queryByLabelText('Title')).toBeNull();

    expect(await screen.findByLabelText('Title')).toHaveValue(mine.title);
    expect(screen.getByText(NOTE)).toBeInTheDocument();

    // The refresh that arrives after that doesn't refill the form.
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Typed' } });
    load();
    await waitFor(() => expect(calls.some((c) => c.path === `/api/events/${mine.id}`)).toBe(true));
    await act(() => new Promise((resolve) => wait(resolve, 20)));
    expect(screen.getByLabelText('Title')).toHaveValue('Typed');
  });

  it.each(failures)('opens from the saved copy and says so, after %s', async (_, failure) => {
    openEdit(failure);

    expect(await screen.findByLabelText('Title')).toHaveValue(mine.title);
    expect(screen.getByText(NOTE)).toBeInTheDocument();
  });

  it('opens from the saved copy offline, and says so', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    onlineManager.setOnline(false);
    const calls = openEdit(() => envelope('EVENT', changed));

    expect(await screen.findByLabelText('Title')).toHaveValue(mine.title);
    expect(screen.getByText(NOTE)).toBeInTheDocument();
    expect(calls.some((c) => c.path === `/api/events/${mine.id}`)).toBe(false);

    // Back online, the form stays as it is, with what was typed in it.
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Typed' } });
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(calls.some((c) => c.path === `/api/events/${mine.id}`)).toBe(true));
    expect(screen.getByLabelText('Title')).toHaveValue('Typed');
    expect(screen.getByText(NOTE)).toBeInTheDocument();
  });

  it.each([400, 404])('says the event isn’t there when that read gets a %d', async (status) => {
    openEdit(() => jsonResponse(errorEnvelope, status));

    expect(await screen.findByRole('heading', { name: 'Event not found' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Title')).toBeNull();
  });
});

describe('an ended meetup', () => {
  it.each([
    ['after its end', { endsAt: from(-HOUR), startsAt: from(-3 * HOUR) }],
    ['3 hours after a start with no end', { endsAt: null, startsAt: from(-3 * HOUR - 1000) }],
  ])('offers its host no Edit and no Cancel, %s', async (_, times) => {
    serve(({ path }) =>
      path === `/api/events/${mine.id}` ? envelope('EVENT', { ...mine, ...times }) : undefined,
    );
    renderApp(`/events/${mine.id}`);
    await screen.findByRole('heading', { level: 1, name: mine.title });

    expect(screen.queryByRole('link', { name: /Edit/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /who can see it/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Cancel/ })).toBeNull();
    expect(dock()).toBeEmptyDOMElement();
  });

  it('keeps the host’s tools until 3 hours after a start with no end', async () => {
    const event = { ...mine, endsAt: null, startsAt: from(-2 * HOUR) };
    serve(({ path }) => (path === `/api/events/${mine.id}` ? envelope('EVENT', event) : undefined));
    renderApp(`/events/${mine.id}`);

    expect(await screen.findByRole('button', { name: 'Cancel event' })).toBeInTheDocument();
  });

  it('takes the host’s tools away when the end passes on an open page', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const event = { ...mine, startsAt: from(-HOUR), endsAt: from(10_000) };
    serve(({ path }) => (path === `/api/events/${mine.id}` ? envelope('EVENT', event) : undefined));
    renderApp(`/events/${mine.id}`);
    expect(await screen.findByRole('button', { name: 'Cancel event' })).toBeInTheDocument();

    act(() => vi.advanceTimersByTime(30_000));

    expect(screen.queryByRole('button', { name: 'Cancel event' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Edit event' })).toBeNull();
    expect(dock()).toBeEmptyDOMElement();
  });

  it('says it had ended when the host’s Cancel changed nothing', async () => {
    // The browser's clock is behind the server's: the server found it had ended.
    const calls = serve(({ method, path }) => {
      if (path !== `/api/events/${mine.id}`) return undefined;
      return method === 'DELETE' ? new Response(null, { status: 204 }) : envelope('EVENT', mine);
    });
    renderApp(`/events/${mine.id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel event' }));
    const panel = within(screen.getByRole('alertdialog'));
    fireEvent.click(panel.getByRole('button', { name: 'Cancel event' }));

    expect(await screen.findByText(ENDED_NOTE)).toHaveFocus();
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(1);
    expect(screen.queryByText('This event was cancelled.')).toBeNull();
  });

  it('keeps what the host’s Cancel said when a later refetch fails', async () => {
    const queryClient = createQueryClient();
    serve(({ method, path }) => {
      if (path !== `/api/events/${mine.id}`) return undefined;
      return method === 'DELETE' ? new Response(null, { status: 204 }) : envelope('EVENT', mine);
    });
    renderApp(`/events/${mine.id}`, queryClient);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel event' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel event' }),
    );
    expect(await screen.findByText(ENDED_NOTE)).toBeInTheDocument();
    const tabs = screen.getByRole('group', { name: 'Guest lists' });
    within(tabs).getByRole('button', { name: 'Going 1' }).focus();

    await failRefetch(queryClient, eventKey(mine.id), () => jsonResponse(errorEnvelope, 500));

    expect(screen.getByText(ENDED_NOTE)).toBeInTheDocument();
    expect(screen.queryByText(UNKNOWN_NOTE)).toBeNull();
    expect(within(tabs).getByRole('button', { name: 'Going 1' })).toHaveFocus();
  });

  it('says nothing of the sort when the host’s Cancel did cancel it', async () => {
    let current = mine;
    serve(({ method, path }) => {
      if (path !== `/api/events/${mine.id}`) return undefined;
      if (method !== 'DELETE') return envelope('EVENT', current);
      current = { ...mine, status: 'CANCELLED' };
      return new Response(null, { status: 204 });
    });
    renderApp(`/events/${mine.id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel event' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel event' }),
    );

    expect(await screen.findByText('This event was cancelled.')).toBeInTheDocument();
    expect(screen.queryByText(ENDED_NOTE)).toBeNull();
  });

  it('says what it can when the event couldn’t be loaded again after the host’s Cancel', async () => {
    serve(({ method, path }) => {
      if (path !== `/api/events/${mine.id}`) return undefined;
      if (method === 'DELETE') {
        failing = () => jsonResponse(errorEnvelope, 500);
        return new Response(null, { status: 204 });
      }
      return envelope('EVENT', mine);
    });
    renderApp(`/events/${mine.id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel event' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel event' }),
    );

    expect(await screen.findByText(UNKNOWN_NOTE)).toHaveFocus();
    expect(screen.queryByText(ENDED_NOTE)).toBeNull();
  });

  it('keeps an open confirmation as the end passes, and says it had ended if it’s sent', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const event = { ...mine, startsAt: from(-HOUR), endsAt: from(10_000) };
    serve(({ method, path }) => {
      if (path !== `/api/events/${mine.id}`) return undefined;
      return method === 'DELETE' ? new Response(null, { status: 204 }) : envelope('EVENT', event);
    });
    renderApp(`/events/${mine.id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel event' }));

    act(() => vi.advanceTimersByTime(30_000));
    const panel = within(screen.getByRole('alertdialog'));
    fireEvent.click(panel.getByRole('button', { name: 'Cancel event' }));

    expect(await screen.findByText(ENDED_NOTE)).toHaveFocus();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel event' })).toBeNull();
  });
});
