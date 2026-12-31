import { useId, useRef, useState } from 'react';
import { REASON_MAX, SUSPEND_MAX_DAYS, useSuspend, useUnsuspend } from '../../api/admin';
import { ModAction } from './ModAction';
import { Bdi } from '../../components/Bdi';
import { isolate } from '../../components/isolate';

/** The local day `days` from today, as a date input writes it (`YYYY-MM-DD`). */
export function localDay(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

interface Props {
  userId: string;
  name: string;
  /** Whether a suspension is in force, so it can be lifted. Leave it out where that isn't known. */
  suspended?: boolean;
}

/**
 * Suspend a person until the start of a day, or lift their suspension. Suspending again replaces the
 * end (D-015 rule 4).
 */
export function SuspendAction({ userId, name, suspended = false }: Props) {
  const suspend = useSuspend(userId);
  const unsuspend = useUnsuspend(userId);
  const doneRef = useRef<HTMLParagraphElement>(null);
  const [date, setDate] = useState('');
  const [done, setDone] = useState('');
  const dateId = useId();
  // Tomorrow at the earliest, since the end must be in the future. The last day is one short of the
  // limit, so a daylight-saving change can't push its midnight past it.
  const first = localDay(1);
  const last = localDay(SUSPEND_MAX_DAYS - 1);

  return (
    // A name can be one long word, and it's on the button and in the report's narrow column.
    <div className="space-y-3 wrap-anywhere">
      {/* Side by side where there's room, until one opens its form. */}
      <div className="flex flex-wrap items-start gap-3 *:flex-1 *:basis-36 *:has-[form]:basis-full">
        <ModAction
          label={
            <>
              Suspend <Bdi>{name}</Bdi>
            </>
          }
          confirm="Suspend"
          mutation={suspend}
          onOpen={() => {
            setDate('');
            setDone('');
          }}
          ready={date >= first && date <= last}
          note={{ label: 'Reason (the person never sees it)', max: REASON_MAX, required: true }}
          onSubmit={(reason, close) =>
            // A date and time with no offset is read as local time.
            suspend.mutate(
              { until: new Date(`${date}T00:00`).toISOString(), reason },
              {
                onSuccess: () => {
                  close();
                  setDone(`${isolate(name)} is suspended.`);
                },
              },
            )
          }
        >
          <p className="text-sm">
            They’re signed out and can’t sign in until then. Their events and RSVPs stay as they
            are.
          </p>
          <div className="field">
            <label htmlFor={dateId} className="field-label">
              Suspended until
            </label>
            <input
              id={dateId}
              type="date"
              value={date}
              min={first}
              max={last}
              required
              onChange={(e) => setDate(e.target.value)}
              className="field-control"
            />
            <p className="hint">
              It ends at the start of that day, your time. Suspensions last less than a year.
            </p>
          </div>
        </ModAction>
        <ModAction
          label={
            <>
              Unsuspend <Bdi>{name}</Bdi>
            </>
          }
          confirm="Unsuspend"
          mutation={unsuspend}
          offered={suspended}
          onGone={() => {
            setDone(`The suspension of ${isolate(name)} is no longer in force.`);
            doneRef.current?.focus();
          }}
          onOpen={() => setDone('')}
          onSubmit={(_, close) =>
            unsuspend.mutate(undefined, {
              onSuccess: () => {
                // The button goes once the search shows the new state.
                if (close()) doneRef.current?.focus();
                setDone(`${isolate(name)} is no longer suspended.`);
              },
            })
          }
        >
          <p className="text-sm">
            Their suspension ends now. It doesn’t sign them in or lift a ban, and they aren’t told.
          </p>
        </ModAction>
      </div>
      {/* Always there, so screen readers announce the text when it arrives. */}
      <p ref={doneRef} tabIndex={-1} role="status" className="text-sm font-medium">
        {done}
      </p>
    </div>
  );
}
