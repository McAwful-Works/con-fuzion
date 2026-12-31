import { Check, Lock } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import {
  REASON_MAX,
  RESOLUTION_NOTE_MAX,
  useEventAction,
  useReport,
  useResolveReport,
  type Report,
  type Resolution,
} from '../../api/admin';
import { useEvent } from '../../api/events';
import { useCancelOutcome, useHasEnded } from '../events/useHasEnded';
import { ErrorState } from '../../components/ErrorState';
import { focusIsFree } from '../../components/focus';
import { Skeleton } from '../../components/Skeleton';
import { useDesktop } from '../../components/shell/useDesktop';
import { Fact, When } from './Fact';
import { STATUS_LABELS, targetName } from './labels';
import { ModAction } from './ModAction';
import { ReasonPill } from './ReasonPill';
import { SuspendAction } from './SuspendAction';

const link = 'inline-flex min-h-11 items-center font-bold underline underline-offset-4';

/** User search matches an exact ID, which is how a report's people are looked up (D-015 rule 14). */
function LookUp({ userId, label }: { userId: string; label: string }) {
  return (
    <Link to={`/admin/users?${new URLSearchParams({ q: userId })}`} className={link}>
      {label}
    </Link>
  );
}

/** In place of a message: a cancel was sent, and `cancelResult` words how it went. */
const CANCEL_SENT = 'cancel';

function EventActions({ eventId }: { eventId: string }) {
  const hide = useEventAction(eventId, 'hide');
  const unhide = useEventAction(eventId, 'unhide');
  const cancel = useEventAction(eventId, 'cancel');
  const event = useEvent(eventId);
  const doneRef = useRef<HTMLParagraphElement>(null);
  // Until it's known how the event stands, everything is offered: the server does nothing for an
  // action that no longer applies. That includes an event this moderator can't open, as when the only
  // report of it is their own (D-015).
  const state = event.isSuccess ? event.data : undefined;
  const cancelled = state?.status === 'CANCELLED';
  const hidden = state && state.hiddenReason !== null;
  const ended = useHasEnded(state);
  const reason = { label: 'Reason (the host reads it)', max: REASON_MAX, required: true };
  // One message for all three, so an earlier "hidden" can't sit beside a later "unhidden".
  const [done, setDone] = useState('');
  const clear = () => setDone('');
  // When the last cancel was answered. The event, loaded again after that, says how it went, and
  // nothing is said until it's in.
  const [cancelAnswered, setCancelAnswered] = useState(0);
  const cancelResult = useCancelOutcome(event, cancelAnswered || null) ?? '';
  const gone = () => {
    // Not in place of an action's own message while it's true: its button goes a moment after it.
    const ours = cancelled ? CANCEL_SENT : hidden ? 'Event hidden.' : 'Event unhidden.';
    setDone((now) => (now === ours ? now : 'That action doesn’t apply to this event now.'));
    doneRef.current?.focus();
  };
  const finish = (close: () => boolean, message: string) => ({
    onSuccess: () => {
      // Its own invalidation has already started the load that will say how it went.
      if (message === CANCEL_SENT) setCancelAnswered(Date.now());
      // The button may be gone, now that the action is done.
      if (close()) doneRef.current?.focus();
      setDone(message);
    },
  });

  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <ModAction
          className="col-span-full"
          primary
          icon={Lock}
          label="Hide event"
          confirm="Hide"
          mutation={hide}
          offered={!cancelled && hidden !== true}
          onGone={gone}
          note={reason}
          onOpen={clear}
          onSubmit={(note, close) => hide.mutate(note, finish(close, 'Event hidden.'))}
        >
          <p className="text-sm">
            Only the host and moderators will be able to open it. People who were going aren’t told.
          </p>
        </ModAction>
        <ModAction
          label="Unhide event"
          confirm="Unhide"
          mutation={unhide}
          offered={!cancelled && hidden !== false}
          onGone={gone}
          onOpen={clear}
          onSubmit={(_, close) => unhide.mutate(undefined, finish(close, 'Event unhidden.'))}
        >
          <p className="text-sm">
            Its audience can open it again. Nobody is told, though any free spots are offered to the
            waitlist.
          </p>
        </ModAction>
        <ModAction
          // Beside Unhide, or on its own.
          className={hidden === false ? 'col-span-full' : ''}
          label="Cancel event"
          confirm="Cancel it"
          mutation={cancel}
          offered={!cancelled && !ended}
          onGone={gone}
          note={reason}
          onOpen={clear}
          onSubmit={(note, close) => cancel.mutate(note, finish(close, CANCEL_SENT))}
        >
          <p className="text-sm">
            People who were going or waiting are told it’s cancelled, without your reason. This
            can’t be undone. An event that has already ended isn’t changed.
          </p>
        </ModAction>
      </div>
      {/* Always there, so screen readers announce the text when it arrives. */}
      <p ref={doneRef} tabIndex={-1} role="status" className="text-sm font-medium">
        {done === CANCEL_SENT ? cancelResult : done}
      </p>
    </>
  );
}

function Resolve({ report }: { report: Report }) {
  const resolve = useResolveReport(String(report.id));
  const [resolution, setResolution] = useState<Resolution | null>(null);
  const doneRef = useRef<HTMLParagraphElement>(null);
  // The button that had focus goes away with the open report.
  useEffect(() => {
    if (resolve.isSuccess && focusIsFree()) doneRef.current?.focus();
  }, [resolve.isSuccess]);

  if (resolve.isSuccess) {
    return (
      <p ref={doneRef} tabIndex={-1} role="status" className="font-medium">
        Report resolved.
      </p>
    );
  }
  // Someone else got there first: say so, now that the report above shows how it ended.
  if (report.status !== 'OPEN') {
    return resolve.isError ? <ErrorState error={resolve.error} /> : null;
  }
  return (
    <ModAction
      icon={Check}
      label="Resolve report"
      confirm="Resolve"
      mutation={resolve}
      onOpen={() => setResolution(null)}
      ready={resolution !== null}
      note={{ label: 'Note for moderators (optional)', max: RESOLUTION_NOTE_MAX }}
      onSubmit={(note, done) =>
        resolve.mutate(
          { resolution: resolution!, resolutionNote: note || null },
          { onSuccess: done },
        )
      }
    >
      <p className="text-sm">
        Act first, then resolve. The reporter is told it was reviewed, and nothing else.
      </p>
      <fieldset>
        <legend className="field-label">How did it end?</legend>
        {(['ACTIONED', 'DISMISSED'] as const).map((value) => (
          <label key={value} className="flex min-h-11 items-center gap-3">
            <input
              type="radio"
              name="resolution"
              checked={resolution === value}
              onChange={() => setResolution(value)}
              className="accent-accent-text size-5 shrink-0"
            />
            <span>{STATUS_LABELS[value]}</span>
          </label>
        ))}
      </fieldset>
    </ModAction>
  );
}

function ReportView({ reportId }: { reportId: string }) {
  const query = useReport(reportId);
  const location = useLocation();
  const desktop = useDesktop();
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Chosen from the queue: move to the report, which on desktop is further on than the next row.
  const chosen = (location.state as { select?: boolean } | null)?.select === true;
  const loaded = query.data !== undefined;
  // Beside the queue it's in view, and finding it would move the queue. An effect event, so that crossing
  // the desktop width doesn't take focus again.
  const focusHeading = useEffectEvent(() => headingRef.current?.focus({ preventScroll: desktop }));
  useEffect(() => {
    if (chosen && loaded) focusHeading();
  }, [chosen, loaded, location.key]);

  if (query.isPending) {
    return (
      <div role="status" aria-label="Loading the report" className="space-y-3">
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (!query.data) {
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  }
  const report = query.data;

  return (
    <article className="card space-y-4 p-4 sm:p-5">
      <Link
        to={{ pathname: '/admin', search: location.search }}
        // On desktop it only closes the report beside the queue. Phones go to another page.
        preventScrollReset={desktop}
        className={`${link} text-sm`}
      >
        Back to reports
      </Link>
      <h2 ref={headingRef} tabIndex={-1} className="text-xl font-extrabold">
        Report {report.id}
      </h2>
      <dl className="grid grid-cols-2 gap-3">
        <Fact label="Status">{STATUS_LABELS[report.status]}</Fact>
        <Fact label="Reason">
          <ReasonPill reason={report.reason} />
        </Fact>
        <Fact label="Reported" className="col-span-full">
          <span className="font-bold">{targetName(report)}</span>
          {report.targetLabel !== null && (
            <span className="block">
              {report.targetType === 'EVENT' ? (
                <Link to={`/events/${report.targetId}`} className={link}>
                  Open event
                </Link>
              ) : (
                <LookUp userId={report.targetId} label="Look up this person" />
              )}
            </span>
          )}
        </Fact>
        <Fact
          label="Reporter’s note"
          className="rounded-control border-control-outline bg-surface-sunken col-span-full border-2 px-3 py-2.5"
        >
          {report.note ?? 'None'}
        </Fact>
        <Fact label="Sent">
          <When iso={report.createdAt} />
        </Fact>
        <Fact label="Reporter">
          {report.reporterId ? (
            <LookUp userId={report.reporterId} label="Look up the reporter" />
          ) : (
            'Account deleted'
          )}
        </Fact>
        {report.handledAt && (
          <>
            <Fact label="Resolved" className="col-span-full">
              <When iso={report.handledAt} />
              {report.handledBy && (
                <span className="block">
                  <LookUp userId={report.handledBy} label="Look up the moderator" />
                </span>
              )}
            </Fact>
            <Fact label="Resolution note" className="col-span-full">
              {report.resolutionNote ?? 'None'}
            </Fact>
          </>
        )}
      </dl>
      <section aria-label="Actions" className="space-y-3">
        {report.targetLabel === null ? (
          <p className="text-ink-muted">What was reported is gone, so there’s only the report.</p>
        ) : report.targetType === 'EVENT' ? (
          <EventActions eventId={report.targetId} />
        ) : (
          <SuspendAction userId={report.targetId} name={report.targetLabel} />
        )}
        <Resolve report={report} />
      </section>
    </article>
  );
}

export function ReportDetail() {
  const { reportId = '' } = useParams();
  return <ReportView key={reportId} reportId={reportId} />;
}
