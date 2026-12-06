import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import { meKey, type Me } from '../../api/me';
import {
  dropSubscription,
  pushKeyQuery,
  pushScope,
  saveSubscription,
  setPushEnabled,
  subscriptionKey,
  syncFailedKey,
  syncSubscription,
} from '../../api/push';
import { pushSupport, subscribeFromTap } from './browserPush';

const syncKey = ['push', 'sync'] as const;

export type TurnOnResult = 'on' | 'denied' | 'dismissed';

/**
 * Turns push on for this browser. Start it straight from a tap, passing `subscribeFromTap(key)` made in the click handler. It subscribes, saves
 * the subscription, then sets `pushEnabled`, because saving a subscription doesn't turn push on (rule 12).
 * If saving fails the browser's new subscription is dropped again, so the two never disagree.
 */
export function useTurnPushOn() {
  const queryClient = useQueryClient();
  return useMutation({
    // `attempt` is `subscribeFromTap(...)`, already started by the click handler: TanStack Query waits
    // a few microtasks before it calls `mutationFn`, which would put the permission prompt (and, on iOS,
    // the subscribe) outside the tap.
    mutationFn: async (attempt: ReturnType<typeof subscribeFromTap>): Promise<TurnOnResult> => {
      const { permission, subscription } = await attempt;
      if (!subscription) return permission === 'denied' ? 'denied' : 'dismissed';
      try {
        await saveSubscription(subscription);
        await setPushEnabled(true);
      } catch (error) {
        await subscription.unsubscribe().catch(() => undefined);
        throw error;
      }
      return 'on';
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: subscriptionKey }),
    onSuccess: (result) => {
      if (result === 'on') {
        queryClient.setQueryData(syncFailedKey, false);
        void queryClient.invalidateQueries({ queryKey: meKey });
      }
    },
  });
}

/** Turning push off: the server forgets this browser, the browser unsubscribes, `pushEnabled` goes off. */
export function useTurnPushOff() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      await dropSubscription(true);
      await setPushEnabled(false);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: subscriptionKey }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: meKey }),
  });
}

/**
 * Once per load and person, after `/me` answers: `syncSubscription`. Offline it waits for the next load,
 * since a cached `/me` may be days old. (On a connection slower than the worker's 5 seconds, `/me` can still
 * be the cached copy; at worst that removes a subscription, and the switch then offers "Turn on push".)
 * It never asks for permission.
 */
export function useSyncPush(me: Me | undefined) {
  const queryClient = useQueryClient();
  const synced = useRef<string | null>(null);
  const { mutate } = useMutation({
    mutationKey: syncKey,
    scope: pushScope,
    mutationFn: (pushEnabled: boolean) =>
      syncSubscription(pushEnabled, () => queryClient.fetchQuery(pushKeyQuery)),
    onSuccess: () => queryClient.setQueryData(syncFailedKey, false),
    // The server may have no row for this browser: don't say push is on until a tap fixes it.
    onError: () => queryClient.setQueryData(syncFailedKey, true),
    onSettled: () => queryClient.invalidateQueries({ queryKey: subscriptionKey }),
  });

  useEffect(() => {
    if (!me || synced.current === me.id) return;
    synced.current = me.id;
    if (pushSupport() === 'ok' && navigator.onLine) mutate(me.pushEnabled);
  }, [me, mutate]);
}

/** True while `useSyncPush` runs: what the browser holds may be about to change, so wait before showing it. */
export function useSyncingPush(): boolean {
  return useIsMutating({ mutationKey: syncKey }) > 0;
}

const SAME_ORIGIN_PATH = /^\/(?![/\\])/;

/**
 * A notification tapped while the app is open: the service worker (public/push-sw.js) hands its address to
 * the window, which goes there inside the app, so a half-filled form asks before it's left.
 */
export function useNotificationClicks() {
  const navigate = useNavigate();
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const worker = navigator.serviceWorker;
    const open = (event: MessageEvent<unknown>) => {
      const data = event.data as { type?: unknown; url?: unknown } | null;
      if (data?.type !== 'NOTIFICATION_CLICK' || typeof data.url !== 'string') return;
      // Only a path on this origin, like the worker itself checks.
      if (SAME_ORIGIN_PATH.test(data.url)) void navigate(data.url);
    };
    worker.addEventListener('message', open);
    return () => worker.removeEventListener('message', open);
  }, [navigate]);
}
