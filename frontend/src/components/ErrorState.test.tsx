import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { ErrorState } from './ErrorState';

const OFFLINE = 'You’re offline. This needs a connection.';

const goOffline = () => vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
const alert = () => screen.getByRole('alert');

afterEach(() => vi.restoreAllMocks());

describe('ErrorState offline', () => {
  it('says the device is offline when the request never got an answer', () => {
    goOffline();
    render(<ErrorState error={new TypeError('Failed to fetch')} onRetry={() => {}} />);

    expect(alert()).toHaveTextContent(OFFLINE);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it.each<[string, ApiError, RegExp]>([
    ['a rate limit', new ApiError(429), /Too many requests/],
    ['a 409 code', new ApiError(409, 'RSVP_REMOVED'), /You can’t rejoin this event/],
    ['a server error', new ApiError(500), /Something went wrong/],
  ])('keeps the server’s own answer: %s', (_, error, message) => {
    goOffline();
    render(<ErrorState error={error} />);

    expect(alert()).toHaveTextContent(message);
    expect(alert()).not.toHaveTextContent('offline');
  });

  it('doesn’t blame the connection while there is one', () => {
    render(<ErrorState error={new TypeError('Failed to fetch')} />);
    expect(alert()).toHaveTextContent('Something went wrong. Try again.');
  });

  it('follows the connection as it changes', () => {
    render(<ErrorState error={new TypeError('Failed to fetch')} />);
    const online = goOffline();
    act(() => void window.dispatchEvent(new Event('offline')));
    expect(alert()).toHaveTextContent(OFFLINE);

    online.mockReturnValue(true);
    act(() => void window.dispatchEvent(new Event('online')));
    expect(alert()).toHaveTextContent('Something went wrong. Try again.');
  });
});
