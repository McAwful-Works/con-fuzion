import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { components } from './api/schema';
import {
  envelope,
  errorEnvelope,
  guilds,
  jsonResponse,
  me,
  mockApi,
  onDesktop,
  renderApp,
  setConnection,
  type RecordedCall,
} from './test-utils';
import { isolate } from './components/isolate';

// A control that waits for its own request keeps the focus and ignores a second press. jsdom leaves the
// focus on a disabled button, so here "keeps it" also means "isn't `disabled`". e2e/tests/focus.spec.mjs
// checks a real browser.

type Schemas = components['schemas'];

const person = (n: number, displayName: string): Schemas['PersonResponse'] => ({
  id: `${n}${n}${n}${n}${n}${n}${n}${n}-1111-4111-8111-111111111111`,
  displayName,
  avatarUrl: 'https://cdn.discordapp.com/embed/avatars/1.png',
});
const ada = person(1, 'Ada');
const bo = person(2, 'Bo');
const cy = person(3, 'Cy');
const crew: Schemas['CircleResponse'] = { id: 'crew', name: 'Cosplay crew', members: [ada] };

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
const mine: Schemas['EventResponse'] = {
  ...walk,
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  title: 'My panel',
  host: { id: me.id, displayName: 'Con Goer', avatarUrl: me.avatarUrl },
  isHost: true,
  myStatus: 'CONFIRMED',
  audience: [{ type: 'FRIENDS', label: null, guildId: null, circleId: null, userId: null }],
};
const report: Schemas['ReportResponse'] = {
  id: 13,
  targetType: 'USER',
  targetId: bo.id,
  targetLabel: 'Bo',
  reason: 'HARASSMENT',
  note: null,
  status: 'OPEN',
  reporterId: ada.id,
  createdAt: '2026-11-20T10:00:00Z',
  handledAt: null,
  handledBy: null,
  resolutionNote: null,
};
const note: Schemas['NotificationResponse'] = {
  id: 9,
  type: 'FRIEND_ACCEPTED',
  eventId: null,
  payload: { friendId: ada.id },
  createdAt: '2026-11-20T10:00:00Z',
  read: true,
};

/** Everything the pages below read. `status` is how the viewer stands with the event. */
function reads({ path }: RecordedCall, status: Schemas['EventResponse']['myStatus']) {
  if (path === '/api/me') {
    return envelope('ME', { ...me, mfaEnabled: true, roles: ['USER', 'MODERATOR'] });
  }
  if (path === '/api/me/guilds') return envelope('GUILD_LIST', { guilds });
  if (path === '/api/friends') return envelope('PERSON_LIST', { people: [ada, bo] });
  if (path === '/api/blocks') return envelope('PERSON_LIST', { people: [cy] });
  if (path === '/api/circles') return envelope('CIRCLE_LIST', { circles: [crew] });
  if (path === '/api/circles/crew') return envelope('CIRCLE', crew);
  if (path.startsWith('/api/people')) return envelope('PERSON_LIST', { people: [ada, bo, cy] });
  if (path.startsWith('/api/friends/invites/')) {
    return envelope('INVITE_PREVIEW', { expiresAt: '2030-01-02T03:04:05Z', inviter: ada });
  }
  if (path.endsWith('/spots')) {
    return envelope('SPOTS', {
      capacity: 10,
      confirmed: 3,
      waitlisted: 0,
      spotsLeft: 7,
      myStatus: status,
      myPosition: null,
      offerExpiresAt: status === 'OFFERED' ? new Date(Date.now() + HOUR).toISOString() : null,
    });
  }
  if (path.endsWith('/attendees')) return envelope('ATTENDEES', { confirmed: [mine.host, ada] });
  if (path === `/api/events/${mine.id}`) return envelope('EVENT', mine);
  if (path.startsWith('/api/events/')) return envelope('EVENT', { ...walk, myStatus: status });
  // My plans reads every page there is.
  if (path.includes('scope=attending'))
    return envelope('EVENT_PAGE', { events: [], nextCursor: null });
  if (path.startsWith('/api/events')) {
    return envelope('EVENT_PAGE', { events: [walk], nextCursor: 'more' });
  }
  if (path.startsWith('/api/notifications')) {
    return envelope('NOTIFICATION_PAGE', { items: [note], nextCursor: 'more', unreadCount: 0 });
  }
  if (path === '/api/admin/reports/13') return envelope('REPORT', report);
  if (path.startsWith('/api/admin/reports')) {
    return envelope('REPORT_PAGE', { items: [report], nextCursor: 'more' });
  }
  return undefined;
}

const button = (name: string | RegExp) => screen.findByRole('button', { name });
const press = async (name: string | RegExp) => fireEvent.click(await button(name));
const inDialog = (name: string) =>
  within(screen.getByRole('alertdialog')).getByRole('button', { name });
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

interface Case {
  at: string;
  /** What the control sends, as `METHOD path`. */
  sends: string | RegExp;
  /** Gets to the control, and returns it. */
  find: () => Promise<HTMLElement>;
  status?: Schemas['EventResponse']['myStatus'];
  desktop?: boolean;
}

const ACTION: Record<string, Case> = {
  Join: {
    at: `/events/${walk.id}`,
    sends: `POST /api/events/${walk.id}/rsvp`,
    find: () => button('Join'),
  },
  'Accept spot': {
    at: `/events/${walk.id}`,
    status: 'OFFERED',
    sends: `POST /api/events/${walk.id}/rsvp/accept`,
    find: () => button('Accept spot'),
  },
  'a confirmation (Leave)': {
    at: `/events/${walk.id}`,
    status: 'CONFIRMED',
    sends: `DELETE /api/events/${walk.id}/rsvp`,
    find: async () => {
      await press('Leave');
      return inDialog('Leave');
    },
  },
  'a confirmation in a row (Remove)': {
    at: `/events/${mine.id}`,
    sends: `DELETE /api/events/${mine.id}/rsvps/${ada.id}`,
    find: async () => {
      await press(`Remove ${isolate('Ada')}`);
      return inDialog('Remove');
    },
  },
  'a server switch': {
    at: '/onboarding',
    sends: `PUT /api/me/guilds/${guilds[0]!.id}`,
    find: () => screen.findByRole('switch', { name: new RegExp(guilds[0]!.name) }),
  },
  'Turn on all': {
    at: '/onboarding',
    sends: 'PUT /api/me/guilds',
    find: () => screen.findByRole('switch', { name: 'Turn on all' }),
  },
  'Add, in people search': {
    at: '/circles/crew',
    sends: `PUT /api/circles/crew/members/${bo.id}`,
    find: async () => {
      fireEvent.change(await screen.findByLabelText('Search by name'), {
        target: { value: 'any' },
      });
      return button(`Add ${isolate('Bo')}`);
    },
  },
  Unblock: {
    at: '/people?tab=blocked',
    sends: `DELETE /api/blocks/${cy.id}`,
    find: () => button(`Unblock ${isolate('Cy')}`),
  },
  'Make an invite link': {
    at: '/people',
    sends: 'POST /api/friends/invites',
    find: async () => {
      await press('Add a friend');
      return button('Make an invite link');
    },
  },
  'accepting an invite': {
    at: '/invite/AbCdEfGhIjKlMnOpQrStUv',
    sends: 'POST /api/friends/invites/AbCdEfGhIjKlMnOpQrStUv/accept',
    find: () => button('Accept'),
  },
  'Load more, on Discover': {
    at: '/',
    sends: /^GET \/api\/events\?.*cursor=more/,
    find: () => button('Load more'),
  },
  'Load more, in the inbox': {
    at: '/inbox',
    sends: /^GET \/api\/notifications\?.*cursor=more/,
    find: () => button('Load more'),
  },
  'Load more, in moderation': {
    at: '/admin',
    sends: /^GET \/api\/admin\/reports\?.*cursor=more/,
    find: () => button('Load more'),
  },
  'Sign out': { at: '/you', sends: 'POST /api/auth/logout', find: () => button('Sign out') },
  'Sign out everywhere': {
    at: '/you',
    sends: 'POST /api/auth/logout-everywhere',
    find: () => button('Sign out everywhere'),
  },
  'the new circle form': {
    at: '/people?tab=circles',
    sends: 'POST /api/circles',
    find: async () => {
      const create = await button('Create circle');
      type('Circle name', 'Game night');
      return create;
    },
  },
  'the meetup form, on desktop': {
    at: `/events/${mine.id}/edit`,
    desktop: true,
    sends: `PATCH /api/events/${mine.id}`,
    find: () => button('Save changes'),
  },
  'the meetup form, on a phone': {
    at: `/events/${mine.id}/edit`,
    sends: `PATCH /api/events/${mine.id}`,
    find: async () => {
      for (const next of ['When', 'Spots', 'Who can see this', 'Review'])
        await press(`Next: ${next}`);
      return button('Save changes');
    },
  },
  'the report form': {
    at: `/events/${walk.id}`,
    sends: 'POST /api/reports',
    find: async () => {
      await press('Report event');
      fireEvent.click(screen.getByRole('radio', { name: 'Inappropriate' }));
      return button('Send report');
    },
  },
  'a moderation form': {
    at: '/admin/reports/13',
    sends: 'POST /api/admin/reports/13/resolve',
    find: async () => {
      await press('Resolve report');
      fireEvent.click(screen.getByRole('radio', { name: 'Dismissed' }));
      return button('Resolve');
    },
  },
};

const line = ({ method, path }: RecordedCall) => `${method} ${path}`;

/** Opens a case's page with its request held back until `fail`, and gets to its control. */
async function open({ at, sends, find, status = 'NONE', desktop }: Case) {
  if (desktop) onDesktop();
  const matches = (call: RecordedCall) =>
    typeof sends === 'string' ? line(call) === sends : sends.test(line(call));
  let fail = () => {};
  const calls = mockApi((call) => {
    if (!matches(call)) return reads(call, status);
    // `mockApi` awaits what it's given.
    return new Promise<Response>((resolve) => {
      fail = () => resolve(jsonResponse(errorEnvelope, 500));
    }) as unknown as Response;
  });
  if (at.startsWith('/admin')) await import('./features/admin/AdminArea');
  renderApp(at);
  const control = await find();
  return { control, sent: () => calls.filter(matches), fail: () => act(async () => fail()) };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  sessionStorage.clear();
  localStorage.clear();
});

describe('a control that is saving', () => {
  it.each(Object.entries(ACTION))('%s keeps the focus, and sends once', async (_, action) => {
    const { control, sent, fail } = await open(action);
    control.focus();
    fireEvent.click(control);
    await waitFor(() => expect(control).toHaveAttribute('aria-disabled', 'true'));

    expect(control).not.toHaveAttribute('disabled');
    expect(control).toHaveFocus();
    fireEvent.click(control);
    // Enter in one of a form's fields submits it without the button.
    const form = control.closest('form');
    if (form) fireEvent.submit(form);
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
    expect(sent()).toHaveLength(1);

    // It's still there after a failure, with the focus, and works again.
    await fail();
    await waitFor(() => expect(control).not.toHaveAttribute('aria-disabled', 'true'));
    expect(control).toHaveFocus();
    fireEvent.click(control);
    await waitFor(() => expect(sent()).toHaveLength(2));
  });

  it('holds the way out of a confirmation too', async () => {
    const { control } = await open(ACTION['a confirmation (Leave)']!);
    fireEvent.click(control);
    const stay = inDialog('Stay');
    await waitFor(() => expect(stay).toHaveAttribute('aria-disabled', 'true'));

    expect(stay).not.toHaveAttribute('disabled');
    fireEvent.click(stay);
    fireEvent.keyDown(stay, { key: 'Escape' });
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  it('holds a phone form’s Back', async () => {
    const { control } = await open(ACTION['the meetup form, on a phone']!);
    fireEvent.click(control);
    const back = await button('Back to Who can see this');
    await waitFor(() => expect(back).toHaveAttribute('aria-disabled', 'true'));

    expect(back).not.toHaveAttribute('disabled');
    fireEvent.click(back);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Look good?');
  });

  it('holds the other server switches while all are saved, and all while one is', async () => {
    const all = await open(ACTION['Turn on all']!);
    const one = screen.getByRole('switch', { name: new RegExp(guilds[0]!.name) });
    fireEvent.click(all.control);
    await waitFor(() => expect(one).toHaveAttribute('aria-disabled', 'true'));
    // `reads` answers no PUT, so sending one would show an error.
    fireEvent.click(one);
    await all.fail();
    expect(screen.queryByText(/Couldn’t save that change/)).toBeNull();
    expect(one).not.toBeChecked();
    cleanup();

    const single = await open(ACTION['a server switch']!);
    fireEvent.click(single.control);
    const bulk = screen.getByRole('switch', { name: 'Turn on all' });
    await waitFor(() => expect(bulk).toHaveAttribute('aria-disabled', 'true'));
    expect(bulk).not.toHaveAttribute('disabled');
    fireEvent.click(bulk);
    await single.fail();
    await waitFor(() => expect(bulk).not.toHaveAttribute('aria-disabled'));
    expect(bulk).not.toBeChecked();
  });

  it('is pressed once by holding Enter', async () => {
    const { control } = await open(ACTION['a server switch']!);
    // What a browser asks before it presses the button: false is no.
    expect(fireEvent.keyDown(control, { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(control, { key: 'Enter', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(control, { key: 'Tab', repeat: true })).toBe(true);
  });

  it('holds Remove in a circle member’s menu', async () => {
    const { control, sent } = await open({
      at: '/circles/crew',
      sends: `DELETE /api/circles/crew/members/${ada.id}`,
      find: () => button(`More actions for ${isolate('Ada')}`),
    });
    fireEvent.click(control);
    await press(`Remove ${isolate('Ada')} from ${isolate('Cosplay crew')}`);
    expect(control).toHaveFocus();
    fireEvent.click(control);
    const remove = await button(`Remove ${isolate('Ada')} from ${isolate('Cosplay crew')}`);
    await waitFor(() => expect(remove).toHaveAttribute('aria-disabled', 'true'));

    fireEvent.click(remove);
    expect(remove).toBeInTheDocument();
    expect(sent()).toHaveLength(1);
  });
});

describe('a control that can’t be used for another reason stays `disabled`', () => {
  it('a circle form with nothing typed', async () => {
    await open({ ...ACTION['the new circle form']!, find: () => button('Create circle') });
    expect(await button('Create circle')).toHaveAttribute('disabled');
  });

  it.each(['Join', 'Accept spot'])('%s with no connection', async (name) => {
    const { control } = await open(ACTION[name]!);
    expect(control).not.toHaveAttribute('disabled');
    act(() => setConnection(false));
    expect(control).toHaveAttribute('disabled');
    act(() => setConnection(true));
  });
});

/** Serves the pages below from `reads`, but for what `extra` answers. */
function serve(
  extra: (call: RecordedCall) => Response | Promise<Response> | undefined,
  status: () => Schemas['EventResponse']['myStatus'] = () => 'NONE',
) {
  return mockApi((call) => (extra(call) ?? reads(call, status())) as Response | undefined);
}

const done = () => new Response(null, { status: 204 });
/** Presses something the way a keyboard does: it has the focus first. */
function pressKey(control: HTMLElement) {
  control.focus();
  fireEvent.click(control);
}
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 30)));

/** Opens a "…" menu and picks from it, by keyboard. */
async function choose(name: string, action: string) {
  pressKey(await button(`More actions for ${isolate(name)}`));
  pressKey(await button(action));
}

describe('cancelling a confirmation', () => {
  const event = `/events/${walk.id}`;
  it.each<[string, string, Schemas['EventResponse']['myStatus'], string, string?]>([
    ['Leave', event, 'CONFIRMED', 'Leave'],
    ['Decline', event, 'OFFERED', 'Decline'],
    ['Cancel event', `/events/${mine.id}`, 'CONFIRMED', 'Cancel event'],
    ['Delete circle', '/circles/crew', 'NONE', 'Delete circle'],
    ['Remove a guest', `/events/${mine.id}`, 'CONFIRMED', `Remove ${isolate('Ada')}`],
    ['Block', '/people', 'NONE', `More actions for ${isolate('Ada')}`, `Block ${isolate('Ada')}`],
    [
      'Remove friend',
      '/people',
      'NONE',
      `More actions for ${isolate('Ada')}`,
      `Unfriend ${isolate('Ada')}`,
    ],
  ])(
    '%s: the focus goes back to the button that opened it',
    async (_, at, status, opener, item) => {
      serve(
        () => undefined,
        () => status,
      );
      renderApp(at);
      for (const way of ['button', 'Escape'] as const) {
        pressKey(await button(opener));
        if (item) pressKey(await button(item));
        const panel = within(screen.getByRole('alertdialog'));
        const safe = panel.getAllByRole('button')[0]!;
        expect(safe).toHaveFocus();
        if (way === 'button') fireEvent.click(safe);
        else fireEvent.keyDown(safe, { key: 'Escape' });
        await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
        await waitFor(() => expect(screen.getByRole('button', { name: opener })).toHaveFocus());
      }
    },
  );
});

describe('when a press takes away what had the focus', () => {
  /** The event page, where the viewer's status becomes `to` once the write is answered. */
  function rsvp(
    from: Schemas['EventResponse']['myStatus'],
    to: Schemas['EventResponse']['myStatus'],
  ) {
    let status = from;
    let answer = () => {};
    serve(
      ({ method }) =>
        method === 'GET'
          ? undefined
          : new Promise<Response>((resolve) => {
              answer = () => {
                status = to;
                resolve(to === 'NONE' ? done() : envelope('RSVP', { status: to, position: null }));
              };
            }),
      () => status,
    );
    renderApp(`/events/${walk.id}`);
    return {
      answer: () => act(async () => answer()),
      /** The server's own change, seen by the next poll. */
      change: async () => {
        status = to;
        await act(async () => window.dispatchEvent(new Event('visibilitychange')));
      },
    };
  }

  it.each<
    [string, Schemas['EventResponse']['myStatus'], Schemas['EventResponse']['myStatus'], string]
  >([
    ['Join', 'NONE', 'CONFIRMED', 'Joined'],
    ['Join', 'NONE', 'WAITLISTED', 'Waitlisted'],
    ['Accept spot', 'OFFERED', 'CONFIRMED', 'Joined'],
  ])('%s from %s: the focus goes to the new state, %s', async (name, from, to, state) => {
    const { answer } = rsvp(from, to);
    pressKey(await button(name));
    await settle();
    await answer();
    await waitFor(() => expect(screen.getByText(state)).toHaveFocus());
  });

  it.each<[string, Schemas['EventResponse']['myStatus']]>([
    ['Leave', 'CONFIRMED'],
    ['Leave', 'WAITLISTED'],
    ['Decline', 'OFFERED'],
  ])('%s from %s: the focus goes to Join', async (name, from) => {
    const { answer } = rsvp(from, 'NONE');
    pressKey(await button(name));
    pressKey(inDialog(name));
    await settle();
    await answer();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Join' })).toHaveFocus());
  });

  it('a Leave that fails, then Stay: back to Leave', async () => {
    serve(
      ({ method }) => (method === 'DELETE' ? jsonResponse(errorEnvelope, 500) : undefined),
      () => 'CONFIRMED',
    );
    renderApp(`/events/${walk.id}`);
    pressKey(await button('Leave'));
    pressKey(inDialog('Leave'));
    await within(screen.getByRole('alertdialog')).findByRole('alert');
    pressKey(inDialog('Stay'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Leave' })).toHaveFocus());
  });

  it('leaves someone who moved on while Join was saving where they are', async () => {
    const { answer } = rsvp('NONE', 'CONFIRMED');
    pressKey(await button('Join'));
    await settle();
    const elsewhere = await button('Report event');
    elsewhere.focus();
    await answer();
    await screen.findByText('Joined');
    await settle();
    expect(elsewhere).toHaveFocus();
  });

  it('moves nobody when the change is the server’s', async () => {
    const { change } = rsvp('WAITLISTED', 'CONFIRMED');
    (await button('Leave')).focus();
    await change();
    await screen.findByText('Joined');
    await settle();
    expect(screen.getByText('Joined')).not.toHaveFocus();
  });

  /** One of the lists of people, whose `leaves` go once a write is answered. */
  interface Rows {
    at: string;
    list: string | RegExp;
    heading: string | RegExp;
    act: (name: string) => Promise<void>;
  }
  const confirm = (name: string) => pressKey(inDialog(name));
  const ROWS: Record<string, Rows> = {
    'removing a friend': {
      at: '/people',
      list: 'Your friends',
      heading: 'People',
      act: async (name) => {
        await choose(name, `Unfriend ${isolate(name)}`);
        confirm('Remove friend');
      },
    },
    'blocking a friend': {
      at: '/people',
      list: 'Your friends',
      heading: 'People',
      act: async (name) => {
        await choose(name, `Block ${isolate(name)}`);
        confirm('Block');
      },
    },
    'reporting and blocking a friend': {
      at: '/people',
      list: 'Your friends',
      heading: 'People',
      act: async (name) => {
        await choose(name, `Report ${isolate(name)}`);
        fireEvent.click(screen.getByRole('radio', { name: 'Inappropriate' }));
        fireEvent.click(screen.getByRole('checkbox', { name: /Also block/ }));
        pressKey(await button('Send report'));
        pressKey(await button('Close'));
      },
    },
    unblocking: {
      at: '/people?tab=blocked',
      list: 'Blocked people',
      heading: 'People',
      act: async (name) => pressKey(await button(`Unblock ${isolate(name)}`)),
    },
    'removing from a circle': {
      at: '/circles/crew',
      list: 'Members',
      heading: 'Members',
      act: (name) => choose(name, `Remove ${isolate(name)} from ${isolate('Cosplay crew')}`),
    },
    'blocking a circle member': {
      at: '/circles/crew',
      list: 'Members',
      heading: 'Members',
      act: async (name) => {
        await choose(name, `Block ${isolate(name)}`);
        confirm('Block');
      },
    },
    'removing a guest': {
      at: `/events/${mine.id}`,
      list: /^Going/,
      heading: /^Going/,
      act: async (name) => {
        pressKey(await button(`Remove ${isolate(name)}`));
        confirm('Remove');
      },
    },
  };

  /** Serves `people` as every list, and drops `gone` from them at the next write. */
  function people(gone: Schemas['PersonResponse'], list = [ada, bo]) {
    let left = list;
    let answer = () => {};
    let held = false;
    serve(({ method, path }) => {
      if (method !== 'GET') {
        const answered = path === '/api/reports' ? envelope('REPORT_RECEIVED', {}) : done();
        if (!held) {
          left = list.filter((p) => p !== gone);
          return answered;
        }
        return new Promise<Response>((resolve) => {
          answer = () => {
            left = list.filter((p) => p !== gone);
            resolve(answered);
          };
        });
      }
      if (path === '/api/friends' || path === '/api/blocks') {
        return envelope('PERSON_LIST', { people: left });
      }
      if (path === '/api/circles/crew') return envelope('CIRCLE', { ...crew, members: left });
      if (path.endsWith('/attendees')) {
        return envelope('ATTENDEES', {
          confirmed: [mine.host, ...left],
          offered: [],
          waitlist: [],
        });
      }
      return undefined;
    });
    return {
      hold: () => (held = true),
      answer: () => act(async () => answer()),
      drop: () => (left = list.filter((p) => p !== gone)),
    };
  }
  const row = (list: string | RegExp, name: string) =>
    within(screen.getByRole('list', { name: list }))
      .getByText(name)
      .closest('li');

  it.each(Object.entries(ROWS))('%s: the focus goes to the next row', async (_, rows) => {
    people(ada);
    renderApp(rows.at);
    await rows.act('Ada');
    await waitFor(() => expect(row(rows.list, 'Bo')).toHaveFocus());
    expect(within(screen.getByRole('list', { name: rows.list })).queryByText('Ada')).toBeNull();
  });

  it.each(Object.entries(ROWS))('%s, the last: to the list’s heading', async (_, rows) => {
    people(bo);
    renderApp(rows.at);
    await rows.act('Bo');
    await waitFor(() => expect(screen.getByRole('heading', { name: rows.heading })).toHaveFocus());
  });

  it('to the heading as well when nobody is left', async () => {
    people(cy, [cy]);
    renderApp('/people?tab=blocked');
    pressKey(await button(`Unblock ${isolate('Cy')}`));
    await screen.findByText('You haven’t blocked anyone.');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'People' })).toHaveFocus());
  });

  it.each(Object.entries(ROWS).filter(([name]) => !name.startsWith('reporting')))(
    '%s: someone who moved on meanwhile stays where they are',
    async (_, rows) => {
      const { hold, answer } = people(ada);
      hold();
      renderApp(rows.at);
      await rows.act('Ada');
      await settle();
      const other = within(row(rows.list, 'Bo')!).getAllByRole('button')[0]!;
      other.focus();
      await answer();
      await waitFor(() =>
        expect(within(screen.getByRole('list', { name: rows.list })).queryByText('Ada')).toBeNull(),
      );
      await settle();
      expect(other).toHaveFocus();
    },
  );

  it('moves nobody when it’s the server that takes the row away', async () => {
    const { drop } = people(ada);
    renderApp('/people');
    (await button(`More actions for ${isolate('Ada')}`)).focus();
    drop();
    await act(async () => window.dispatchEvent(new Event('visibilitychange')));
    await waitFor(() => expect(screen.queryByText('Ada')).toBeNull());
    await settle();
    expect(document.body).toHaveFocus();
  });

  describe('Add, in people search', () => {
    /** A circle that gains whoever is added. */
    async function search() {
      const members = [ada];
      serve(({ method, path }) => {
        if (method === 'PUT') {
          members.push(path.endsWith(bo.id) ? bo : cy);
          return done();
        }
        return path === '/api/circles/crew' ? envelope('CIRCLE', { ...crew, members }) : undefined;
      });
      renderApp('/circles/crew');
      const field = await screen.findByLabelText('Search by name');
      fireEvent.change(field, { target: { value: 'any' } });
      return field;
    }

    it('by keyboard: to the search field, where Enter again adds nobody', async () => {
      const field = await search();
      pressKey(await button(`Add ${isolate('Bo')}`));
      await waitFor(() => expect(field).toHaveFocus());
      expect(screen.getByRole('button', { name: `Add ${isolate('Cy')}` })).toBeInTheDocument();
    });

    it('by a tap: to the next Add, or the field after the last', async () => {
      const field = await search();
      const tap = async (name: string) => {
        const add = await button(name);
        add.focus();
        fireEvent.click(add, { detail: 1 });
      };
      await tap(`Add ${isolate('Bo')}`);
      await waitFor(() =>
        expect(screen.getByRole('button', { name: `Add ${isolate('Cy')}` })).toHaveFocus(),
      );
      await tap(`Add ${isolate('Cy')}`);
      await waitFor(() => expect(field).toHaveFocus());
    });

    it('in the meetup form, where the button goes at once: the same', async () => {
      onDesktop();
      serve(() => undefined);
      renderApp('/events/new');
      const field = await screen.findByLabelText('Search by name');
      fireEvent.change(field, { target: { value: 'any' } });
      const add = await button(`Add ${isolate('Bo')}`);
      add.focus();
      fireEvent.click(add, { detail: 1 });
      const next = screen.getByRole('button', { name: `Add ${isolate('Cy')}` });
      await waitFor(() => expect(next).toHaveFocus());
      pressKey(next);
      await waitFor(() => expect(field).toHaveFocus());
    });
  });

  it('cancelling a meetup: to the note that it was cancelled', async () => {
    let status: Schemas['EventResponse']['status'] = 'PUBLISHED';
    let answer = () => {};
    serve(({ method, path }) => {
      if (method === 'DELETE') {
        return new Promise<Response>((resolve) => {
          answer = () => {
            status = 'CANCELLED';
            resolve(done());
          };
        });
      }
      return path === `/api/events/${mine.id}` ? envelope('EVENT', { ...mine, status }) : undefined;
    });
    renderApp(`/events/${mine.id}`);
    pressKey(await button('Cancel event'));
    pressKey(inDialog('Cancel event'));
    await settle();
    await act(async () => answer());
    const text = await screen.findByText('This event was cancelled.');
    await waitFor(() => expect(text.closest('#event-cancelled')).toHaveFocus());
  });

  it('making a circle: to the field, for another', async () => {
    serve(({ method }) => (method === 'POST' ? envelope('CIRCLE', crew) : undefined));
    renderApp('/people?tab=circles');
    fireEvent.change(await screen.findByLabelText('Circle name'), { target: { value: 'Crew' } });
    pressKey(await button('Create circle'));
    await waitFor(() => expect(screen.getByLabelText('Circle name')).toHaveValue(''));
    await waitFor(() => expect(screen.getByLabelText('Circle name')).toHaveFocus());
  });

  it.each(['Save name', 'Cancel'])(
    'renaming a circle: to the name, and by %s back to Rename',
    async (name) => {
      serve(({ method }) => (method === 'PATCH' ? envelope('CIRCLE', crew) : undefined));
      renderApp('/circles/crew');
      pressKey(await button('Rename'));
      await waitFor(() => expect(screen.getByLabelText('Circle name')).toHaveFocus());
      pressKey(await button(name));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Rename' })).toHaveFocus());
    },
  );

  it('an invite that turns out used: to what the page says then', async () => {
    let answer = () => {};
    serve(({ method }) =>
      method === 'POST'
        ? new Promise<Response>((resolve) => {
            answer = () => resolve(jsonResponse(errorEnvelope, 404));
          })
        : undefined,
    );
    renderApp('/invite/AbCdEfGhIjKlMnOpQrStUv');
    pressKey(await button('Accept'));
    await settle();
    await act(async () => answer());
    const heading = await screen.findByRole('heading', { name: /isn’t valid anymore/ });
    await waitFor(() => expect(heading).toHaveFocus());
  });

  it('a moderation form or a report that saves after someone moved on leaves them there', async () => {
    let answer = () => {};
    serve(({ method }) =>
      method === 'GET'
        ? undefined
        : new Promise<Response>((resolve) => {
            answer = () => resolve(done());
          }),
    );
    await import('./features/admin/AdminArea');
    renderApp('/admin/reports/13');
    pressKey(await button('Suspend Bo'));
    fireEvent.change(screen.getByLabelText('Suspended until'), {
      target: { value: new Date(Date.now() + 72 * HOUR).toISOString().slice(0, 10) },
    });
    type(/^Reason/, 'Shouting');
    pressKey(await button('Suspend'));
    await settle();
    const elsewhere = await button('Resolve report');
    elsewhere.focus();
    await act(async () => answer());
    await screen.findByText(`${isolate('Bo')} is suspended.`);
    expect(elsewhere).toHaveFocus();
  });
});
