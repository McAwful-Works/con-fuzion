import { useLayoutEffect, useRef } from 'react';
import { Outlet, useParams } from 'react-router';
import { NotFound } from '../../components/NotFound';
import { useDesktop } from '../../components/shell/useDesktop';
import { ReportQueue } from './ReportQueue';
import { usePageTitle } from '../../components/shell/usePageTitle';

export function NoReportSelected() {
  return <p className="card text-ink-muted p-5">Choose a report to see it here.</p>;
}

/** The space kept above and below the panel, in pixels. */
const GAP = 24;

/**
 * Keeps the panel in view while the queue scrolls, without a scrollbar of its own. One taller than the
 * window moves with the page until its top or bottom is in view, and stays there. `reportId` starts it
 * again from the top, where the page is. Returns the ref of the grid, whose last child is the panel.
 */
function usePanelInView(desktop: boolean, reportId: string | undefined) {
  const ref = useRef<HTMLDivElement>(null);
  // Before the report's heading takes focus, so it's in view by then.
  useLayoutEffect(() => {
    const grid = ref.current;
    if (!grid) return;
    if (!desktop) {
      grid.style.minHeight = '';
      return;
    }
    const panel = grid.lastElementChild as HTMLElement;
    let top: number, start: number, last: number;
    // False until `ScrollRestoration` has put the page where it was, which isn't the moderator scrolling.
    let settled = false;
    const place = () => {
      const height = panel.offsetHeight;
      top = Math.min(GAP, Math.max(top, window.innerHeight - GAP - height));
      panel.style.top = `${top}px`;
      // Showing its top, further up than it started: it needs no room below that any more.
      if (top === GAP) start = Math.min(start, offset());
      // Room for all of the panel, and none taken away that's in view: either would move the page.
      const below = document.documentElement.scrollHeight - window.innerHeight - window.scrollY;
      const inView = grid.offsetHeight - Math.max(0, below);
      grid.style.minHeight = `${Math.max(start + height, inView)}px`;
    };
    /** Where in the grid the panel starts: where the page is now, if it's past the grid's top. */
    const offset = () => Math.max(0, GAP - grid.getBoundingClientRect().top);
    const begin = () => {
      top = GAP;
      start = offset();
      last = window.scrollY;
      place();
    };
    const onScroll = () => {
      if (!settled) return begin();
      top -= window.scrollY - last;
      last = window.scrollY;
      place();
    };
    begin();
    // Room for the page to go back to where it was, which may be past its natural end. What isn't needed
    // goes in the first frame.
    grid.style.minHeight = `${grid.offsetHeight + panel.offsetHeight}px`;
    // A frame's callbacks come after its scroll events, so the restoration's has been seen by then.
    const frame = requestAnimationFrame(() => {
      settled = true;
      begin();
    });
    const resized = new ResizeObserver(() => {
      // Still showing its top, so the page may have moved while the report loaded.
      if (top === GAP) start = offset();
      place();
    });
    resized.observe(panel);
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', place);
    return () => {
      cancelAnimationFrame(frame);
      resized.disconnect();
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', place);
    };
  }, [desktop, reportId]);
  return ref;
}

/**
 * The queue and the selected report: side by side on desktop, so a moderator can work through the
 * queue without changing pages. Phones show one or the other.
 */
export function Reports() {
  const desktop = useDesktop();
  const { reportId } = useParams();
  const gridRef = usePanelInView(desktop, reportId);
  // Report IDs are positive whole numbers. Anything else isn't worth asking the server about.
  const unknown = reportId !== undefined && !/^[1-9]\d{0,17}$/.test(reportId);
  // Set here, in each page of the area: the not-found page below says its own.
  usePageTitle(unknown ? undefined : 'Moderation');
  if (unknown) return <NotFound />;
  const selected = reportId !== undefined;

  return (
    <div
      ref={gridRef}
      className="lg:grid lg:grid-cols-[minmax(0,1fr)_18rem] lg:items-start lg:gap-4 xl:grid-cols-[minmax(0,1fr)_23.75rem] xl:gap-6"
    >
      {(desktop || !selected) && <ReportQueue selected={reportId} />}
      {(desktop || selected) && (
        <div className="min-w-0 lg:sticky">
          <Outlet />
        </div>
      )}
    </div>
  );
}
