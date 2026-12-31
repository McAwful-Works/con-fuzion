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
      await press('Remove Ada');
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
      return button('Add Bo');
    },
  },
  Unblock: {
    at: '/people?tab=blocked',
    sends: `DELETE /api/blocks/${cy.id}`,
    find: () => button('Unblock Cy'),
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
      find: () => button('More actions for Ada'),
    });
    fireEvent.click(control);
    await press('Remove Ada from Cosplay crew');
    expect(control).toHaveFocus();
    fireEvent.click(control);
    const remove = await button('Remove Ada from Cosplay crew');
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
