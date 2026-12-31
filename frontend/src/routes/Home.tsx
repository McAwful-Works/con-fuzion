import { Fragment, useRef } from 'react';
import { useDesktop } from '../components/shell/useDesktop';
import { FilterBar } from '../features/discover/FilterBar';
import { SideCards } from '../features/discover/SideCards';
import { useFeedFilters } from '../features/discover/useFeedFilters';
import { EventFeed } from '../features/events/EventFeed';
import { usePageTitle } from '../components/shell/usePageTitle';
import { Bdi } from '../components/Bdi';

/** Discover: the meetups you can see, with your offers, plans and servers beside them on desktop. */
export function Home() {
  usePageTitle('Discover');
  const search = useFeedFilters();
  const allChip = useRef<HTMLButtonElement>(null);
  const { servers } = search;
  const desktop = useDesktop();
  return (
    // `data-discover-page` makes the shell give this page more room. (`data-discover` is React Router's
    // own, on every link.)
    <div
      data-discover-page
      className="lg:grid lg:grid-cols-[minmax(0,1fr)_17rem] lg:items-start lg:gap-8 xl:grid-cols-[minmax(0,1fr)_20rem]"
    >
      <div className="min-w-0 space-y-4">
        <div>
          {servers.length > 0 && (
            <p className="text-ink-muted truncate text-xs font-bold tracking-wider uppercase">
              {servers.map((guild, i) => (
                <Fragment key={guild.id}>
                  {i > 0 && ' · '}
                  <Bdi>{guild.name}</Bdi>
                </Fragment>
              ))}
            </p>
          )}
          <h1 className="text-[1.75rem] leading-tight font-extrabold lg:text-[2.125rem]">
            Discover
          </h1>
        </div>
        <FilterBar {...search} allRef={allChip} />
        <EventFeed
          filters={search.filters}
          waiting={search.waiting}
          onClearFilters={() => {
            search.clear();
            // The button pressed is about to go; don't drop the keyboard to the top of the page.
            allChip.current?.focus();
          }}
        />
      </div>
      {desktop && (
        <aside aria-label="Your plans and servers" className="space-y-4">
          <SideCards />
        </aside>
      )}
    </div>
  );
}
