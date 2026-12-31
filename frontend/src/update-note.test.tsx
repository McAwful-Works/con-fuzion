import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  envelope,
  errorEnvelope,
  fakeUpdates,
  findSignIn,
  jsonResponse,
  me,
  mockApi,
  renderApp,
  setConnection,
} from './test-utils';

const TEXT = 'A new version of Con-Fuzion is ready.';
const HOUR = 60 * 60 * 1000;

const reload = vi.fn();
const note = () => screen.queryByText(TEXT);
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

/** The app, once it has loaded and found its service worker. */
async function open(signedIn = true) {
  mockApi(({ path }) =>
    signedIn && path === '/api/me' ? envelope('ME', me) : jsonResponse(errorEnvelope, 404),
  );
  renderApp(signedIn ? '/nowhere' : '/welcome');
  if (signedIn) await screen.findAllByRole('navigation', { name: 'Main' });
  else await findSignIn();
  await act(async () => {});
}

beforeEach(() => {
  reload.mockReset();
  vi.stubGlobal('location', { ...window.location, reload });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (navigator as { serviceWorker?: unknown }).serviceWorker;
});

describe('the new version note', () => {
  it.each([
    ['signed in', true],
    ['signed out', false],
  ])('shows once a new version is downloaded, %s', async (_, signedIn) => {
    const updates = fakeUpdates();
    await open(signedIn);
    expect(note()).toBeNull();

    const worker = updates.starts();
    expect(note()).toBeNull();
    worker.becomes('installed');

    expect(note()).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Not now' })).toBeInTheDocument();
  });

  it('shows for a version that was still downloading when the page loaded', async () => {
    const updates = fakeUpdates();
    const worker = updates.starts();
    await open();
    expect(note()).toBeNull();
    worker.becomes('installed');
    expect(note()).toBeInTheDocument();
  });

  it('shows for a version that has been waiting since before the page loaded', async () => {
    fakeUpdates().arrives();
    await open();
    expect(note()).toBeInTheDocument();
  });

  it('shows nothing where there is no service worker', async () => {
    await open();
    expect(note()).toBeNull();
  });

  it('is announced politely, in a region that was there before, and leaves the focus alone', async () => {
    const updates = fakeUpdates();
    await open();
    const region = screen.getAllByRole('status').find((el) => el.textContent === '')!;
    const link = screen.getAllByRole('link')[0]!;
    link.focus();

    updates.arrives();

    expect(region).toHaveTextContent(TEXT);
    expect(within(region).queryByRole('button')).toBeNull();
    expect(link).toHaveFocus();
  });

  it('switches to the new version on Refresh, and reloads once it has taken over', async () => {
    const updates = fakeUpdates();
    await open();
    const worker = updates.arrives();

    click('Refresh');
    click('Refresh');
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    expect(reload).not.toHaveBeenCalled();
    worker.becomes('activated');

    expect(reload).toHaveBeenCalledOnce();
  });

  it('doesn’t reload after Not now, even if Refresh was tapped first', async () => {
    const updates = fakeUpdates();
    await open();
    const worker = updates.arrives();

    click('Refresh');
    click('Not now');
    worker.becomes('activated');

    expect(reload).not.toHaveBeenCalled();
  });

  it('keeps the page and the note when another tab refreshes, and can still refresh', async () => {
    const updates = fakeUpdates();
    await open();
    updates.arrives().becomes('activated');

    expect(reload).not.toHaveBeenCalled();
    expect(note()).toBeInTheDocument();

    click('Refresh');
    expect(reload).toHaveBeenCalledOnce();
  });

  it('stays away after Not now, until another version arrives', async () => {
    const updates = fakeUpdates();
    await open();
    const worker = updates.arrives();

    click('Not now');
    expect(note()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
    worker.becomes('activated');
    expect(note()).toBeNull();

    updates.arrives();
    expect(note()).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('looking for a new version', () => {
  const START = new Date('2030-06-01T12:00:00Z').getTime();
  const show = (state: DocumentVisibilityState = 'visible') => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
    document.dispatchEvent(new Event('visibilitychange'));
  };

  it('looks when the app comes back into view, at most once an hour', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: START });
    const { update } = fakeUpdates().registration;
    await open();

    vi.setSystemTime(START + HOUR - 1);
    show();
    expect(update).not.toHaveBeenCalled();
    vi.setSystemTime(START + HOUR);
    show('hidden');
    expect(update).not.toHaveBeenCalled();
    show();
    expect(update).toHaveBeenCalledTimes(1);

    vi.setSystemTime(START + 2 * HOUR - 1);
    show();
    expect(update).toHaveBeenCalledTimes(1);
    vi.setSystemTime(START + 2 * HOUR);
    show();
    expect(update).toHaveBeenCalledTimes(2);
  });

  it('doesn’t look while offline, and does the next time it’s seen online', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: START });
    const { update } = fakeUpdates().registration;
    await open();
    vi.setSystemTime(START + HOUR);

    act(() => setConnection(false));
    show();
    expect(update).not.toHaveBeenCalled();

    act(() => setConnection(true));
    show();
    expect(update).toHaveBeenCalledOnce();
  });

  it('shows nothing when the check fails', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: START });
    const { registration } = fakeUpdates();
    registration.update.mockRejectedValue(new TypeError('Failed to fetch'));
    await open();
    vi.setSystemTime(START + HOUR);

    await act(async () => show());

    expect(registration.update).toHaveBeenCalledOnce();
    expect(note()).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
