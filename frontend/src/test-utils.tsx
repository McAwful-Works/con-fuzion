import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { vi } from 'vitest';
import { createQueryClient } from './api/queryClient';
import type { components } from './api/schema';
import { routes } from './router';

type Schemas = components['schemas'];

export const me: Schemas['MeResponse'] = {
  id: '6f9619ff-8b86-d011-b42d-00c04fc964ff',
  username: 'con_goer',
  globalName: 'Con Goer',
  avatarUrl: 'https://cdn.discordapp.com/embed/avatars/0.png',
  mfaEnabled: false,
  mfaRequired: false,
  pushEnabled: false,
  roles: ['USER'],
  timeZone: 'America/Chicago',
};

export const guilds: Schemas['GuildResponse'][] = [
  { id: '81384788765712384', name: 'Example Con Community', iconUrl: null, discoverable: false },
  { id: '81384788765712385', name: 'Retro Gamers', iconUrl: null, discoverable: false },
  { id: '81384788765712386', name: 'Cosplay Corner', iconUrl: null, discoverable: true },
];

/** The D-010 error example from the contract. */
export const errorEnvelope: Schemas['ResponseRecordErrorResponseBodyRecord'] = {
  responseType: 'ERROR',
  body: {
    errorType: 'NOT_FOUND',
    errorMessage: 'Not Found',
    correlationId: '3f2c9a4e-6d1b-4f7a-9c3e-2b8d5e1a7f60',
  },
};

/**
 * From 1024px up. test-setup.ts removes `matchMedia`, so without this the window is a phone's. Undone by
 * `vi.unstubAllGlobals`.
 */
export function onDesktop() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('min-width'),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

export function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Types a start into the date and time field, which "Other…" opens. */
export function typeStart(value: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Other…' }));
  fireEvent.change(screen.getByLabelText('Starts'), { target: { value } });
}

/**
 * For `getByText`: the innermost element whose whole text this is. A sentence with a person's words
 * in a `<bdi>` is in more than one text node, which a plain string doesn't match.
 */
export function wholeText(expected: string | RegExp) {
  const matches = (el: Element) =>
    typeof expected === 'string'
      ? el.textContent === expected
      : expected.test(el.textContent ?? '');
  return (_: string, element: Element | null) =>
    element !== null && matches(element) && ![...element.children].some(matches);
}

/** A success response in the D-010 envelope. */
export function envelope(responseType: string, body: unknown) {
  return jsonResponse({ responseType, body });
}

/** The welcome page's own sign-in link, once it shows. The top bar has a second one. */
export async function findSignIn() {
  const main = await screen.findByRole('main');
  return within(main).findByRole('link', { name: 'Sign in with Discord' });
}

export interface RecordedCall {
  method: string;
  path: string;
  body: unknown;
}

/**
 * `handler` answers each call; an unhandled call fails the test loudly. Returns the recorded calls.
 * With `failsOffline`, a call made while `navigator.onLine` is false fails as the browser's does, and
 * isn't recorded, because it never reached the server. Without it, the calls are answered anyway, as
 * the service worker's saved copies are.
 */
export function mockApi(
  handler: (call: RecordedCall) => Response | undefined,
  { failsOffline = false } = {},
) {
  const calls: RecordedCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (failsOffline && !navigator.onLine) throw new TypeError('Failed to fetch');
      const call: RecordedCall = {
        method: init?.method ?? 'GET',
        path: String(input),
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      };
      calls.push(call);
      const response = handler(call);
      if (!response) throw new Error(`Unmocked request: ${call.method} ${call.path}`);
      return response;
    }),
  );
  return calls;
}

/**
 * The signal dropping or coming back, as the browser reports it: `navigator.onLine` and the `offline`
 * or `online` event, which `useOnline` and TanStack Query's `onlineManager` both follow.
 */
export function setConnection(online: boolean) {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);
  window.dispatchEvent(new Event(online ? 'online' : 'offline'));
}

class FakeWorker extends EventTarget {
  state = 'installing';
  onstatechange: (() => void) | null = null;
  postMessage = vi.fn();

  constructor(private readonly registration: FakeRegistration) {
    super();
  }

  /** The browser moves it on, and every tab hears of it. */
  becomes(state: 'installed' | 'activated') {
    this.state = state;
    if (state === 'installed') this.registration.installing = null;
    this.registration.waiting = state === 'installed' ? this : null;
    act(() => {
      this.onstatechange?.();
      this.dispatchEvent(new Event('statechange'));
    });
  }
}

class FakeRegistration extends EventTarget {
  installing: FakeWorker | null = null;
  waiting: FakeWorker | null = null;
  update = vi.fn(async () => {});
}

/**
 * A browser with a service worker that already runs one version of the app. Call it before rendering, and
 * delete `navigator.serviceWorker` afterwards.
 */
export function fakeUpdates() {
  const registration = new FakeRegistration();
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: Object.assign(new EventTarget(), { ready: Promise.resolve(registration) }),
  });
  /** A new version starts to download. */
  const starts = () => {
    const worker = new FakeWorker(registration);
    registration.installing = worker;
    registration.dispatchEvent(new Event('updatefound'));
    return worker;
  };
  /** A new version is downloaded, and waits. */
  const arrives = () => {
    const worker = starts();
    worker.becomes('installed');
    return worker;
  };
  return { registration, starts, arrives };
}

export function renderApp(path: string, queryClient = createQueryClient()) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  // `setDefaultOptions` replaces them all, so the app's own mutation defaults are kept.
  const { mutations } = queryClient.getDefaultOptions();
  queryClient.setDefaultOptions({
    queries: { retry: false },
    mutations: { ...mutations, retry: false },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
