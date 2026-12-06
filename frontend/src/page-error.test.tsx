import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { envelope, guilds, me, mockApi, renderApp } from './test-utils';

// A page that throws while it renders, as one did for a meetup in a zone the browser didn't know.
vi.mock('./routes/People', () => ({
  People: () => {
    throw new RangeError('Invalid time zone specified: SECRET/DETAIL');
  },
}));

function signedIn() {
  return mockApi((call) => {
    if (call.path === '/api/me') return envelope('ME', me);
    if (call.path === '/api/me/guilds') return envelope('GUILD_LIST', { guilds });
    if (call.path.startsWith('/api/notifications'))
      return envelope('NOTIFICATION_PAGE', { items: [], nextCursor: null, unreadCount: 0 });
    if (call.path.startsWith('/api/events?scope=')) {
      return envelope('EVENT_PAGE', { events: [], nextCursor: null });
    }
    return undefined;
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the error screen', () => {
  it('keeps the frame, shows nothing from the error, reloads, and goes away on another page', async () => {
    // React reports the caught error on the console; that's expected here.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    signedIn();
    const router = renderApp('/people');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'This page couldn’t be shown. Reload to try again, or go to another page.',
    );
    expect(document.body).not.toHaveTextContent(/SECRET|RangeError|Invalid time zone/);

    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    fireEvent.click(within(alert).getByRole('button', { name: 'Reload' }));
    expect(reload).toHaveBeenCalled();

    const [nav] = screen.getAllByRole('navigation', { name: 'Main' });
    fireEvent.click(within(nav!).getByRole('link', { name: 'My plans' }));
    expect(await screen.findByRole('heading', { name: /plans/i })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/plans');
    expect(screen.queryByText(/couldn’t be shown/)).toBeNull();
  });

  it('shows the same offline, under the frame’s offline note', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    signedIn();
    renderApp('/people');

    expect(await screen.findByText(/couldn’t be shown/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(screen.getByText(/You’re offline\./)).toBeInTheDocument();
  });
});
