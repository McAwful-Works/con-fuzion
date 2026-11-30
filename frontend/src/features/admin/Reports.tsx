import { useLayoutEffect, useRef } from 'react';
import { Outlet, useParams } from 'react-router';
import { NotFound } from '../../components/NotFound';
import { useDesktop } from '../../components/shell/useDesktop';
import { ReportQueue } from './ReportQueue';

export function NoReportSelected() {
  return <p className="card text-ink-muted p-5">Choose a report to see it here.</p>;
}

/** The space kept above and below the panel, in pixels. */
const GAP = 24;

/**
 * Keeps the panel in view while the queue scrolls, without a scrollbar of its own. One taller than the
 * window moves with the page until its top or bottom is in view, and stays there. `reportId` starts it
 * again from the top.
 */
function usePanelInView(desktop: boolean, reportId: string | undefined) {
  const ref = useRef<HTMLDivElement>(null);
  // Before the report's heading takes focus, which would otherwise scroll the page to find it.
  useLayoutEffect(() => {
    const panel = ref.current;
    if (!desktop || !panel) return;
    let top = GAP;
    let last = window.scrollY;
    const place = () => {
      const lowest = window.innerHeight - GAP - panel.offsetHeight;
      top = Math.min(GAP, Math.max(top, lowest));
      panel.style.top = `${top}px`;
    };
    const onScroll = () => {
      top -= window.scrollY - last;
      last = window.scrollY;
      place();
    };
    place();
    const resized = new ResizeObserver(place);
    resized.observe(panel);
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', place);
    return () => {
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
  const panelRef = usePanelInView(desktop, reportId);
  // Report IDs are positive whole numbers. Anything else isn't worth asking the server about.
  if (reportId !== undefined && !/^[1-9]\d{0,17}$/.test(reportId)) return <NotFound />;
  const selected = reportId !== undefined;

  return (
    <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_18rem] lg:items-start lg:gap-4 xl:grid-cols-[minmax(0,1fr)_23.75rem] xl:gap-6">
      {(desktop || !selected) && <ReportQueue selected={reportId} />}
      {(desktop || selected) && (
        <div ref={panelRef} className="min-w-0 lg:sticky">
          <Outlet />
        </div>
      )}
    </div>
  );
}
