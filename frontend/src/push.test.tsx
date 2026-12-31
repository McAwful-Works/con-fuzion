import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from './api/queryClient';
import { syncFailedKey } from './api/push';
import { decodeKey, pushSupport } from './features/push/browserPush';
import {
  envelope,
  errorEnvelope,
  jsonResponse,
  me,
  mockApi,
  renderApp,
  type RecordedCall,
} from './test-utils';

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

/** 65 bytes, like a real VAPID public key, as unpadded base64url. */
const KEY_BYTES = Uint8Array.from({ length: 65 }, (_, i) => (i * 7 + 251) % 256);
const PUBLIC_KEY = btoa(String.fromCharCode(...KEY_BYTES))
  .replace(/\+/g, '-')
  .replace(/\//g, '_')
  .replace(/=+$/, '');

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/abc123';
const OLD_ENDPOINT = 'https://fcm.googleapis.com/fcm/send/old456';

/** A server key the server has since replaced. */
const OLD_KEY_BYTES = Uint8Array.from({ length: 65 }, (_, i) => (i * 3 + 1) % 256);

function fakeSubscription(endpoint = ENDPOINT, keyBytes = KEY_BYTES) {
  return {
    endpoint,
    options: { applicationServerKey: keyBytes.buffer },
    toJSON: () => ({ endpoint, keys: { p256dh: 'p256dh-key', auth: 'auth-key' } }),
    unsubscribe: vi.fn(async () => true),
  };
}

/**
 * A browser that can do push: a service worker registration, the Push API and the Notification API.
 * `requestPermission` and `subscribe` are the two calls that must only run from a tap.
 */
function pushBrowser(
  options: {
    permission?: NotificationPermission;
    subscribed?: boolean;
    answer?: string;
    /** The subscription held was made with the server's older key. */
    oldKey?: boolean;
    /** `subscribe` needs a tap, as in Safari. */
    needsTap?: boolean;
  } = {},
) {
  const subscription = fakeSubscription();
  const old = fakeSubscription(OLD_ENDPOINT, OLD_KEY_BYTES);
  let current: ReturnType<typeof fakeSubscription> | null = options.subscribed
    ? options.oldKey
      ? old
      : subscription
    : null;
  for (const held of [subscription, old]) {
    held.unsubscribe.mockImplementation(async () => {
      if (current === held) current = null;
      return true;
    });
  }
  const requestPermission = vi.fn(async () => {
    const answer = (options.answer ?? 'granted') as NotificationPermission;
    NotificationStub.permission = answer;
    return answer;
  });
  const NotificationStub = Object.assign(function () {}, {
    permission: options.permission ?? 'default',
    requestPermission,
  });
  const pushManager = {
    getSubscription: vi.fn(async () => current),
    subscribe: vi.fn(async () => {
      // The browser refuses a new key while a subscription with another one exists.
      if (current && current !== subscription) throw new DOMException('', 'InvalidStateError');
      if (options.needsTap) throw new DOMException('', 'NotAllowedError');
      current = subscription;
      return subscription;
    }),
  };
  const registration = Object.assign(new EventTarget(), { pushManager });
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: Object.assign(new EventTarget(), {
      ready: Promise.resolve(registration),
      getRegistration: async () => registration,
    }),
  });
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('Notification', NotificationStub);
  return { requestPermission, pushManager, subscription, old, current: () => current };
}

function setUserAgent(userAgent: string) {
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value: userAgent });
}

function setStandalone(standalone: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: standalone })),
  );
}

/** Taps the switch once the page has finished loading (it is disabled until it knows the browser's state). */
async function tapTurnOn() {
  const button = await screen.findByRole('button', { name: 'Turn on push' });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
}

const noContent = () => new Response(null, { status: 204 });

/** A signed-in server with push keys configured, unless `key` says otherwise. */
function pushApi(
  handler: (call: RecordedCall) => Response | undefined = () => undefined,
  key: Response | (() => Response) = () => envelope('PUSH_KEY', { publicKey: PUBLIC_KEY }),
  startEnabled = false,
) {
  // The server remembers the setting, so `GET /api/me` answers with what the last PATCH set.
  let pushEnabled = startEnabled;
  return mockApi((call) => {
    const custom = handler(call);
    if (custom) return custom;
    if (call.path === '/api/me' && call.method === 'PATCH') {
      pushEnabled = (call.body as { pushEnabled: boolean }).pushEnabled;
      return envelope('ME', { ...me, pushEnabled });
    }
    if (call.path === '/api/me') return envelope('ME', { ...me, pushEnabled });
    if (call.path === '/api/me/guilds') return envelope('GUILD_LIST', { guilds: [] });
    if (call.path.startsWith('/api/events'))
      return envelope('EVENT_PAGE', { events: [], nextCursor: null });
    if (call.path === '/api/push/key') return typeof key === 'function' ? key() : key;
    if (call.path === '/api/push/subscriptions') return noContent();
    return undefined;
  });
}

beforeEach(() => {
  setStandalone(false);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (navigator as { serviceWorker?: unknown }).serviceWorker;
  delete (navigator as { userAgent?: unknown }).userAgent;
  localStorage.clear();
});

describe('push on a capable browser', () => {
  it('never asks for permission or subscribes until the user taps', async () => {
    const browser = pushBrowser();
    pushApi();

    renderApp('/settings');
    const button = await screen.findByRole('button', { name: 'Turn on push' });
    // Everything on the page has loaded, including the key; still nothing has been requested.
    await waitFor(() => expect(button).toBeEnabled());
    expect(browser.requestPermission).not.toHaveBeenCalled();
    expect(browser.pushManager.subscribe).not.toHaveBeenCalled();

    fireEvent.click(button);
    // Inside the tap itself, not a few microtasks later: iOS needs the user gesture to still be live.
    expect(browser.requestPermission).toHaveBeenCalledTimes(1);
    await screen.findByRole('button', { name: 'Turn off push' });
  });

  it('subscribes with the server key, saves the subscription, then sets pushEnabled', async () => {
    const browser = pushBrowser();
    const calls = pushApi();

    renderApp('/settings');
    await tapTurnOn();
    await screen.findByRole('button', { name: 'Turn off push' });

    const [options] = browser.pushManager.subscribe.mock.calls[0] as unknown as [
      { userVisibleOnly: boolean; applicationServerKey: Uint8Array },
    ];
    expect(options.userVisibleOnly).toBe(true);
    expect(Array.from(options.applicationServerKey)).toEqual(Array.from(KEY_BYTES));

    const writes = calls.filter((c) => c.method !== 'GET');
    expect(writes.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/push/subscriptions',
      'PATCH /api/me',
    ]);
    expect(writes[0]!.body).toEqual({
      endpoint: ENDPOINT,
      keys: { p256dh: 'p256dh-key', auth: 'auth-key' },
    });
    expect(writes[1]!.body).toEqual({ pushEnabled: true });
  });

  it.each([
    ['Turn on push', false, 'POST'],
    ['Turn off push', true, 'DELETE'],
  ])('“%s” keeps the focus while it saves, and sends once', async (name, on, method) => {
    pushBrowser(on ? { permission: 'granted', subscribed: true } : {});
    const calls = pushApi(
      (call) =>
        call.method === method && call.path === '/api/push/subscriptions'
          ? (new Promise<Response>(() => {}) as unknown as Response)
          : undefined,
      undefined,
      on,
    );
    renderApp('/settings');
    const button = await screen.findByRole('button', { name });
    await waitFor(() => expect(button).toBeEnabled());
    // The load's own sync may have saved the subscription again.
    const sent = () => calls.filter((c) => c.method === method).length;
    const before = sent();

    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(sent()).toBe(before + 1));
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toHaveAttribute('disabled');
    expect(button).toHaveFocus();
    fireEvent.click(button);
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
    expect(sent()).toBe(before + 1);
  });

  it('drops the new subscription again when the server refuses it', async () => {
    const browser = pushBrowser();
    pushApi(({ method, path }) =>
      method === 'POST' && path === '/api/push/subscriptions'
        ? jsonResponse(errorEnvelope, 400)
        : undefined,
    );

    renderApp('/settings');
    await tapTurnOn();

    await screen.findByRole('alert');
    expect(browser.subscription.unsubscribe).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Turn off push' })).not.toBeInTheDocument();
  });

  it('explains how to re-enable notifications when the permission is denied', async () => {
    const browser = pushBrowser({ answer: 'denied' });
    const calls = pushApi();

    renderApp('/settings');
    await tapTurnOn();

    const help = await screen.findByText(/blocked for Con-Fuzion in this browser/);
    // The button that was pressed is disabled now, which drops the focus in a browser.
    await waitFor(() => expect(help).toHaveFocus());
    expect(help).toHaveTextContent(/browser’s site settings/);
    expect(browser.pushManager.subscribe).not.toHaveBeenCalled();
    expect(calls.some((c) => c.method !== 'GET')).toBe(false);
  });

  it('shows the same help up front when the permission was denied earlier', async () => {
    const browser = pushBrowser({ permission: 'denied' });
    pushApi();

    renderApp('/settings');
    await screen.findByText(/blocked for Con-Fuzion in this browser/);
    expect(screen.getByRole('button', { name: 'Turn on push' })).toBeDisabled();
    expect(browser.requestPermission).not.toHaveBeenCalled();
  });

  it('stays off, and says so, when the permission prompt is closed', async () => {
    pushBrowser({ answer: 'default' });
    const calls = pushApi();

    renderApp('/settings');
    await tapTurnOn();

    await screen.findByText(/closed the browser’s permission prompt/);
    expect(calls.some((c) => c.method !== 'GET')).toBe(false);
  });

  it('turning it off removes the subscription from the server and the browser', async () => {
    const browser = pushBrowser({ permission: 'granted', subscribed: true });
    const calls = pushApi(undefined, undefined, true);

    renderApp('/settings');
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off push' }));

    await waitFor(() => expect(browser.subscription.unsubscribe).toHaveBeenCalled());
    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'PATCH').map((c) => c.body)).toEqual([
        { pushEnabled: false },
      ]),
    );
    const writes = calls.filter((c) => c.method !== 'GET');
    expect(writes.map((c) => `${c.method} ${c.path}`)).toEqual([
      // Sent again when the page loaded.
      'POST /api/push/subscriptions',
      'DELETE /api/push/subscriptions',
      'PATCH /api/me',
    ]);
    expect(writes[1]!.body).toEqual({ endpoint: ENDPOINT });
  });
});

const writesOf = (calls: RecordedCall[]) =>
  calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`);

describe('once per load, after /api/me answers', () => {
  it('hands the subscription to the server again when push is on, so it’s this person’s', async () => {
    const browser = pushBrowser({ permission: 'granted', subscribed: true });
    const calls = pushApi(undefined, undefined, true);

    renderApp('/settings');
    await screen.findByRole('button', { name: 'Turn off push' });

    const saves = calls.filter((c) => c.method === 'POST' && c.path === '/api/push/subscriptions');
    expect(saves.map((c) => c.body)).toEqual([
      { endpoint: ENDPOINT, keys: { p256dh: 'p256dh-key', auth: 'auth-key' } },
    ]);
    expect(writesOf(calls)).toEqual(['POST /api/push/subscriptions']);
    expect(browser.subscription.unsubscribe).not.toHaveBeenCalled();
  });

  it('sends it once, not on every page', async () => {
    pushBrowser({ permission: 'granted', subscribed: true });
    const calls = pushApi(undefined, undefined, true);

    const router = renderApp('/settings');
    await screen.findByRole('button', { name: 'Turn off push' });
    await router.navigate('/plans');
    await router.navigate('/you');
    await screen.findByRole('button', { name: 'Turn off push' });
    expect(writesOf(calls)).toEqual(['POST /api/push/subscriptions']);
  });

  it('shows push as not on when the server couldn’t be told, until a tap turns it on', async () => {
    const browser = pushBrowser({ permission: 'granted', subscribed: true });
    // Only the load's send fails: the tap's goes through.
    let sends = 0;
    pushApi(
      ({ method, path }) =>
        method === 'POST' && path === '/api/push/subscriptions' && ++sends === 1
          ? jsonResponse(errorEnvelope, 500)
          : undefined,
      undefined,
      true,
    );

    const queryClient = createQueryClient();
    renderApp('/settings', queryClient);
    await tapTurnOn();
    // Nothing is showing push on the other pages, so nothing would keep the flag from being collected.
    // (It was set before the tap cleared it: only the lifetime is checked.)
    expect(queryClient.getQueryCache().find({ queryKey: syncFailedKey })?.gcTime).toBe(Infinity);
    // The browser keeps its subscription; it's the server that may not have it.
    expect(browser.subscription.unsubscribe).not.toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: 'Turn off push' })).toBeInTheDocument();
    expect(sends).toBe(2);
  });

  it('removes a subscription left in the browser when push is off for the person signed in', async () => {
    const browser = pushBrowser({ permission: 'granted', subscribed: true });
    const calls = pushApi();

    renderApp('/settings');
    await screen.findByRole('button', { name: 'Turn on push' });
    await waitFor(() => expect(browser.current()).toBeNull());

    expect(browser.subscription.unsubscribe).toHaveBeenCalled();
    expect(writesOf(calls)).toEqual(['DELETE /api/push/subscriptions']);
    expect(browser.requestPermission).not.toHaveBeenCalled();
  });

  it('removes it even when the server call fails', async () => {
    const browser = pushBrowser({ permission: 'granted', subscribed: true });
    pushApi(({ method, path }) =>
      method === 'DELETE' && path === '/api/push/subscriptions'
        ? jsonResponse(errorEnvelope, 500)
        : undefined,
    );

    renderApp('/settings');
    await waitFor(() => expect(browser.current()).toBeNull());
    await screen.findByRole('button', { name: 'Turn on push' });
  });

  it('replaces a subscription made with an older server key, without a prompt', async () => {
    const browser = pushBrowser({ permission: 'granted', subscribed: true, oldKey: true });
    const calls = pushApi(undefined, undefined, true);

    renderApp('/settings');
    await screen.findByRole('button', { name: 'Turn off push' });

    expect(browser.old.unsubscribe).toHaveBeenCalled();
    expect(browser.current()).toBe(browser.subscription);
    const [options] = browser.pushManager.subscribe.mock.calls[0] as unknown as [
      { applicationServerKey: Uint8Array },
    ];
    expect(Array.from(options.applicationServerKey)).toEqual(Array.from(KEY_BYTES));
    const writes = calls.filter((c) => c.method !== 'GET');
    expect(writes.map((c) => `${c.method} ${c.path}`)).toEqual([
      'DELETE /api/push/subscriptions',
      'POST /api/push/subscriptions',
    ]);
    expect(writes[0]!.body).toEqual({ endpoint: OLD_ENDPOINT });
    expect((writes[1]!.body as { endpoint: string }).endpoint).toBe(ENDPOINT);
    expect(browser.requestPermission).not.toHaveBeenCalled();
  });

  it('offers “Turn on push” when replacing it needs a tap', async () => {
    const browser = pushBrowser({
      permission: 'granted',
      subscribed: true,
      oldKey: true,
      needsTap: true,
    });
    const calls = pushApi(undefined, undefined, true);

    renderApp('/settings');
    await screen.findByRole('button', { name: 'Turn on push' });
    expect(browser.current()).toBeNull();
    expect(writesOf(calls)).toEqual(['DELETE /api/push/subscriptions']);
  });

  it('never subscribes again where the permission isn’t granted any more', async () => {
    const browser = pushBrowser({ permission: 'default', subscribed: true, oldKey: true });
    pushApi(undefined, undefined, true);

    renderApp('/settings');
    await screen.findByRole('button', { name: 'Turn on push' });
    expect(browser.old.unsubscribe).toHaveBeenCalled();
    expect(browser.pushManager.subscribe).not.toHaveBeenCalled();
    expect(browser.requestPermission).not.toHaveBeenCalled();
  });

  it('does nothing offline, where /api/me may be days old', async () => {
    const browser = pushBrowser({ permission: 'granted', subscribed: true });
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const calls = pushApi();

    renderApp('/settings');
    await screen.findByRole('button', { name: 'Turn on push' });
    expect(browser.subscription.unsubscribe).not.toHaveBeenCalled();
    expect(writesOf(calls)).toEqual([]);
  });

  it('asks nothing of the browser or the server when it holds no subscription', async () => {
    const browser = pushBrowser({ permission: 'granted' });
    const calls = pushApi(undefined, undefined, true);

    renderApp('/settings');
    await screen.findByRole('button', { name: 'Turn on push' });
    expect(browser.pushManager.subscribe).not.toHaveBeenCalled();
    expect(writesOf(calls)).toEqual([]);
  });
});

describe('a notification tapped while the app is open', () => {
  it('moves a page outside the sign-in gate too, such as Not found', async () => {
    pushBrowser();
    pushApi();
    const router = renderApp('/no-such-page');
    await screen.findByRole('main');

    act(() => {
      navigator.serviceWorker.dispatchEvent(
        new MessageEvent('message', { data: { type: 'NOTIFICATION_CLICK', url: '/inbox' } }),
      );
    });
    await waitFor(() => expect(router.state.location.pathname).toBe('/inbox'));
  });

  // event-form.test.tsx checks that a half-filled form asks first.
  it('goes to its address inside the app, and only to a path on this origin', async () => {
    pushBrowser({ permission: 'granted' });
    pushApi();
    const router = renderApp('/settings');
    await screen.findByRole('button', { name: 'Turn on push' });

    const click = (data: unknown) =>
      act(() => {
        navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data }));
      });
    click({ type: 'NOTIFICATION_CLICK', url: '//evil.example' });
    click({ type: 'NOTIFICATION_CLICK', url: 'https://evil.example/' });
    click({ type: 'SOMETHING_ELSE', url: '/inbox' });
    click(null);
    expect(router.state.location.pathname).toBe('/you');

    click({ type: 'NOTIFICATION_CLICK', url: '/inbox' });
    await waitFor(() => expect(router.state.location.pathname).toBe('/inbox'));
  });
});

describe('when push is not available', () => {
  it.each([
    ['404, the server has no keys', 404],
    ['501, before the sender exists', 501],
  ])('hides the switch when the key is a %s', async (_name, status) => {
    const browser = pushBrowser();
    pushApi(undefined, () => jsonResponse(errorEnvelope, status));

    renderApp('/settings');
    await screen.findByText(/aren’t set up on this server/);
    expect(screen.queryByRole('button', { name: /push/i })).not.toBeInTheDocument();
    expect(browser.requestPermission).not.toHaveBeenCalled();
  });

  it('offers a retry, not a hidden setting, when the key request fails otherwise', async () => {
    pushBrowser();
    pushApi(undefined, () => jsonResponse(errorEnvelope, 500));

    renderApp('/settings');
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('explains it, and asks the server nothing, in a browser without the Push API', async () => {
    const calls = pushApi();

    renderApp('/settings');
    await screen.findByText(/can’t show push notifications/);
    expect(calls.some((c) => c.path === '/api/push/key')).toBe(false);
  });

  it('gives the Add to Home Screen steps on iOS outside the installed app', async () => {
    setUserAgent(IPHONE);
    // Safari there has no PushManager, so the setting can't even start.
    const calls = pushApi();

    renderApp('/settings');
    await screen.findByText(/push notifications work once Con-Fuzion is on your Home Screen/);
    expect(screen.getByText(/Choose “Add to Home Screen”/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Turn on push' })).not.toBeInTheDocument();
    expect(calls.some((c) => c.path === '/api/push/key')).toBe(false);
  });
});

describe('signing out', () => {
  it('removes this browser’s subscription before the logout request', async () => {
    const browser = pushBrowser({ permission: 'granted', subscribed: true });
    const calls = pushApi(
      ({ method, path }) =>
        method === 'POST' && path === '/api/auth/logout' ? noContent() : undefined,
      undefined,
      true,
    );

    const router = renderApp('/settings');
    await screen.findByRole('button', { name: 'Turn off push' });
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/welcome'));
    expect(writesOf(calls)).toEqual([
      'POST /api/push/subscriptions',
      'DELETE /api/push/subscriptions',
      'POST /api/auth/logout',
    ]);
    expect(browser.subscription.unsubscribe).toHaveBeenCalled();
  });

  it('keeps this browser’s subscription when signing out offline, which keeps the session', async () => {
    const browser = pushBrowser({ permission: 'granted', subscribed: true });
    const calls = pushApi(undefined, undefined, true);

    renderApp('/settings');
    await screen.findByRole('button', { name: 'Turn off push' });
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));

    expect(await screen.findByText('You’re offline. This needs a connection.')).toBeInTheDocument();
    expect(browser.subscription.unsubscribe).not.toHaveBeenCalled();
    expect(writesOf(calls)).toEqual(['POST /api/push/subscriptions']);
    expect(screen.getByRole('button', { name: 'Turn off push' })).toBeInTheDocument();
  });

  it('shows push as off when the sign-out fails after the subscription was dropped', async () => {
    pushBrowser({ permission: 'granted', subscribed: true });
    pushApi(
      ({ method, path }) =>
        method === 'POST' && path === '/api/auth/logout'
          ? jsonResponse(errorEnvelope, 500)
          : undefined,
      undefined,
      true,
    );

    const router = renderApp('/settings');
    await screen.findByRole('button', { name: 'Turn off push' });
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));

    expect(await screen.findByRole('button', { name: 'Turn on push' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/you');
  });

  it('still signs out when the subscription can’t be removed', async () => {
    pushBrowser({ permission: 'granted', subscribed: true });
    const calls = pushApi(
      ({ method, path }) => {
        if (method === 'DELETE' && path === '/api/push/subscriptions') {
          return jsonResponse(errorEnvelope, 500);
        }
        if (method === 'POST' && path === '/api/auth/logout-everywhere') return noContent();
        return undefined;
      },
      undefined,
      true,
    );

    const router = renderApp('/settings');
    await screen.findByRole('button', { name: 'Turn off push' });
    fireEvent.click(screen.getByRole('button', { name: 'Sign out everywhere' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/welcome'));
    expect(calls.some((c) => c.path === '/api/auth/logout-everywhere')).toBe(true);
  });

  it('still signs out when the service worker can’t be asked for the subscription', async () => {
    pushBrowser({ permission: 'granted', subscribed: true });
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: Object.assign(new EventTarget(), {
        ready: new Promise(() => undefined),
        getRegistration: async () => {
          throw new Error('worker is updating');
        },
      }),
    });
    const calls = pushApi(({ method, path }) =>
      method === 'POST' && path === '/api/auth/logout' ? noContent() : undefined,
    );

    const router = renderApp('/settings');
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/welcome'));
    expect(calls.some((c) => c.path === '/api/auth/logout')).toBe(true);
  });

  it('needs no push calls when this browser never subscribed', async () => {
    pushBrowser();
    const calls = pushApi(({ method, path }) =>
      method === 'POST' && path === '/api/auth/logout' ? noContent() : undefined,
    );

    const router = renderApp('/settings');
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/welcome'));
    expect(calls.some((c) => c.path === '/api/push/subscriptions')).toBe(false);
  });
});

describe('detecting what the browser can do', () => {
  it('needs an install on iOS outside standalone mode, and works inside it', () => {
    setUserAgent(IPHONE);
    expect(pushSupport()).toBe('needs-install');
    setStandalone(true);
    pushBrowser();
    expect(pushSupport()).toBe('ok');
  });

  it('is unsupported without a service worker or Push API', () => {
    expect(pushSupport()).toBe('unsupported');
  });

  it('decodes the unpadded base64url key to its 65 bytes', () => {
    expect(Array.from(decodeKey(PUBLIC_KEY))).toEqual(Array.from(KEY_BYTES));
  });
});

describe('onboarding: servers, then notifications', () => {
  it('offers the notifications step after servers on a browser that can do push', async () => {
    pushBrowser();
    pushApi();
    renderApp('/onboarding');
    await screen.findByRole('heading', { name: 'Where can people find you?' });
    expect(
      screen.getByText(
        'You can change this any time on the You page, under Servers. Discord never shows us your messages or a server’s member list.',
      ),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('heading', { name: 'Want a heads-up?' });
    expect(screen.getByText('You can change this any time on the You page.')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Turn on push' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Continue' })).toHaveAttribute('href', '/');
  });

  it('skips the notifications step when the server has no push keys', async () => {
    pushBrowser();
    pushApi(undefined, () => jsonResponse(errorEnvelope, 404));
    renderApp('/onboarding');
    await screen.findByRole('heading', { name: 'Where can people find you?' });
    await waitFor(() => expect(screen.getByRole('link', { name: 'Continue' })).toBeInTheDocument());
  });

  it('skips it on a browser that can’t do push', async () => {
    pushApi();
    renderApp('/onboarding');
    await screen.findByRole('heading', { name: 'Where can people find you?' });
    expect(screen.getByRole('link', { name: 'Continue' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Continue' })).not.toBeInTheDocument();
  });
});
