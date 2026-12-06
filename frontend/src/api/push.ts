import { queryOptions, useQuery } from '@tanstack/react-query';
import { currentSubscription, decodeKey, subscribeWithoutTap } from '../features/push/browserPush';
import { api, ApiError, type ContractPath } from './client';
import type { components } from './schema';

type Schemas = components['schemas'];

const KEY_PATH = '/push/key' satisfies ContractPath;
const SUBSCRIPTIONS_PATH = '/push/subscriptions' satisfies ContractPath;

const keyKey = ['push', 'key'] as const;
export const subscriptionKey = ['push', 'subscription'] as const;

/**
 * The load's sync and sign-out run one after the other: a sync that replaced an old-key subscription
 * after sign-out dropped it would leave a live one behind for the person who just left.
 */
export const pushScope = { id: 'push' };

/**
 * The server's VAPID public key. A 404 means the server has no keys (D-014 rule 14) and a 501 is the
 * endpoint before the sender exists; both mean "push isn't offered here", which is `null`, not an error.
 */
export const pushKeyQuery = queryOptions({
  queryKey: keyKey,
  staleTime: Infinity,
  retry: false,
  queryFn: async (): Promise<string | null> => {
    try {
      return (await api<Schemas['ResponseRecordPushKeyResponse']>(KEY_PATH)).body.publicKey;
    } catch (error) {
      if (error instanceof ApiError && (error.status === 404 || error.status === 501)) return null;
      throw error;
    }
  },
});

export function usePushKey(enabled: boolean) {
  return useQuery({ ...pushKeyQuery, enabled });
}

/**
 * Whether the load's sync couldn't make the server agree with this browser. It lives in the query cache
 * so that sign-out clears it, and so that turning push on again can reset it.
 */
export const syncFailedKey = ['push', 'sync-failed'] as const;

function useSyncFailed(): boolean {
  const { data } = useQuery({
    queryKey: syncFailedKey,
    queryFn: () => false,
    initialData: false,
    staleTime: Infinity,
  });
  return data;
}

/**
 * Whether this browser holds a push subscription the server is known to have. After a sync that
 * failed it doesn't count, so push shows as off and a tap can turn it on again.
 */
export function useHasSubscription(enabled: boolean) {
  const failed = useSyncFailed();
  return useQuery({
    queryKey: subscriptionKey,
    enabled,
    queryFn: async () => (await currentSubscription()) !== null,
    select: (held) => held && !failed,
  });
}

export function saveSubscription(subscription: PushSubscription) {
  const { endpoint, keys } = subscription.toJSON();
  if (!endpoint || !keys?.p256dh || !keys.auth) throw new Error('The browser gave no push keys.');
  return api<void>(SUBSCRIPTIONS_PATH, {
    method: 'POST',
    body: {
      endpoint,
      keys: { p256dh: keys.p256dh, auth: keys.auth },
    } satisfies Schemas['PushSubscriptionRequest'],
  });
}

export function setPushEnabled(pushEnabled: boolean) {
  return api<Schemas['ResponseRecordMeResponse']>('/me', {
    method: 'PATCH',
    body: { pushEnabled } satisfies Schemas['UpdateMeRequest'],
  });
}

/**
 * Removes this browser's subscription from the server, then from the browser. The server call comes
 * first because it needs the session; `strict` says whether its failure stops the rest.
 */
export async function dropSubscription(strict: boolean): Promise<void> {
  let subscription: PushSubscription | null = null;
  try {
    subscription = await currentSubscription();
  } catch (error) {
    // A worker that is broken or updating can't be asked; on sign-out that mustn't keep anyone signed in.
    if (strict) throw error;
  }
  if (!subscription) return;
  try {
    await api<void>(SUBSCRIPTIONS_PATH, {
      method: 'DELETE',
      body: { endpoint: subscription.endpoint } satisfies Schemas['PushEndpointRequest'],
    });
  } catch (error) {
    if (strict) throw error;
  }
  try {
    await subscription.unsubscribe();
  } catch (error) {
    if (strict) throw error;
  }
}

/**
 * Sign-out (D-014 rule 18): this browser's subscription goes before the session does, so the next person
 * to sign in here never gets this user's pushes. A failure must not keep anyone signed in.
 */
export function dropSubscriptionBeforeSignOut(): Promise<void> {
  return dropSubscription(false);
}

/** Whether `subscription` was made with `publicKey`. A browser that doesn't say which key it used counts as yes. */
function madeWithKey(subscription: PushSubscription, publicKey: string): boolean {
  const used = subscription.options?.applicationServerKey;
  if (!used) return true;
  const a = new Uint8Array(used);
  const b = decodeKey(publicKey);
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/**
 * Once per load, after `/me` answers: makes this browser's subscription agree with the person signed in, so
 * "push is on" means the server pushes here, and only to them.
 * - Push off for them: a subscription left here (maybe by the last person) is removed.
 * - Push on: it's sent again, which moves it to them (D-014 rule 13) and brings it back after "Sign out
 *   everywhere" elsewhere deleted every server copy.
 * - Made with an older server key: it's replaced, without a prompt. Where that needs a tap, it's only removed,
 *   and the switch offers "Turn on push".
 */
export async function syncSubscription(
  pushEnabled: boolean,
  publicKey: () => Promise<string | null>,
): Promise<void> {
  const subscription = await currentSubscription();
  if (!subscription) return;
  if (!pushEnabled) return dropSubscription(false);
  const key = await publicKey();
  // No keys on the server: nothing is pushed anywhere, so there's nothing to fix.
  if (key === null) return;
  if (madeWithKey(subscription, key)) return void (await saveSubscription(subscription));
  // The browser refuses a new subscription while the old one exists.
  await dropSubscription(false);
  const fresh = await subscribeWithoutTap(key);
  if (!fresh) return;
  try {
    await saveSubscription(fresh);
  } catch (error) {
    // Kept only if the server has it, as when it's turned on from a tap.
    await fresh.unsubscribe().catch(() => undefined);
    throw error;
  }
}
