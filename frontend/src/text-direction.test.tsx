// What a person wrote is kept apart from our words (#270). jsdom doesn't order text, so these check
// what holds it apart; e2e/tests/text-direction.spec.mjs checks the order on screen.
import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { components } from './api/schema';
import { isolate } from './components/isolate';
import { describeNotification } from './features/notifications/describe';
import { envelope, me, mockApi, renderApp, wholeText } from './test-utils';

type Schemas = components['schemas'];

/** "Ada", ending in a "write backwards" character. */
const BACKWARDS = 'Ada\u202E';
/** A Hebrew name. */
const HEBREW = '\u05E2\u05D3\u05D4';
/** A name with a closer that would end the isolate around it, then "write backwards". */
const ESCAPING = 'Ada\u2069\u202E';

const person = (displayName: string): Schemas['PersonResponse'] => ({
  id: '11111111-1111-4111-8111-111111111111',
  displayName,
  avatarUrl: 'https://cdn.discordapp.com/embed/avatars/1.png',
});

const event = (title: string, host: string): Schemas['EventResponse'] => ({
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  title,
  description: title,
  location: 'Hall B',
  confirmWindowMinutes: 30,
  locationHidden: false,
  locationVisibility: 'VIEWERS',
  tag: null,
  host: person(host),
  hiddenReason: null,
  isHost: false,
  myStatus: 'NONE',
  status: 'PUBLISHED',
  audience: null,
  capacity: 8,
  spotsLeft: 3,
  visibleBecause: [{ type: 'GUILD', guildName: 'Test Con' }],
  signupOpensAt: null,
  startsAt: new Date(Date.now() + 48 * 3_600_000).toISOString(),
  endsAt: null,
  timeZone: 'America/Chicago',
});

function serve(body: (path: string) => Response | undefined) {
  mockApi(({ path }) => {
    if (path === '/api/me') return envelope('ME', me);
    if (path === '/api/me/guilds') return envelope('GUILD_LIST', { guilds: [] });
    if (path.startsWith('/api/notifications'))
      return envelope('NOTIFICATION_PAGE', { items: [], nextCursor: null, unreadCount: 0 });
    if (path.startsWith('/api/events?scope=attending'))
      return envelope('EVENT_PAGE', { events: [], nextCursor: null });
    return body(path);
  });
}

/** The `<bdi>` elements' texts inside `element`. */
const apart = (element: Element) =>
  [...element.querySelectorAll('bdi')].map((bdi) => bdi.textContent);

describe('a person’s words', () => {
  it.each([
    ['a right-to-left name', HEBREW, HEBREW],
    ['a name ending in "write backwards"', BACKWARDS, BACKWARDS],
    ['a name that would get out', ESCAPING, 'Ada\u202E'],
  ])('are apart from what follows on a card: %s', async (_what, host, shown) => {
    const title = '\u05DC\u05D5\u05D7 5';
    serve((path) =>
      path.startsWith('/api/events?scope=feed')
        ? envelope('EVENT_PAGE', { events: [event(title, host)], nextCursor: null })
        : undefined,
    );
    renderApp('/');

    // Before "·".
    const line = await screen.findByText(wholeText(`Hosted by ${shown} · Test Con`));
    expect(apart(line)).toEqual([shown, 'Test Con']);
    expect(screen.getByRole('heading', { name: title })).toHaveAttribute('dir', 'auto');
  });

  it('are apart in a list, its names and its confirmations', async () => {
    serve((path) =>
      path === '/api/friends'
        ? envelope('PERSON_LIST', { people: [person(BACKWARDS)] })
        : undefined,
    );
    renderApp('/people');

    const list = await screen.findByRole('list', { name: 'Your friends' });
    // Alone in its own element, which takes its direction from it.
    expect(within(list).getByText(BACKWARDS)).toHaveAttribute('dir', 'auto');
    const more = within(list).getByRole('button', {
      name: `More actions for ${isolate(BACKWARDS)}`,
    });
    fireEvent.click(more);
    fireEvent.click(screen.getByRole('button', { name: `Unfriend ${isolate(BACKWARDS)}` }));

    const dialog = screen.getByRole('alertdialog');
    const heading = within(dialog).getByRole('heading');
    expect(heading).toHaveTextContent(`Remove ${BACKWARDS} as a friend?`);
    expect(apart(heading)).toEqual([BACKWARDS]);
  });

  it('are apart in a sentence built as a string, before a number', () => {
    const said = describeNotification(
      {
        id: 1,
        type: 'EVENT_CHANGED',
        eventId: event('x', 'Ada').id,
        payload: {
          eventTitle: HEBREW,
          changes: ['START'],
          startsAt: '2030-01-02T03:04:00Z',
          timeZone: 'UTC',
        },
        read: false,
        createdAt: '2030-01-01T00:00:00Z',
      },
      0,
      false,
    );
    expect(said).toMatch(/^“\u2068\u05E2\u05D3\u05D4\u2069” changed: .*\d/);
  });

  it('give their own element and field their own direction', async () => {
    serve((path) =>
      path.startsWith('/api/events/')
        ? envelope('EVENT', { ...event(HEBREW, 'Ada'), isHost: true, audience: [] })
        : path.startsWith('/api/circles')
          ? envelope('CIRCLE_LIST', { circles: [] })
          : undefined,
    );
    renderApp(`/events/${event('x', 'Ada').id}/edit`);

    expect(await screen.findByLabelText('Title')).toHaveAttribute('dir', 'auto');
    expect(screen.getByLabelText('Description (optional)')).toHaveAttribute('dir', 'auto');
    expect(screen.getByLabelText('Location')).toHaveAttribute('dir', 'auto');
  });
});
