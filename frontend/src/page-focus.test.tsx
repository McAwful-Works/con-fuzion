import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearUnavailable, markUnavailable } from './api/maintenance';
import type { components } from './api/schema';
import {
  envelope,
  errorEnvelope,
  findSignIn,
  jsonResponse,
  me,
  mockApi,
  onDesktop,
  renderApp,
  type RecordedCall,
} from './test-utils';
import { isolate } from './components/isolate';

type Schemas = components['schemas'];

const moderator: Schemas['MeResponse'] = { ...me, mfaEnabled: true, roles: ['USER', 'MODERATOR'] };
const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const mine: Schemas['EventResponse'] = {
  id: ID,
  title: 'My panel',
  description: null,
  location: 'Hall B',
  locationHidden: false,
  locationVisibility: 'VIEWERS',
  tag: null,
  host: { id: me.id, displayName: 'Con Goer', avatarUrl: me.avatarUrl },
  isHost: true,
  myStatus: 'CONFIRMED',
  status: 'PUBLISHED',
  hiddenReason: null,
  audience: [{ type: 'FRIENDS', label: null, guildId: null, circleId: null, userId: null }],
  capacity: null,
  spotsLeft: null,
  visibleBecause: null,
  signupOpensAt: null,
  confirmWindowMinutes: 30,
  startsAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
  endsAt: null,
  timeZone: 'America/Chicago',
};
const crew: Schemas['CircleResponse'] = { id: ID, name: 'Cosplay crew', members: [] };

/** Signed in, with nothing anywhere, unless `extra` answers. */
function signedIn(
  extra: (call: RecordedCall) => Response | undefined = () => undefined,
  user = me,
) {
  return mockApi((call) => {
    const custom = extra(call);
    if (custom) return custom;
    const { path } = call;
    if (path === '/api/me') return envelope('ME', user);
    if (path.startsWith('/api/notifications')) {
      return envelope('NOTIFICATION_PAGE', { items: [], nextCursor: null, unreadCount: 0 });
    }
    if (path.startsWith('/api/events?'))
      return envelope('EVENT_PAGE', { events: [], nextCursor: null });
    if (path === '/api/me/guilds') return envelope('GUILD_LIST', { guilds: [] });
    if (path === '/api/friends' || path === '/api/blocks') {
      return envelope('PERSON_LIST', { people: [] });
    }
    if (path === '/api/circles') return envelope('CIRCLE_LIST', { circles: [] });
    if (path === '/api/push/key') return jsonResponse(errorEnvelope, 404);
    if (path.startsWith('/api/admin/reports')) {
      return envelope('REPORT_PAGE', { items: [], nextCursor: null });
    }
    return jsonResponse(errorEnvelope, 404);
  });
}

const title = () => document.title;
const eventAnswers = ({ path }: RecordedCall) => {
  if (path === `/api/events/${ID}`) return envelope('EVENT', mine);
  if (path === `/api/events/${ID}/spots`) return jsonResponse(errorEnvelope, 404);
  return undefined;
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  clearUnavailable();
  sessionStorage.clear();
});

describe('the page title', () => {
  it.each([
    ['/', 'Discover'],
    ['/plans', 'My plans'],
    ['/people', 'People'],
    ['/inbox', 'Inbox'],
    ['/you', 'You'],
    ['/events/new', 'Host a meetup'],
    ['/onboarding', 'Set up'],
  ])('names %s', async (path, name) => {
    signedIn();
    renderApp(path);

    await waitFor(() => expect(title()).toBe(`${name} · Con-Fuzion`));
  });

  it('names the welcome page for someone who isn’t signed in', async () => {
    mockApi(({ path }) => (path === '/api/me' ? jsonResponse(errorEnvelope, 401) : undefined));
    renderApp('/welcome');

    await findSignIn();
    expect(title()).toBe('Welcome · Con-Fuzion');
  });

  it('is a meetup’s name once it has loaded', async () => {
    signedIn(eventAnswers);
    renderApp(`/events/${ID}`);

    await waitFor(() => expect(title()).toBe(`${isolate('My panel')} · Con-Fuzion`));
  });

  it('says a meetup wasn’t found', async () => {
    signedIn();
    renderApp(`/events/${ID}`);

    await waitFor(() => expect(title()).toBe('Event not found · Con-Fuzion'));
  });

  it('names the edit page', async () => {
    signedIn(eventAnswers);
    renderApp(`/events/${ID}/edit`);
    await waitFor(() => expect(title()).toBe('Edit meetup · Con-Fuzion'));
  });

  it('says the edit page of a meetup that isn’t found, so', async () => {
    signedIn();
    renderApp(`/events/${ID}/edit`);
    await waitFor(() => expect(title()).toBe('Event not found · Con-Fuzion'));
  });

  it('is a circle’s name once it has loaded', async () => {
    signedIn(({ path }) => (path === `/api/circles/${ID}` ? envelope('CIRCLE', crew) : undefined));
    renderApp(`/circles/${ID}`);

    await waitFor(() => expect(title()).toBe(`${isolate('Cosplay crew')} · Con-Fuzion`));
  });

  it('says a circle wasn’t found', async () => {
    signedIn();
    renderApp(`/circles/${ID}`);

    await waitFor(() => expect(title()).toBe('Circle not found · Con-Fuzion'));
  });

  it('says a page wasn’t found', async () => {
    signedIn();
    renderApp('/nowhere');
    await waitFor(() => expect(title()).toBe('Page not found · Con-Fuzion'));
  });

  it('gives someone who isn’t a moderator the not-found page’s title for moderation', async () => {
    signedIn();
    renderApp('/admin');
    await waitFor(() => expect(title()).toBe('Page not found · Con-Fuzion'));
  });

  it('names the moderation page for a moderator', async () => {
    signedIn(() => undefined, moderator);
    renderApp('/admin');
    await waitFor(() => expect(title()).toBe('Moderation · Con-Fuzion'));
  });

  it('says a moderation address that isn’t there so, and goes back to Moderation after it', async () => {
    signedIn(() => undefined, moderator);
    const router = renderApp('/admin/nowhere');
    await waitFor(() => expect(title()).toBe('Page not found · Con-Fuzion'));

    await act(() => router.navigate('/admin/users'));

    await waitFor(() => expect(title()).toBe('Moderation · Con-Fuzion'));
    await act(() => router.navigate('/admin/reports/abc'));
    await waitFor(() => expect(title()).toBe('Page not found · Con-Fuzion'));
    await act(() => router.navigate('/admin'));
    await waitFor(() => expect(title()).toBe('Moderation · Con-Fuzion'));
  });

  it('says when the app is down for a while, and goes back with the page', async () => {
    signedIn();
    renderApp('/plans');
    await waitFor(() => expect(title()).toBe('My plans · Con-Fuzion'));

    act(() => markUnavailable());

    await waitFor(() => expect(title()).toBe('Back soon · Con-Fuzion'));
  });

  it('says when the profile can’t be loaded', async () => {
    mockApi(({ path }) => (path === '/api/me' ? jsonResponse(errorEnvelope, 500) : undefined));
    renderApp('/plans');

    await waitFor(() => expect(title()).toBe('Something went wrong · Con-Fuzion'));
  });

  it('names the servers page of a return visit, apart from the first-run setup', async () => {
    signedIn();
    const router = renderApp('/plans');
    await waitFor(() => expect(title()).toBe('My plans · Con-Fuzion'));

    await act(() => router.navigate('/onboarding'));

    await waitFor(() => expect(title()).toBe('Servers · Con-Fuzion'));
  });

  it('follows the person to the next page', async () => {
    signedIn();
    const router = renderApp('/plans');
    await waitFor(() => expect(title()).toBe('My plans · Con-Fuzion'));

    await act(() => router.navigate('/people'));

    await waitFor(() => expect(title()).toBe('People · Con-Fuzion'));
  });
});

describe('the focus after a page change', () => {
  const heading = (name: string) => screen.findByRole('heading', { level: 1, name });
  const link = (name: string) =>
    within(screen.getAllByRole('navigation', { name: 'Main' })[0]!).getByRole('link', { name });

  it('stays where it is on the first load', async () => {
    signedIn();
    renderApp('/plans');

    expect(await heading('My plans')).toBeInTheDocument();
    expect(document.body).toHaveFocus();
  });

  it('stays where it is when a redirect on arrival changes the page', async () => {
    signedIn();
    const router = renderApp('/notifications');

    expect(await heading('Inbox')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/inbox');
    expect(document.body).toHaveFocus();
  });

  it('moves to the new page’s heading after a link, and again on Back', async () => {
    signedIn();
    const router = renderApp('/');
    await heading('Discover');

    fireEvent.click(link('My plans'));
    expect(await heading('My plans')).toHaveFocus();

    fireEvent.click(link('People'));
    expect(await heading('People')).toHaveFocus();

    await act(() => router.navigate(-1));
    expect(await heading('My plans')).toHaveFocus();
    await act(() => router.navigate(1));
    expect(await heading('People')).toHaveFocus();
  });

  it('has the heading hold the focus, which Tab goes on from', async () => {
    signedIn();
    renderApp('/');
    await heading('Discover');

    fireEvent.click(link('My plans'));

    expect(await heading('My plans')).toHaveAttribute('tabindex', '-1');
  });

  it('makes what it focuses a place to start from only while it has the focus', async () => {
    signedIn();
    const router = renderApp('/');
    await heading('Discover');
    expect(screen.getByRole('main')).not.toHaveAttribute('tabindex');

    await act(() => router.navigate('/plans'));
    const plans = await heading('My plans');
    expect(plans).toHaveFocus();
    expect(plans).toHaveAttribute('tabindex', '-1');

    screen.getByRole('button', { name: 'List' }).focus();

    expect(plans).not.toHaveAttribute('tabindex');
  });

  it('stays when only the query changes', async () => {
    signedIn();
    renderApp('/plans');
    await heading('My plans');

    const tab = screen.getByRole('button', { name: /^Hosting/ });
    tab.focus();
    fireEvent.click(tab);

    await waitFor(() => expect(tab).toHaveAttribute('aria-pressed', 'true'));
    expect(tab).toHaveFocus();
  });

  it('waits on <main> while the page loads, then moves to its heading', async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    signedIn(eventAnswers);
    const answer = fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === `/api/events/${ID}`) await held;
      return answer(input, init);
    });
    const router = renderApp('/plans');
    await heading('My plans');

    await act(() => router.navigate(`/events/${ID}`));
    expect(screen.getByRole('main')).toHaveFocus();

    release();
    expect(await heading('My panel')).toHaveFocus();
  });

  it('leaves the focus with a page that placed it itself', async () => {
    onDesktop();
    signedIn(eventAnswers);
    renderApp(`/events/${ID}`);
    await heading('My panel');

    fireEvent.click(await screen.findByRole('link', { name: /who can see it/ }));

    const audience = await screen.findByRole('heading', { name: 'Who can see this' });
    await waitFor(() => expect(audience).toHaveFocus());
    expect(screen.getByRole('main')).not.toHaveFocus();
  });
});
