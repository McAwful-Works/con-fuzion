import { Navigate, Outlet, useLocation } from 'react-router';
import { ApiError } from '../../api/client';
import { useMe, useSyncTimeZone } from '../../api/me';
import { ErrorState } from '../../components/ErrorState';
import { Skeleton } from '../../components/Skeleton';
import { useSyncPush } from '../push/usePush';
import { invitePath, pendingInvite } from '../social/pendingInvite';
import { usePageTitle } from '../../components/shell/usePageTitle';

/** Layout route for every signed-in screen. A 401 from `GET /api/me` goes to the landing page. */
export function RequireAuth() {
  const me = useMe();
  useSyncTimeZone(me.data);
  useSyncPush(me.data);
  const { pathname } = useLocation();
  // Only when it's this that shows: a page below sets its own.
  usePageTitle(me.isError && !me.data ? 'Something went wrong' : undefined);

  if (me.error instanceof ApiError && me.error.status === 401) {
    return <Navigate to="/welcome" replace />;
  }
  const errorState = <ErrorState error={me.error} onRetry={() => void me.refetch()} />;
  // Only with nobody cached: a failed background refetch must not take the page, and what's typed in it, away.
  if (me.isError && !me.data) return errorState;
  if (!me.data) {
    return (
      <div role="status" aria-label="Loading" className="space-y-3">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }
  // Signed in from an invite link: finish onboarding first, then land on the accept page.
  const waiting = pendingInvite.get();
  if (waiting && pathname !== '/onboarding' && !pathname.startsWith('/invite/')) {
    // An invite that gets a 401 leads back here, so while this fails too they'd redirect forever. No
    // page is lost: with an invite waiting, none was open.
    if (me.isError) return errorState;
    return <Navigate to={invitePath(waiting)} replace />;
  }
  // Someone else signed in from another tab gets their own page, not what the last person typed in this one.
  return <Outlet key={me.data.id} />;
}
