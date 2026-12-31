import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from './api/queryClient';
import type { components } from './api/schema';
import { formatDeadline } from './features/rsvp/signup';
import { envelope, jsonResponse, me, mockApi, renderApp, type RecordedCall } from './test-utils';
import { isolate } from './components/isolate';

type Schemas = components['schemas'];

const ada: Schemas['PersonResponse'] = {
  id: '11111111-1111-4111-8111-111111111111',
  displayName: 'Ada',
  avatarUrl: 'https://cdn.discordapp.com/embed/avatars/1.png',
};
const adele: Schemas['PersonResponse'] = {
  id: '22222222-2222-4222-8222-222222222222',
  displayName: 'Adele',
  avatarUrl: 'https://cdn.discordapp.com/embed/avatars/2.png',
};

const HOUR = 3_600_000;
const walk: Schemas['EventResponse'] = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  title: 'Cosplay photo walk',
  description: null,
  location: 'Hall B fountain',
  confirmWindowMinutes: 30,
  locationHidden: false,
  locationVisibility: 'VIEWERS',
  tag: null,
  host: ada,
  hiddenReason: null,
  isHost: false,
  myStatus: 'NONE',
  status: 'PUBLISHED',
  audience: null,
  spotsLeft: null,
  visibleBecause: [],
  capacity: 10,
  signupOpensAt: null,
  startsAt: new Date(Date.now() + 48 * HOUR).toISOString(),
  endsAt: new Date(Date.now() + 50 * HOUR).toISOString(),
  timeZone: 'America/Chicago',
};

function spotsFor(overrides: Partial<Schemas['SpotsResponse']> = {}): Schemas['SpotsResponse'] {
  return {
    capacity: 10,
    confirmed: 3,
    waitlisted: 0,
    spotsLeft: 7,
    myStatus: 'NONE',
    myPosition: null,
    offerExpiresAt: null,
    ...overrides,
  };
}
const waitlisted = (myPosition: number) =>
  spotsFor({ myStatus: 'WAITLISTED', myPosition, confirmed: 10, spotsLeft: 0 });
const offered = (minutes = 20) =>
  spotsFor({
    myStatus: 'OFFERED',
    confirmed: 10,
    spotsLeft: 0,
    offerExpiresAt: new Date(Date.now() + minutes * 60_000).toISOString(),
  });

function signedIn(extra: (call: RecordedCall) => Response | undefined) {
  return mockApi((call) => {
    const custom = extra(call);
    if (custom) return custom;
    if (call.path === '/api/me') return envelope('ME', me);
    if (call.path.startsWith('/api/notifications'))
      return envelope('NOTIFICATION_PAGE', { items: [], nextCursor: null, unreadCount: 0 });
    return undefined;
  });
}

/** Every text a live region has held since now. */
function heard(region: HTMLElement) {
  const texts: string[] = [];
  new MutationObserver(() => {
    const text = region.textContent ?? '';
    if (text && texts.at(-1) !== text) texts.push(text);
  }).observe(region, { childList: true, characterData: true, subtree: true });
  return texts;
}

/**
 * Longer than the news takes to arrive. In two steps: React draws what an `act` brought as it ends, and
 * the news follows that.
 */
async function settle() {
  for (let step = 0; step < 2; step++)
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
}

/** Moves the fake clock on, and lets what that changed be announced. */
async function advance(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
  await settle();
}

type Answer = (
  call: RecordedCall,
  set: (next: Schemas['SpotsResponse']) => void,
) => Response | undefined;

/**
 * The meetup's page, once the server has said where the viewer stands. `region` is taken then, while it
 * is empty. `poll` changes what the server says and asks it again.
 */
async function meetup(
  start: Schemas['SpotsResponse'],
  event: Partial<Schemas['EventResponse']> = {},
  extra?: Answer,
) {
  const server = { spots: start, event: { ...walk, ...event } };
  const calls = signedIn((call) => {
    const own = extra?.(call, (next) => (server.spots = next));
    if (own) return own;
    const base = `/api/events/${walk.id}`;
    if (call.method === 'GET' && call.path === base)
      return envelope('EVENT', { ...server.event, myStatus: server.spots.myStatus });
    if (call.method === 'GET' && call.path === `${base}/spots`)
      return envelope('SPOTS', server.spots);
    if (call.method === 'GET' && call.path === `${base}/attendees`)
      return envelope('ATTENDEES', { confirmed: [ada], offered: null, waitlist: null });
    return undefined;
  });
  const client = createQueryClient();
  renderApp(`/events/${walk.id}`, client);
  const section = await screen.findByRole('region', { name: 'Spots and signup' });
  const region = within(section).getByRole('status');
  await waitFor(() => expect(calls.some((c) => c.path.endsWith('/spots'))).toBe(true));
  await settle();
  const poll = async (
    spots: Schemas['SpotsResponse'] = server.spots,
    changes: Partial<Schemas['EventResponse']> = {},
  ) => {
    server.spots = spots;
    server.event = { ...server.event, ...changes };
    await act(() => client.invalidateQueries({ queryKey: ['events'] }));
    await settle();
  };
  return { region, poll };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('what a meetup’s page announces', () => {
  it.each([
    ['joinable', spotsFor()],
    ['joined', spotsFor({ myStatus: 'CONFIRMED' })],
    ['waitlisted', waitlisted(3)],
    ['offered', offered()],
    ['removed', spotsFor({ myStatus: 'REMOVED' })],
  ])('says nothing on the first load (%s), or when a poll brings the same', async (_, spots) => {
    const { region, poll } = await meetup(spots);
    const texts = heard(region);
    await poll({ ...spots });
    // Someone else's join changes the counts, not the viewer's standing.
    await poll({ ...spots, confirmed: spots.confirmed + 1 });
    expect(region).toBeEmptyDOMElement();
    expect(texts).toEqual([]);
  });

  it('says what a poll brought, in the region that was already there', async () => {
    const { region, poll } = await meetup(spotsFor());

    await poll(waitlisted(3));
    expect(region).toHaveTextContent('You’re waitlisted, number 3 in line.');
    const offer = offered();
    await poll(offer);
    expect(region).toHaveTextContent(
      `A spot is held for you. Accept before ${formatDeadline(offer.offerExpiresAt!)}.`,
    );
    await poll(spotsFor({ myStatus: 'CONFIRMED' }));
    expect(region).toHaveTextContent('You’ve joined.');
    await poll(spotsFor({ myStatus: 'REMOVED' }));
    expect(region).toHaveTextContent('You were removed from this event. You can’t rejoin it.');
  });

  it.each([
    ['joined', spotsFor({ myStatus: 'CONFIRMED' }), 'This event was cancelled.'],
    ['waitlisted', waitlisted(2), 'This event was cancelled.'],
    ['offered', offered(), 'You were offered a spot, but this event was cancelled.'],
  ])('says the meetup was cancelled (%s)', async (_, spots, words) => {
    const { region, poll } = await meetup(spots);
    await poll(spots, { status: 'CANCELLED' });
    expect(region).toHaveTextContent(words);
  });

  it('tells the host of a cancel made elsewhere, and leaves their own to the focus', async () => {
    let cancelled = false;
    let answer = () => {};
    signedIn(({ method, path }) => {
      const base = `/api/events/${walk.id}`;
      if (method === 'DELETE') {
        // Held back, as a network would, so the page shows the cancel on its way.
        return new Promise<Response>((resolve) => {
          answer = () => {
            cancelled = true;
            resolve(new Response(null, { status: 204 }));
          };
        }) as unknown as Response;
      }
      if (path === base)
        return envelope('EVENT', {
          ...walk,
          isHost: true,
          myStatus: 'CONFIRMED',
          audience: [],
          status: cancelled ? 'CANCELLED' : 'PUBLISHED',
        });
      if (path === `${base}/spots`) return envelope('SPOTS', spotsFor({ myStatus: 'CONFIRMED' }));
      if (path === `${base}/attendees`)
        return envelope('ATTENDEES', { confirmed: [ada], offered: [], waitlist: [] });
      return undefined;
    });
    const client = createQueryClient();
    renderApp(`/events/${walk.id}`, client);
    await screen.findByRole('button', { name: 'Cancel event' });
    const region = within(screen.getByRole('article')).getByRole('status');
    const texts = heard(region);
    await settle();
    expect(texts).toEqual([]);

    cancelled = true;
    await act(() => client.invalidateQueries({ queryKey: ['events'] }));
    await settle();
    expect(texts).toEqual(['This event was cancelled.']);

    // Back to how it was, to cancel it here.
    cancelled = false;
    await act(() => client.invalidateQueries({ queryKey: ['events'] }));
    await settle();
    const button = screen.getByRole('button', { name: 'Cancel event' });
    button.focus();
    fireEvent.click(button);
    const confirm = within(screen.getByRole('alertdialog')).getByRole('button', {
      name: 'Cancel event',
    });
    confirm.focus();
    fireEvent.click(confirm);
    await settle();
    await act(async () => answer());
    const card = await screen.findByText('This event was cancelled.', {
      selector: '#event-cancelled p',
    });
    await waitFor(() => expect(card.parentElement).toHaveFocus());
    await settle();
    expect(texts).toEqual(['This event was cancelled.']);
  });

  it('says once that signup opened, and nothing while it counts down', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const { region } = await meetup(spotsFor(), {
      signupOpensAt: new Date(Date.now() + 5_000).toISOString(),
    });
    const texts = heard(region);

    await advance(3_000);
    expect(screen.getByRole('timer')).toHaveTextContent(/Signup opens in/);
    expect(texts).toEqual([]);
    await advance(3_000);
    expect(screen.getByRole('button', { name: 'Join' })).toBeEnabled();
    expect(texts).toEqual(['Signup is open.']);
  });

  it('says the meetup has started', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { region } = await meetup(spotsFor(), {
      startsAt: new Date(Date.now() + 5_000).toISOString(),
    });
    expect(region).toBeEmptyDOMElement();
    await advance(7_000);
    expect(region).toHaveTextContent('Signup is closed because the event has started.');
  });

  it('says the offer ran out, and then a new offer', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { region, poll } = await meetup(offered(0.1));

    await advance(8_000);
    expect(region).toHaveTextContent('Your offer expired.');
    await poll(spotsFor());
    expect(region).toHaveTextContent('Your offer expired.');
    await poll(offered());
    expect(region).toHaveTextContent(/^A spot is held for you\. Accept before/);
  });

  it('announces a move up the waitlist at most once a minute, with the latest place', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { region, poll } = await meetup(waitlisted(9));
    const texts = heard(region);
    const place = (n: number) => `You’re waitlisted, number ${n} in line.`;

    await poll(waitlisted(8));
    expect(texts).toEqual([place(8)]);
    await poll(waitlisted(7));
    await advance(20_000);
    await poll(waitlisted(6));
    await advance(30_000);
    expect(texts).toEqual([place(8)]);
    await advance(15_000);
    expect(texts).toEqual([place(8), place(6)]);
  });

  it.each([
    ['CONFIRMED', spotsFor({ myStatus: 'CONFIRMED' }), 'Joined', 'You’ve joined.'],
    ['WAITLISTED', waitlisted(2), 'Waitlisted #2', 'You’re waitlisted, number 2 in line.'],
  ] as const)(
    'after Join (%s) leaves it to the focus, and says it where the focus didn’t move',
    async (status, after, shown, words) => {
      const pressed = await meetup(spotsFor(), {}, (call, set) => {
        if (call.method !== 'POST') return undefined;
        set(after);
        return envelope('RSVP', { status, position: after.myPosition });
      });
      const quiet = heard(pressed.region);
      const button = screen.getByRole('button', { name: 'Join' });
      button.focus();
      fireEvent.click(button);
      await waitFor(() => expect(screen.getByText(shown)).toHaveFocus());
      await settle();
      expect(quiet).toEqual([]);

      // Leaving puts Join back, and isn't news: signup didn't just open.
      await pressed.poll(spotsFor());
      expect(quiet).toEqual([]);

      // As in Safari, where a press doesn't focus the button. Asked again, so it is news.
      fireEvent.click(screen.getByRole('button', { name: 'Join' }));
      await waitFor(() => expect(pressed.region).toHaveTextContent(words));
    },
  );

  it('says the offer ran out when Accept was too late, though the focus moves to Join', async () => {
    let answer = () => {};
    const { region } = await meetup(offered(), {}, (call, set) => {
      if (call.method !== 'POST') return undefined;
      // Held back, so the page shows the button waiting, as it does over a network.
      return new Promise<Response>((resolve) => {
        answer = () => {
          set(spotsFor());
          resolve(
            jsonResponse(
              {
                responseType: 'ERROR',
                body: { errorType: 'OFFER_EXPIRED', errorMessage: 'x', correlationId: 'c-1' },
              },
              409,
            ),
          );
        };
      }) as unknown as Response;
    });
    const button = screen.getByRole('button', { name: 'Accept spot' });
    button.focus();
    fireEvent.click(button);
    await settle();
    await act(async () => answer());

    await waitFor(() => expect(screen.getByRole('button', { name: 'Join' })).toHaveFocus());
    expect(region).toHaveTextContent('Your offer expired.');
  });
});

describe('a confirmation', () => {
  it('has its text as its description', async () => {
    await meetup(spotsFor({ myStatus: 'CONFIRMED' }));
    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription(
      /You’ll give up your spot.*back of the waitlist\./,
    );
  });
});

describe('people search', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  const circle = { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', name: 'Crew' };

  async function search() {
    let members: Schemas['PersonResponse'][] = [];
    signedIn((call) => {
      if (call.path === `/api/circles/${circle.id}`)
        return envelope('CIRCLE', { ...circle, members });
      if (call.method === 'PUT') {
        members = [ada];
        return new Response(null, { status: 204 });
      }
      if (call.path.startsWith('/api/people')) {
        const q = new URL(call.path, 'http://localhost').searchParams.get('q');
        return envelope('PERSON_LIST', { people: q === 'ad' ? [ada, adele] : [] });
      }
      return undefined;
    });
    renderApp(`/circles/${circle.id}`);
    const field = await screen.findByRole('searchbox', { name: 'Search by name' });
    // The hint is in the region's own wrapper.
    const region = within(screen.getByText(/Type at least/).parentElement!).getByRole('status');
    const type = async (value: string) => {
      fireEvent.change(field, { target: { value } });
      await advance(400);
    };
    return { field, region, type };
  }

  it('says how many it found, or no one, once the typing pauses', async () => {
    const { field, region, type } = await search();
    expect(region).toBeEmptyDOMElement();

    await type('ad');
    expect(region).toHaveTextContent('2 people found.');
    // Still typing: the count of the last search isn't repeated.
    fireEvent.change(field, { target: { value: 'adz' } });
    expect(region).toBeEmptyDOMElement();
    await advance(400);
    expect(region).toHaveTextContent('No one found.');
  });

  it('says who was added', async () => {
    const { region, type } = await search();
    await type('ad');
    fireEvent.click(screen.getByRole('button', { name: `Add ${isolate('Ada')}` }));
    await waitFor(() => expect(region).toHaveTextContent(`Added ${isolate('Ada')}.`));
  });
});
