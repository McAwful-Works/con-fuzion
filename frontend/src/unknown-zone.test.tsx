import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { components } from './api/schema';
import { clock, utcToZonedLocal } from './features/events/time';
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

type Schemas = components['schemas'];
type EventBody = Schemas['EventResponse'];

// #228. No engine knows this zone. jsdom's Node knows `SystemV/EST5`, which Safari and Firefox don't.
const UNKNOWN = 'Nope/Nowhere';
const NOTE =
  /^Shown in your time zone: this browser doesn’t know the meetup’s zone \(Nope\/Nowhere\)\.$/;

const HOUR = 3_600_000;
// Two days from now, at a time that isn't one of the form's quick times in Chicago (the viewer's
// zone, from `me`), and with seconds, which the form doesn't show.
const START = new Date(Date.now() + 2 * 24 * HOUR);
START.setUTCHours(21, 30, 30, 0);

const known: EventBody = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  title: 'Cosplay photo walk',
  description: null,
  location: 'Hall B fountain',
  confirmWindowMinutes: 30,
  locationHidden: false,
  locationVisibility: 'VIEWERS',
  tag: null,
  host: { id: me.id, displayName: 'Con Goer', avatarUrl: me.avatarUrl },
  hiddenReason: null,
  isHost: true,
  myStatus: 'CONFIRMED',
  status: 'PUBLISHED',
  audience: [{ type: 'FRIENDS', label: null, guildId: null, circleId: null, userId: null }],
  capacity: 8,
  spotsLeft: 3,
  visibleBecause: null,
  signupOpensAt: null,
  startsAt: new Date(START.getTime() - 3 * HOUR).toISOString(),
  endsAt: null,
  timeZone: 'Asia/Tokyo',
};

const lost: EventBody = {
  ...known,
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  title: 'Retro swap meet',
  startsAt: START.toISOString(),
  timeZone: UNKNOWN,
};

/** The start as it shows in the viewer's zone, with the zone's name: "3:30 PM CST". */
const inChicago = clock(lost.startsAt, 'America/Chicago', true);

const page = (events: EventBody[]) => envelope('EVENT_PAGE', { events, nextCursor: null });

function signedIn(extra: (call: RecordedCall) => Response | undefined = () => undefined) {
  return mockApi((call) => {
    const custom = extra(call);
    if (custom) return custom;
    if (call.path === '/api/me') return envelope('ME', me);
    if (call.path === '/api/me/guilds') return envelope('GUILD_LIST', { guilds });
    if (call.path === '/api/circles') return envelope('CIRCLE_LIST', { circles: [] });
    if (call.path.startsWith('/api/notifications'))
      return envelope('NOTIFICATION_PAGE', { items: [], nextCursor: null, unreadCount: 0 });
    if (call.path.startsWith('/api/events?scope=')) return page([known, lost]);
    if (call.path.endsWith('/spots'))
      return envelope('SPOTS', {
        capacity: 8,
        confirmed: 5,
        waitlisted: 0,
        spotsLeft: 3,
        myStatus: 'CONFIRMED',
        myPosition: null,
        offerExpiresAt: null,
      });
    if (call.path.endsWith('/attendees'))
      return envelope('ATTENDEES', { confirmed: [], offered: [], waitlist: [] });
    if (call.path === `/api/events/${lost.id}`) return envelope('EVENT', lost);
    if (call.path === '/api/push/key') return jsonResponse(errorEnvelope, 404);
    return undefined;
  });
}

/** The list item a title is in. */
const itemOf = (title: string) => screen.getAllByText(title)[0]!.closest('li')!;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('an event in a time zone this browser doesn’t know', () => {
  it('shows on Discover in your zone with the note, next to the other events', async () => {
    onDesktop();
    signedIn();
    renderApp('/');

    await screen.findAllByText(lost.title);
    // Its card, and "Next up for you" beside the feed.
    const notes = screen.getAllByText(NOTE);
    expect(notes).toHaveLength(2);
    expect(itemOf(lost.title)).toHaveTextContent(inChicago);
    expect(within(itemOf(known.title)).queryByText(NOTE)).toBeNull();
    expect(itemOf(known.title)).toHaveTextContent(clock(known.startsAt, 'Asia/Tokyo', true));
  });

  it('shows on its page in your zone, with the note', async () => {
    signedIn();
    renderApp(`/events/${lost.id}`);

    const details = await screen.findByRole('region', { name: 'Event details' });
    expect(within(details).getByText(NOTE)).toBeInTheDocument();
    expect(details).toHaveTextContent(inChicago);
    expect(within(details).queryByText(/Your time/)).toBeNull();
  });

  it('shows in My plans in your zone with the note, next to the other plans', async () => {
    signedIn();
    renderApp('/plans');

    await screen.findAllByText(lost.title);
    expect(itemOf(lost.title)).toHaveTextContent(inChicago);
    expect(within(itemOf(lost.title)).getByText(NOTE)).toBeInTheDocument();
    expect(within(itemOf(known.title)).getByText(known.location!)).toBeInTheDocument();
    expect(within(itemOf(known.title)).queryByText(NOTE)).toBeNull();
  });

  it('shows in My plans’ calendar, next to the other plans', async () => {
    signedIn();
    renderApp('/plans?view=calendar');

    const day = await screen.findByRole('region', { name: /meetups/ });
    expect(within(day).getByText(lost.title)).toBeInTheDocument();
    expect(within(day).getByText(known.title)).toBeInTheDocument();
    expect(within(day).getAllByText(NOTE)).toHaveLength(1);
  });

  it('opens the edit form in your zone with the note, and keeps its zone on a save', async () => {
    onDesktop();
    const calls = signedIn();
    renderApp(`/events/${lost.id}/edit`);

    expect(await screen.findByText(NOTE)).toBeInTheDocument();
    expect(screen.getByLabelText('Starts')).toHaveValue(
      utcToZonedLocal(lost.startsAt, 'America/Chicago'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    const sent = calls.find((c) => c.method === 'PATCH')!.body as Schemas['EventRequest'];
    expect(sent.timeZone).toBe(UNKNOWN);
    expect(sent.startsAt).toBe(lost.startsAt);
  });

  it('changes nothing when the host picks the meetup’s own zone again', async () => {
    onDesktop();
    signedIn();
    renderApp(`/events/${lost.id}/edit`);

    const zone = await screen.findByRole('combobox', { name: 'Time zone' });
    fireEvent.click(zone);
    // With nothing typed, the first option is the current zone.
    fireEvent.keyDown(zone, { key: 'Enter' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByText(NOTE)).toBeInTheDocument();
    expect(screen.getByLabelText('Starts')).toHaveValue(
      utcToZonedLocal(lost.startsAt, 'America/Chicago'),
    );
  });

  it('keeps the meetup’s start when the host picks a zone for it', async () => {
    onDesktop();
    const calls = signedIn();
    renderApp(`/events/${lost.id}/edit`);

    const zone = await screen.findByRole('combobox', { name: 'Time zone' });
    fireEvent.change(zone, { target: { value: 'tokyo' } });
    fireEvent.keyDown(zone, { key: 'Enter' });
    expect(screen.queryByText(NOTE)).toBeNull();
    // The same instant, now read in Tokyo.
    expect(screen.getByLabelText('Starts')).toHaveValue(
      utcToZonedLocal(lost.startsAt, 'Asia/Tokyo'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    const sent = calls.find((c) => c.method === 'PATCH')!.body as Schemas['EventRequest'];
    expect(sent.timeZone).toBe('Asia/Tokyo');
    // The form holds whole minutes, so a picked zone drops the seconds, as any zone change does.
    expect(sent.startsAt).toBe(new Date(START.getTime() - 30_000).toISOString());
  });

  it('asks for another zone when the meetup’s own is one the server refuses', async () => {
    onDesktop();
    const calls = signedIn((call) =>
      call.path === `/api/events/${lost.id}`
        ? envelope('EVENT', { ...lost, timeZone: 'SystemV/EST5' })
        : undefined,
    );
    renderApp(`/events/${lost.id}/edit`);

    fireEvent.click(await screen.findByRole('button', { name: 'Save changes' }));
    expect(
      await screen.findByText(
        'This meetup’s time zone (SystemV/EST5) can’t be used any more. Choose one from the list, such as America/Chicago.',
      ),
    ).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('shows in the Inbox in your zone with the note, next to the other notifications', async () => {
    const reminder = (id: number, timeZone: string): Schemas['NotificationResponse'] => ({
      id,
      type: 'EVENT_REMINDER',
      eventId: null,
      read: true,
      createdAt: new Date().toISOString(),
      payload: { eventTitle: `Meetup ${id}`, startsAt: lost.startsAt, timeZone },
    });
    signedIn((call) =>
      call.path.startsWith('/api/notifications')
        ? envelope('NOTIFICATION_PAGE', {
            items: [reminder(1, UNKNOWN), reminder(2, 'Asia/Tokyo')],
            nextCursor: null,
            unreadCount: 0,
          })
        : undefined,
    );
    renderApp('/inbox');

    const lostOne = (await screen.findByText(/“\u2068Meetup 1\u2069” starts soon/)).closest('li')!;
    expect(lostOne).toHaveTextContent(clock(lost.startsAt, 'America/Chicago', true, true));
    expect(within(lostOne).getByText(NOTE)).toBeInTheDocument();
    const other = screen.getByText(/“\u2068Meetup 2\u2069” starts soon/).closest('li')!;
    expect(other).toHaveTextContent(clock(lost.startsAt, 'Asia/Tokyo', true, true));
    expect(within(other).queryByText(NOTE)).toBeNull();
  });
});
