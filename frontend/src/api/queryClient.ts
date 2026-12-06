import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';
import { ApiError, shouldRetry } from './client';
import { endOfflineSession } from './offlineCache';
import { syncFailedKey } from './push';

/**
 * A 401 from any call means the session is gone. Marking `/api/me` stale makes the auth gate
 * refetch it, get its own 401, and send the user to the landing page.
 */
export function createQueryClient() {
  const expire = (error: unknown) => {
    if (error instanceof ApiError && error.status === 401) {
      // The session is over, so the saved copy of its schedule must go too.
      endOfflineSession();
      void queryClient.invalidateQueries({ queryKey: ['me'] });
    }
  };
  const queryClient: QueryClient = new QueryClient({
    // `/api/me` is the gate itself: its own 401 must not trigger another refetch of it.
    queryCache: new QueryCache({
      onError: (error, query) => {
        if (query.queryKey[0] !== 'me') expire(error);
        else if (error instanceof ApiError && error.status === 401) {
          // A failed refetch keeps the old data, and every page outside the gate would still see a
          // signed-in user: the landing page and the gate then redirect to each other forever.
          query.setState({ data: undefined });
          endOfflineSession();
        }
      },
    }),
    mutationCache: new MutationCache({ onError: expire }),
    defaultOptions: {
      queries: { retry: shouldRetry },
      // An action tapped without a connection fails at once and says so. The default would hold it until
      // the connection is back and then send it, long after the person tapped, even from a page they left.
      mutations: { networkMode: 'always' },
    },
  });
  // Set by the load's push sync, often with nothing showing push: it mustn't be collected while it says so.
  queryClient.setQueryDefaults(syncFailedKey, { gcTime: Infinity });
  return queryClient;
}
