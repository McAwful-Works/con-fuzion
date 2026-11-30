import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from './api/queryClient';
import {
  envelope,
  errorEnvelope,
  findSignIn,
  guilds,
  jsonResponse,
  me,
  mockApi,
  renderApp,
  type RecordedCall,
} from './test-utils';

afterEach(() => {
  vi.unstubAllGlobals();
  // An invite that waits.
  sessionStorage.clear();
});

const pause = () => act(() => new Promise((resolve) => setTimeout(resolve, 100)));

describe('auth state', () => {
  it('sends a 401 from /api/me to the landing page', async () => {
    mockApi(({ path }) => (path === '/api/me' ? jsonResponse(errorEnvelope, 401) : undefined));

    const router = renderApp('/settings');

    await findSignIn();
    expect(router.state.location.pathname).toBe('/welcome');
  });

  it('links the sign-in button to the Discord authorization endpoint', async () => {
    mockApi(({ path }) => (path === '/api/me' ? jsonResponse(errorEnvelope, 401) : undefined));

    renderApp('/welcome');

    const link = await findSignIn();
    expect(link).toHaveAttribute('href', '/api/oauth2/authorization/discord');
  });

  it('shows a plain message after a failed sign-in and removes the parameter', async () => {
    mockApi(({ path }) => (path === '/api/me' ? jsonResponse(errorEnvelope, 401) : undefined));

    const router = renderApp('/welcome?login=failed');

    expect(await screen.findByRole('alert')).toHaveTextContent('Sign-in didn’t complete');
    await waitFor(() => expect(router.state.location.search).toBe(''));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it('shows no sign-in message on a normal visit', async () => {
    mockApi(({ path }) => (path === '/api/me' ? jsonResponse(errorEnvelope, 401) : undefined));

    renderApp('/welcome');

    await findSignIn();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the app shell with the avatar and name when signed in', async () => {
    mockApi(({ path }) => (path === '/api/me' ? envelope('ME', me) : undefined));

    renderApp('/');

    expect(await screen.findByText('Con Goer')).toBeInTheDocument();
    expect(document.querySelector(`img[src="${me.avatarUrl}"]`)).not.toBeNull();
    expect(screen.getAllByRole('navigation', { name: 'Main' })).toHaveLength(2);
  });

  it('shows an error state with retry for a non-401 failure, never server text', async () => {
    mockApi(({ path }) =>
      path === '/api/me'
        ? jsonResponse(
            { ...errorEnvelope, body: { ...errorEnvelope.body, errorMessage: 'secret' } },
            500,
          )
        : undefined,
    );

    renderApp('/');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Something went wrong');
    expect(alert).not.toHaveTextContent('secret');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('sets the time zone from Intl when the account has none', async () => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const calls = mockApi(({ method, path }) =>
      path === '/api/me'
        ? envelope('ME', method === 'PATCH' ? { ...me, timeZone: zone } : { ...me, timeZone: null })
        : undefined,
    );

    renderApp('/');

    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'PATCH')).toEqual([
        { method: 'PATCH', path: '/api/me', body: { timeZone: zone } },
      ]),
    );
  });

  it('leaves a time zone that is already set alone', async () => {
    const calls = mockApi(({ path }) => (path === '/api/me' ? envelope('ME', me) : undefined));

    renderApp('/');
    await screen.findByText('Con Goer');

    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('signs out everywhere with a single POST and returns to the landing page', async () => {
    const calls = mockApi(({ method, path }) => {
      if (path === '/api/me') return envelope('ME', me);
      if (path === '/api/me/guilds') return envelope('GUILD_LIST', { guilds });
      if (method === 'POST' && path === '/api/auth/logout-everywhere') {
        return new Response(null, { status: 204 });
      }
      return undefined;
    });

    const router = renderApp('/settings');
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out everywhere' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/welcome'));
    expect(calls.filter((c) => c.path === '/api/auth/logout-everywhere')).toHaveLength(1);
  });
});

describe('a refetch of /api/me behind the page', () => {
  const offline = (): Response => {
    throw new TypeError('Failed to fetch');
  };
  const serverError = () => jsonResponse(errorEnvelope, 500);
  const unauthorized = () => jsonResponse(errorEnvelope, 401);

  /** Opens `path` signed in as `user`. `refetch` asks again who is signed in: wait for the answer. */
  function open(path: string, user = me) {
    let answer = () => envelope('ME', user);
    const calls = mockApi(({ path }) => {
      if (path === '/api/me') return answer();
      return path.startsWith('/api/friends/invites/') ? unauthorized() : serverError();
    });
    const queryClient = createQueryClient();
    const router = renderApp(path, queryClient);
    const refetch = (next: () => Response) => {
      answer = next;
      void queryClient.refetchQueries({ queryKey: ['me'] });
    };
    return { calls, router, refetch };
  }

  /** The Host form, with a title typed in it. */
  async function openForm() {
    const app = open('/events/new');
    const title = await screen.findByLabelText<HTMLInputElement>('Title');
    fireEvent.change(title, { target: { value: 'Half-filled' } });
    title.focus();
    return { ...app, title };
  }

  it.each([
    ['the network is gone', offline],
    ['the server answers 500', serverError],
  ])('keeps the page and what was typed when %s', async (_, failure) => {
    const { refetch, title } = await openForm();

    refetch(failure);
    await pause();

    // The very same field, so the page never went away.
    expect(screen.getByLabelText('Title')).toBe(title);
    expect(title).toHaveValue('Half-filled');
    expect(title).toHaveFocus();
    expect(screen.getByText('Con Goer')).toBeInTheDocument();
  });

  it('uses the next answer, with what was typed still there', async () => {
    const { refetch, title } = await openForm();
    refetch(serverError);
    await pause();

    refetch(() => envelope('ME', { ...me, globalName: 'New Name' }));
    await pause();

    expect(screen.getByText('New Name')).toBeInTheDocument();
    expect(screen.queryByText('Con Goer')).toBeNull();
    expect(screen.getByLabelText('Title')).toBe(title);
    expect(title).toHaveValue('Half-filled');
  });

  it('takes a role away with the next answer', async () => {
    // The route's own chunk, ready first so a slow first load can't time the test out.
    await import('./features/admin/AdminArea');
    const { refetch } = open('/admin', { ...me, mfaEnabled: true, roles: ['USER', 'MODERATOR'] });
    const moderation = () => screen.queryByRole('heading', { name: 'Moderation' });
    await screen.findByRole('heading', { name: 'Moderation' });
    refetch(serverError);
    await pause();
    expect(moderation()).not.toBeNull();

    refetch(() => envelope('ME', me));
    await pause();
    expect(moderation()).toBeNull();

    // It doesn't come back when a later one fails.
    refetch(serverError);
    await pause();
    expect(moderation()).toBeNull();
  });

  it.each([
    ['', []],
    [', after one that failed', [serverError]],
  ])('leaves for the welcome page on a 401%s, and stays there', async (_, before) => {
    const { calls, router, refetch } = await openForm();
    for (const failure of before) {
      refetch(failure);
      await pause();
    }
    expect(localStorage.getItem('cf-last-user')).toBe(me.id);

    refetch(unauthorized);
    await findSignIn();
    // Wait before looking: a redirect loop never settles.
    await pause();
    const settled = calls.length;
    await pause();

    expect(calls).toHaveLength(settled);
    expect(screen.getAllByRole('link', { name: 'Sign in with Discord' })).not.toHaveLength(0);
    expect(router.state.location.pathname).toBe('/welcome');
    expect(screen.queryByLabelText('Title')).toBeNull();
    expect(screen.queryByText('Con Goer')).toBeNull();
    // The saved schedule ended with the session.
    expect(localStorage.getItem('cf-last-user')).toBeNull();
  });

  it('brings nothing back when it fails after a 401', async () => {
    const { router, refetch } = await openForm();
    refetch(unauthorized);
    await findSignIn();

    refetch(serverError);
    await pause();
    await act(() => router.navigate('/events/new'));

    expect(await screen.findByText('Something went wrong. Try again.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Title')).toBeNull();
    expect(screen.queryByText('Con Goer')).toBeNull();
  });

  it.each([
    ['', []],
    [', after one that failed', [serverError]],
  ])('doesn’t show someone else what was typed%s', async (_, before) => {
    const { refetch } = await openForm();
    for (const failure of before) {
      refetch(failure);
      await pause();
    }

    // Signed in from another tab.
    const other = { ...me, id: '99999999-9999-4999-8999-999999999999', globalName: 'Someone Else' };
    refetch(() => envelope('ME', other));
    await pause();

    expect(screen.getByText('Someone Else')).toBeInTheDocument();
    expect(screen.queryByText('Con Goer')).toBeNull();
    expect(screen.getByLabelText('Title')).toHaveValue('');
  });

  // Not `pause`, which never ends in a redirect loop.
  const wait = () => new Promise((done) => setTimeout(done, 200));

  it('doesn’t loop when an invite gets a 401 while it fails', async () => {
    const { calls, router, refetch } = open('/you');
    await screen.findByRole('button', { name: 'Sign out' });
    refetch(serverError);
    await pause();

    void router.navigate('/invite/abc');
    await wait();
    const settled = calls.length;
    await wait();

    expect(calls).toHaveLength(settled);
    expect(screen.getByText('Something went wrong. Try again.')).toBeInTheDocument();
  });

  it('doesn’t loop when an open invite gets a 401 while it fails', async () => {
    let preview = () => envelope('INVITE_PREVIEW', { inviter: { ...me, displayName: 'Friend' } });
    let answer = () => envelope('ME', me);
    mockApi(({ path }) => {
      if (path === '/api/me') return answer();
      return path.startsWith('/api/friends/invites/') ? preview() : serverError();
    });
    const queryClient = createQueryClient();
    const router = renderApp('/invite/abc', queryClient);
    await screen.findByRole('button', { name: 'Accept' });
    let moves = 0;
    router.subscribe(() => (moves += 1));

    preview = unauthorized;
    answer = serverError;
    void queryClient.refetchQueries();
    await wait();
    const settled = moves;
    await wait();

    expect(moves).toBe(settled);
    expect(screen.getByText('Something went wrong. Try again.')).toBeInTheDocument();
  });

  it('shows the error when the first load fails, and the page after Try again', async () => {
    let answer = serverError;
    mockApi(({ path }) => (path === '/api/me' ? answer() : jsonResponse(errorEnvelope, 404)));
    renderApp('/events/new');
    await screen.findByText('Something went wrong. Try again.');
    expect(screen.queryByLabelText('Title')).toBeNull();

    answer = () => envelope('ME', me);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByLabelText('Title')).toBeInTheDocument();
  });
});

describe('servers', () => {
  function serverApi(overrides: (call: RecordedCall) => Response | undefined = () => undefined) {
    return mockApi((call) => {
      const custom = overrides(call);
      if (custom) return custom;
      if (call.path === '/api/me') return envelope('ME', me);
      if (call.method === 'GET' && call.path === '/api/me/guilds') {
        return envelope('GUILD_LIST', { guilds });
      }
      return undefined;
    });
  }

  it('lists servers with discoverable off by default and the privacy copy', async () => {
    serverApi();

    renderApp('/onboarding');

    const first = await screen.findByRole('switch', { name: /Example Con Community/ });
    expect(first).not.toBeChecked();
    expect(screen.getByRole('switch', { name: /Cosplay Corner/ })).toBeChecked();
    expect(
      screen.getByText(/never shows us your messages or a server’s member list/),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Continue' })).toHaveAttribute('href', '/');
  });

  it('saves a single toggle with PUT /api/me/guilds/{id}', async () => {
    const target = guilds[0]!;
    const calls = serverApi(({ method, path }) =>
      method === 'PUT' && path === `/api/me/guilds/${target.id}`
        ? envelope('GUILD', { ...target, discoverable: true })
        : undefined,
    );

    renderApp('/onboarding');
    fireEvent.click(await screen.findByRole('switch', { name: /Example Con Community/ }));

    await waitFor(() =>
      expect(screen.getByRole('switch', { name: /Example Con Community/ })).toBeChecked(),
    );
    expect(calls.filter((c) => c.method === 'PUT')).toEqual([
      { method: 'PUT', path: `/api/me/guilds/${target.id}`, body: { discoverable: true } },
    ]);
  });

  it('Turn on all sends exactly one bulk PUT, not one per server', async () => {
    const calls = serverApi(({ method, path }) =>
      method === 'PUT' && path === '/api/me/guilds'
        ? envelope('GUILD_LIST', { guilds: guilds.map((g) => ({ ...g, discoverable: true })) })
        : undefined,
    );

    renderApp('/onboarding');
    const all = await screen.findByRole('switch', { name: 'Turn on all' });
    expect(all).not.toBeChecked();
    fireEvent.click(all);

    await waitFor(() => expect(all).toBeEnabled());
    expect(calls.filter((c) => c.method === 'PUT')).toEqual([
      {
        method: 'PUT',
        path: '/api/me/guilds',
        body: {
          guilds: [...guilds]
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((g) => ({ guildId: g.id, discoverable: true })),
        },
      },
    ]);
    for (const guild of guilds) {
      expect(screen.getByRole('switch', { name: new RegExp(guild.name) })).toBeChecked();
    }
    expect(all).toBeChecked();
  });

  it('turns every server off again when all are on, with one bulk PUT', async () => {
    const on = guilds.map((g) => ({ ...g, discoverable: true }));
    const calls = serverApi(({ method, path }) => {
      if (path !== '/api/me/guilds') return undefined;
      const list = method === 'PUT' ? guilds.map((g) => ({ ...g, discoverable: false })) : on;
      return envelope('GUILD_LIST', { guilds: list });
    });

    renderApp('/onboarding');
    const all = await screen.findByRole('switch', { name: 'Turn on all' });
    expect(all).toBeChecked();
    fireEvent.click(all);

    await waitFor(() => expect(all).not.toBeChecked());
    const puts = calls.filter((c) => c.method === 'PUT');
    expect(puts).toHaveLength(1);
    const body = puts[0]!.body as { guilds: { discoverable: boolean }[] };
    expect(body.guilds.map((g) => g.discoverable)).toEqual([false, false, false]);
  });

  it('shows the first character of a name with no icon, a whole emoji included', async () => {
    const dice = { ...guilds[0]!, name: '🎲 Dice Night' };
    serverApi(({ method, path }) =>
      method === 'GET' && path === '/api/me/guilds'
        ? envelope('GUILD_LIST', { guilds: [dice] })
        : undefined,
    );

    renderApp('/onboarding');

    const list = await screen.findByRole('list', { name: 'Your servers' });
    expect(within(list).getByText('🎲')).toBeInTheDocument();
  });

  it('swaps in the same placeholder when a server icon fails to load', async () => {
    const broken = { ...guilds[0]!, iconUrl: 'https://cdn.discordapp.com/icons/1/gone.png' };
    serverApi(({ method, path }) =>
      method === 'GET' && path === '/api/me/guilds'
        ? envelope('GUILD_LIST', { guilds: [broken, guilds[1]!] })
        : undefined,
    );

    renderApp('/onboarding');
    const list = await screen.findByRole('list', { name: 'Your servers' });
    const icon = list.querySelector('img')!;
    expect(icon).toHaveAttribute('src', broken.iconUrl);
    expect(within(list).queryByText('E')).toBeNull();

    fireEvent.error(icon);

    expect(list.querySelector('img')).toBeNull();
    const initial = within(list).getByText('E');
    expect(initial).toHaveAttribute('aria-hidden', 'true');
    // As the server with no icon has it.
    expect(initial.className).toBe(within(list).getByText('R').className);
  });

  it('shows an error state, without server text, when the list fails to load', async () => {
    serverApi(({ method, path }) =>
      method === 'GET' && path === '/api/me/guilds' ? jsonResponse(errorEnvelope, 500) : undefined,
    );

    renderApp('/onboarding');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Something went wrong');
    expect(alert).not.toHaveTextContent('Not Found');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('shows an inline error and reverts when a toggle fails to save', async () => {
    const target = guilds[0]!;
    serverApi(({ method, path }) =>
      method === 'PUT' && path === `/api/me/guilds/${target.id}`
        ? jsonResponse(errorEnvelope, 500)
        : undefined,
    );

    renderApp('/onboarding');
    fireEvent.click(await screen.findByRole('switch', { name: /Example Con Community/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t save');
    expect(screen.getByRole('switch', { name: /Example Con Community/ })).not.toBeChecked();
  });

  it('sends a 401 from a toggle save to the landing page, and stays there', async () => {
    const target = guilds[0]!;
    let expired = false;
    const calls = mockApi(({ method, path }) => {
      if (path === '/api/me') {
        return expired ? jsonResponse(errorEnvelope, 401) : envelope('ME', me);
      }
      if (method === 'GET' && path === '/api/me/guilds') return envelope('GUILD_LIST', { guilds });
      if (method === 'PUT' && path === `/api/me/guilds/${target.id}`) {
        expired = true;
        return jsonResponse(errorEnvelope, 401);
      }
      if (path.startsWith('/api/notifications')) {
        return envelope('NOTIFICATION_PAGE', { items: [], nextCursor: null, unreadCount: 0 });
      }
      return undefined;
    });

    const router = renderApp('/onboarding');
    fireEvent.click(await screen.findByRole('switch', { name: /Example Con Community/ }));
    await findSignIn();

    // Wait before looking: a redirect loop never settles, even if the landing page shows for a moment.
    await pause();
    const settled = calls.length;
    await pause();

    expect(calls).toHaveLength(settled);
    // Synchronous on purpose: it has to be on screen now, after the pauses.
    const main = screen.getByRole('main');
    expect(within(main).getByRole('link', { name: 'Sign in with Discord' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/welcome');
    // No signed-in navigation is left on screen.
    expect(screen.queryByText('Con Goer')).toBeNull();
    expect(screen.queryByRole('link', { name: /Notifications/ })).toBeNull();
  });

  it('sorts servers case-insensitively', async () => {
    const unsorted = [
      { ...guilds[0]!, id: '81384788765712391', name: 'zebra con' },
      { ...guilds[0]!, id: '81384788765712392', name: 'Apple Con' },
      { ...guilds[0]!, id: '81384788765712393', name: 'banana con' },
    ];
    mockApi(({ method, path }) => {
      if (path === '/api/me') return envelope('ME', me);
      if (method === 'GET' && path === '/api/me/guilds') {
        return envelope('GUILD_LIST', { guilds: unsorted });
      }
      return undefined;
    });

    renderApp('/onboarding');

    const list = await screen.findByRole('list', { name: 'Your servers' });
    const switches = within(list).getAllByRole('switch');
    expect(switches.map((s) => s.closest('li')?.textContent)).toEqual([
      expect.stringContaining('Apple Con'),
      expect.stringContaining('banana con'),
      expect.stringContaining('zebra con'),
    ]);
  });

  it('signs out with POST /api/auth/logout and returns to the landing page', async () => {
    const calls = mockApi(({ method, path }) => {
      if (path === '/api/me') return envelope('ME', me);
      if (method === 'GET' && path === '/api/me/guilds') return envelope('GUILD_LIST', { guilds });
      if (method === 'POST' && path === '/api/auth/logout')
        return new Response(null, { status: 204 });
      return undefined;
    });

    const router = renderApp('/settings');
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/welcome'));
    expect(calls.filter((c) => c.path === '/api/auth/logout')).toHaveLength(1);
  });

  it('reaches the same list from You → Servers, without the setup around it', async () => {
    serverApi();
    renderApp('/you');

    fireEvent.click(await screen.findByRole('link', { name: /^Servers/ }));

    expect(await screen.findByRole('switch', { name: /Retro Gamers/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Setup steps' })).toBeNull();
  });

  it('explains an empty list', async () => {
    mockApi(({ method, path }) => {
      if (path === '/api/me') return envelope('ME', me);
      if (method === 'GET' && path === '/api/me/guilds') {
        return envelope('GUILD_LIST', { guilds: [] });
      }
      return undefined;
    });

    renderApp('/onboarding');

    expect(await screen.findByText(/didn’t find any Discord servers/)).toBeInTheDocument();
  });
});
