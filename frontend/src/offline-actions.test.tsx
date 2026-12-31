import { onlineManager } from '@tanstack/react-query';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { components } from './api/schema';
import {
  envelope,
  guilds,
  me,
  mockApi,
  renderApp,
  setConnection,
  type RecordedCall,
} from './test-utils';
import { isolate } from './components/isolate';

type Schemas = components['schemas'];

// An action tapped without a connection fails at once, and is never sent later by itself (#229).

const OFFLINE = 'You’re offline. This needs a connection.';

const ada: Schemas['PersonResponse'] = {
  id: '11111111-1111-4111-8111-111111111111',
  displayName: 'Ada',
  avatarUrl: 'https://cdn.discordapp.com/embed/avatars/1.png',
};
const bo: Schemas['PersonResponse'] = {
  id: '22222222-2222-4222-8222-222222222222',
  displayName: 'Bo',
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
  myStatus: 'CONFIRMED',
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

const noContent = () => new Response(null, { status: 204 });

/** Signed in, with `extra` answering the calls a test cares about. Calls made offline fail. */
function signedIn(extra: (call: RecordedCall) => Response | undefined) {
  return mockApi(
    (call) => {
      const custom = extra(call);
      if (custom) return custom;
      if (call.path === '/api/me') return envelope('ME', me);
      if (call.path === '/api/me/guilds') return envelope('GUILD_LIST', { guilds });
      if (call.method === 'GET' && (call.path === '/api/friends' || call.path === '/api/blocks')) {
        return envelope('PERSON_LIST', { people: [ada, bo] });
      }
      if (call.path === '/api/circles') return envelope('CIRCLE_LIST', { circles: [] });
      return undefined;
    },
    { failsOffline: true },
  );
}

/** Back online, and long enough after it for a held action to have been sent. */
async function reconnect() {
  setConnection(true);
  await new Promise((resolve) => setTimeout(resolve, 50));
}

afterEach(() => {
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('an action tapped offline', () => {
  it('Leave fails at once, is never sent, and can be tried again', async () => {
    const left = { done: false };
    const calls = signedIn(({ method, path }) => {
      const base = `/api/events/${walk.id}`;
      const myStatus = left.done ? 'NONE' : 'CONFIRMED';
      if (method === 'GET' && path === base) return envelope('EVENT', { ...walk, myStatus });
      if (method === 'GET' && path === `${base}/spots`) {
        return envelope('SPOTS', {
          capacity: 10,
          confirmed: 3,
          waitlisted: 0,
          spotsLeft: 7,
          myStatus,
          myPosition: null,
          offerExpiresAt: null,
        });
      }
      if (method === 'DELETE' && path === `${base}/rsvp`) {
        left.done = true;
        return noContent();
      }
      return undefined;
    });
    renderApp(`/events/${walk.id}`);

    fireEvent.click(await screen.findByRole('button', { name: 'Leave' }));
    const dialog = await screen.findByRole('alertdialog');
    setConnection(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Leave' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(OFFLINE);
    expect(within(dialog).getByRole('button', { name: 'Leave' })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'Stay' })).toBeEnabled();

    await reconnect();
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Leave' }));
    expect(await screen.findByRole('button', { name: 'Join' })).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(1);
  });

  it('Block fails at once, is never sent, and can be tried again', async () => {
    const calls = signedIn(({ method, path }) =>
      method === 'PUT' && path === `/api/blocks/${bo.id}` ? noContent() : undefined,
    );
    renderApp('/friends');

    fireEvent.click(
      await screen.findByRole('button', { name: `More actions for ${isolate('Bo')}` }),
    );
    fireEvent.click(screen.getByRole('button', { name: `Block ${isolate('Bo')}` }));
    const dialog = screen.getByRole('alertdialog');
    setConnection(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Block' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(OFFLINE);
    expect(within(dialog).getByRole('button', { name: 'Block' })).toBeEnabled();

    await reconnect();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Block' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
  });

  it('Sign out says it needs a connection, and the person stays signed in', async () => {
    const calls = signedIn(({ method, path }) =>
      method === 'POST' && path === '/api/auth/logout' ? noContent() : undefined,
    );
    const router = renderApp('/settings');

    const signOut = await screen.findByRole('button', { name: 'Sign out' });
    const here = router.state.location.pathname;
    setConnection(false);
    fireEvent.click(signOut);

    expect(await screen.findByText(OFFLINE, { selector: '[role="alert"] p' })).toBeInTheDocument();
    expect(signOut).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Sign out everywhere' })).toBeEnabled();
    expect(router.state.location.pathname).toBe(here);

    await reconnect();
    expect(calls.some((c) => c.path === '/api/auth/logout')).toBe(false);
    expect(router.state.location.pathname).toBe(here);

    fireEvent.click(signOut);
    await waitFor(() => expect(router.state.location.pathname).toBe('/welcome'));
    expect(calls.filter((c) => c.path === '/api/auth/logout')).toHaveLength(1);
  });
});
