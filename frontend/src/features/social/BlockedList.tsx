import { useBlocks, useUnblock } from '../../api/social';
import { CardList } from '../../components/CardList';
import { ErrorState } from '../../components/ErrorState';
import { whileSaving } from '../../components/focus';
import { Skeleton } from '../../components/Skeleton';
import { PersonRow } from './PersonRow';

export function BlockedNote() {
  return (
    <p className="text-ink-muted text-sm">
      Blocking cuts you off from each other both ways. Unblocking lifts the block but doesn’t bring
      back a friendship or a circle membership.
    </p>
  );
}

/** People → Blocked. Only the blocks you made are listed; unblocking restores nothing. */
export function BlockedList() {
  const blocks = useBlocks();
  const unblock = useUnblock();

  if (blocks.isPending) {
    return (
      <div role="status" aria-label="Loading blocked people" className="space-y-3">
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }
  // Only with nothing loaded: a failed background refetch keeps the list.
  if (!blocks.data)
    return <ErrorState error={blocks.error} onRetry={() => void blocks.refetch()} />;
  if (blocks.data.length === 0)
    return <p className="text-ink-muted">You haven’t blocked anyone.</p>;

  return (
    <div className="space-y-3">
      <CardList aria-label="Blocked people">
        {blocks.data.map((person) => (
          <PersonRow key={person.id} person={person}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              aria-label={`Unblock ${person.displayName}`}
              {...whileSaving(unblock.isPending, () => unblock.mutate(person.id))}
            >
              Unblock
            </button>
          </PersonRow>
        ))}
      </CardList>
      {unblock.isError && <ErrorState error={unblock.error} />}
    </div>
  );
}
