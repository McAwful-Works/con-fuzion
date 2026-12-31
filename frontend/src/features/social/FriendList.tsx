import { Ban, Flag, UserMinus } from 'lucide-react';
import { useState } from 'react';
import { useFriends, type Person } from '../../api/social';
import { CardList } from '../../components/CardList';
import { ErrorState } from '../../components/ErrorState';
import { focusAfter } from '../../components/focus';
import { Skeleton } from '../../components/Skeleton';
import { ReportSheet } from '../reports/ReportSheet';
import { BlockConfirm, RemoveFriendConfirm } from './PersonActions';
import { PersonMenu } from './PersonMenu';
import { PersonRow } from './PersonRow';
import { Bdi } from '../../components/Bdi';
import { isolate } from '../../components/isolate';

function FriendRow({ person }: { person: Person }) {
  const [asking, setAsking] = useState<'remove' | 'block' | 'report' | null>(null);
  const done = () => setAsking(null);
  // What this person pressed is about to take the row away.
  const [leaving, setLeaving] = useState(false);
  const leave = () => setLeaving(true);
  const name = person.displayName;
  const spoken = isolate(name);
  return (
    <PersonRow
      ref={focusAfter(leaving, 'people-heading')}
      person={person}
      below={
        <>
          {asking === 'remove' && (
            <RemoveFriendConfirm person={person} onSend={leave} onDone={done} />
          )}
          {asking === 'block' && <BlockConfirm person={person} onSend={leave} onDone={done} />}
          {asking === 'report' && (
            <ReportSheet
              targetType="USER"
              targetId={person.id}
              label={<Bdi>{name}</Bdi>}
              blockable={person}
              onBlocked={leave}
              onDone={done}
            />
          )}
        </>
      }
    >
      <PersonMenu
        name={name}
        actions={[
          {
            text: 'Unfriend',
            label: `Unfriend ${spoken}`,
            icon: UserMinus,
            onSelect: () => setAsking('remove'),
          },
          {
            text: 'Block',
            label: `Block ${spoken}`,
            icon: Ban,
            onSelect: () => setAsking('block'),
          },
          {
            text: 'Report',
            label: `Report ${spoken}`,
            icon: Flag,
            onSelect: () => setAsking('report'),
          },
        ]}
      />
    </PersonRow>
  );
}

export function FriendList() {
  const friends = useFriends();

  if (friends.isPending) {
    return (
      <div role="status" aria-label="Loading your friends" className="space-y-3">
        {[0, 1].map((i) => (
          <Skeleton key={i} className="h-16 w-full" />
        ))}
      </div>
    );
  }
  // Only with nothing loaded: a failed background refetch keeps the list.
  if (!friends.data)
    return <ErrorState error={friends.error} onRetry={() => void friends.refetch()} />;
  if (friends.data.length === 0) {
    return <p className="text-ink-muted">No friends yet. Invite someone with a link or QR code.</p>;
  }
  return (
    <CardList aria-label="Your friends">
      {friends.data.map((person) => (
        <FriendRow key={person.id} person={person} />
      ))}
    </CardList>
  );
}
