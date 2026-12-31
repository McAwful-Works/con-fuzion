import { useState } from 'react';
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { api, apiDated, fillPath, type ContractPath } from './client';
import { useServerAhead } from './serverClock';
import type { components, operations } from './schema';

type Schemas = components['schemas'];
type ListQuery = NonNullable<operations['getEvents']['parameters']['query']>;
/** Discover's search and filters. They only narrow the feed (D-017); leave out the ones not in use. */
export type FeedFilters = Pick<ListQuery, 'q' | 'guild' | 'friends' | 'hasSpots'>;
export type Event = Schemas['EventResponse'];
export type EventRequest = Schemas['EventRequest'];
export type AudienceEntry = Schemas['AudienceEntryResponse'];
export type AudienceEntryRequest = Schemas['AudienceEntryRequest'];

const EVENTS = '/events' satisfies ContractPath;
const EVENT = '/events/{eventId}' satisfies ContractPath;

/** The limits the API enforces on an event (D-012 and the contract). The server checks them again. */
export const EVENT_TITLE_MAX = 100;
export const EVENT_DESCRIPTION_MAX = 2000;
export const EVENT_LOCATION_MAX = 200;
export const EVENT_TAG_MAX = 30;
/** D-013: the capacity is the whole headcount and the host holds a spot, so at least 2. */
export const EVENT_CAPACITY_MIN = 2;
export const EVENT_CAPACITY_MAX = 10000;
/** D-014: how long a freed spot is held for the next person in line, in minutes (10 minutes to 24 hours). */
export const CONFIRM_WINDOW_MIN = 10;
export const CONFIRM_WINDOW_MAX = 1440;
export const CONFIRM_WINDOW_DEFAULT = 30;
export const AUDIENCE_MAX = 50;
export const FEED_PAGE_SIZE = 20;
const PAGE_LIMIT_MAX = 50;
/** The lengths the API accepts for a search. */
export const SEARCH_MIN = 2;
export const SEARCH_MAX = 100;

const events = ['events'] as const;

/**
 * Discover's feed, a page at a time. Every page asks for the same `filters`. `enabled: false`
 * waits.
 */
export function useEventFeed(filters: FeedFilters = {}, enabled = true) {
  return useInfiniteQuery({
    queryKey: [...events, 'list', 'feed', filters],
    enabled,
    // The last list stays on screen while a new search or filter loads.
    placeholderData: keepPreviousData,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const query = new URLSearchParams({ scope: 'feed', limit: String(FEED_PAGE_SIZE) });
      for (const [name, value] of Object.entries(filters)) query.set(name, String(value));
      if (pageParam) query.set('cursor', pageParam);
      return (await api<Schemas['ResponseRecordEventPageResponse']>(`${EVENTS}?${query}`)).body;
    },
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

/**
 * Everything upcoming that you're hosting, going to, waiting for or offered a spot in (D-014): every
 * page of it, so that the counts are right. The service worker keeps these responses for reading
 * offline.
 */
const plansQuery = {
  queryKey: [...events, 'list', 'plans'],
  // Let the first request go out without a connection, so the saved copy can answer it (the default
  // would pause it until we're back online).
  networkMode: 'offlineFirst' as const,
  queryFn: async () => {
    const plans: Event[] = [];
    // When we asked, on the tab's monotonic clock. `useSavedPlansDate` compares it with the server's clock.
    const askedAt = performance.now();
    // When the server sent the oldest page.
    let sentAt = Infinity;
    let cursor: string | null = null;
    do {
      const query = new URLSearchParams({ scope: 'attending', limit: String(PAGE_LIMIT_MAX) });
      if (cursor) query.set('cursor', cursor);
      const answer = await apiDated<Schemas['ResponseRecordEventPageResponse']>(
        `${EVENTS}?${query}`,
      );
      const page: Schemas['EventPageResponse'] = answer.body.body;
      sentAt = Math.min(sentAt, answer.sentAt);
      plans.push(...page.events);
      cursor = page.nextCursor;
    } while (cursor);
    return { events: plans, sentAt, askedAt };
  },
};

const planEvents = (plans: { events: Event[] }) => plans.events;

/** The plans, for My plans and the side cards. */
export function usePlans() {
  return useQuery({ ...plansQuery, select: planEvents });
}

/**
 * The same plans with `sentAt`, when the server sent them (`NaN` if it didn't say): the saved copy can
 * answer on a slow network too, and may be older than what it's checked against.
 */
export function useDatedPlans(enabled: boolean) {
  return useQuery({ ...plansQuery, enabled });
}

/** A copy asked for no more than this long before the server's clock now says is not called saved. */
const SAVED_AFTER_MS = 10_000;

const planDates = (plans: { sentAt: number; askedAt: number }) => ({
  sentAt: plans.sentAt,
  askedAt: plans.askedAt,
});

/**
 * When the server sent the plans on screen, if they are a copy the service worker saved earlier (it
 * answers for a server that takes over 5 seconds), else `null`: also while it can't be told, because
 * nothing has said what the server's clock reads yet (see `serverClock.ts`).
 *
 * A fresh answer was sent after we asked, so the server's clock then was no later than its `Date`. A saved
 * one was sent before. The server's clock when we asked is worked out from another answer's `Date` and
 * the time since, on the tab's own monotonic clock, so a wrong clock on the device doesn't matter. The
 * margin covers `Date`'s whole seconds and the server's own clocks differing a little.
 */
export function useSavedPlansDate(): number | null {
  const query = useQuery({ ...plansQuery, select: planDates });
  const plans = query.data;
  const ahead = useServerAhead();
  const saved = plans !== undefined && plans.sentAt < ahead + plans.askedAt - SAVED_AFTER_MS;
  // The note doesn't start while the plans are being fetched: if the tab's timer stood still while the
  // device slept, the next answer from the server moves `ahead` by the whole sleep, and plans that were
  // fresh would look saved until their own refetch answers. Once showing it stays, so Try again keeps it.
  const [showing, setShowing] = useState(false);
  const show = saved && (showing || !query.isFetching);
  if (show !== showing) setShowing(show);
  return show && plans ? plans.sentAt : null;
}

export function eventQuery(eventId: string) {
  return {
    queryKey: [...events, 'one', eventId],
    queryFn: async () =>
      (await api<Schemas['ResponseRecordEventResponse']>(fillPath(EVENT, { eventId }))).body,
  };
}

export function useEvent(eventId: string) {
  return useQuery(eventQuery(eventId));
}

export function useCreateEvent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (request: EventRequest) =>
      (
        await api<Schemas['ResponseRecordEventResponse']>(EVENTS, {
          method: 'POST',
          body: request,
        })
      ).body,
    onSuccess: (created) => {
      queryClient.setQueryData([...events, 'one', created.id], created);
      // Not awaited: the form is done once it's saved, and the lists refetch behind it.
      void queryClient.invalidateQueries({ queryKey: [...events, 'list'] });
    },
  });
}

/** `PATCH` is a full replace (D-012): send the whole event, audience included. */
export function useUpdateEvent(eventId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (request: EventRequest) =>
      (
        await api<Schemas['ResponseRecordEventResponse']>(fillPath(EVENT, { eventId }), {
          method: 'PATCH',
          body: request,
        })
      ).body,
    onSuccess: (updated) => {
      queryClient.setQueryData([...events, 'one', eventId], updated);
      // Not awaited, like a new event's.
      void queryClient.invalidateQueries({ queryKey: [...events, 'list'] });
    },
  });
}

export function useCancelEvent(eventId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>(fillPath(EVENT, { eventId }), { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: events }),
  });
}
