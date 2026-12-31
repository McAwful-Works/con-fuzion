import { Clock } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { usePlans, type Event } from '../../api/events';
import { monthOf } from '../../components/month';
import { MonthGrid } from '../../components/MonthGrid';
import { byStartDay, counted, KINDS, kindOf } from '../plans/PlanCalendar';
import { dayParts } from './cardTime';
import { Field, FieldError } from './formFields';
import { dayHeading, dayKey, shownZone } from './time';
import { useViewerZone } from './useViewerZone';
import type { EventFormValues, SectionProps } from './validation';
import { Bdi } from '../../components/Bdi';

/** The quick times: 10 AM to 8 PM, every 2 hours. */
const QUICK = ['10:00', '12:00', '14:00', '16:00', '18:00', '20:00'];

const CHIP =
  'rounded-control border-control-outline bg-surface-raised inline-flex min-h-11 items-center gap-1.5 border-2 px-3 text-sm font-bold aria-pressed:border-transparent aria-pressed:bg-surface-inverse aria-pressed:text-ink-inverse';

type Picked = EventFormValues['startPicked'];

/** The day and time in a `datetime-local` value. Years the grid can't draw count as neither. */
function split(local: string): Picked {
  const match = /^((?:19|2\d)\d\d-\d\d-\d\d)T(\d\d:\d\d)/.exec(local);
  return { day: match?.[1] ?? null, time: match?.[2] ?? null };
}

function clock(iso: string, timeZone: string, withZoneName = false): string {
  return new Intl.DateTimeFormat(undefined, {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    ...(withZoneName && { timeZoneName: 'short' }),
  }).format(new Date(iso));
}

/** What the list says after a plan's title, unless you're simply going. */
const NOTES: Partial<Record<ReturnType<typeof kindOf>, string>> = {
  waiting: 'waitlisted',
  offer: 'spot offered',
  hosting: 'hosting',
};

const Dot = ({ plan, className = '' }: { plan: Event; className?: string }) => (
  <span
    aria-hidden="true"
    data-dot={plan.id}
    className={`size-1.75 shrink-0 rounded-full ${KINDS[kindOf(plan)].dot} ${className}`}
  />
);

/**
 * When an event starts: a day picked on a month grid that dots your own plans, then a quick time,
 * or "Other…" for the date and time field. All of it writes the same `datetime-local` text, read in
 * the event's zone. `children` go in the column beside the grid.
 */
export function StartPicker({
  values,
  errors,
  set,
  event,
  children,
}: SectionProps & { event?: Event; children: ReactNode }) {
  const timeId = useId();
  const errorId = useId();
  const agendaId = useId();
  const viewerZone = useViewerZone();
  const zone = shownZone(values.timeZone, viewerZone);
  const [now] = useState(() => new Date().toISOString());
  // Where the event is: a day is past once it's over there.
  const today = dayKey(now, zone);
  // An edit may keep a start that has passed, so its day can always be picked again.
  const original = event && dayKey(event.startsAt, shownZone(event.timeZone, viewerZone));

  const { day, time } = values.startsAt ? split(values.startsAt) : values.startPicked;
  const [month, setMonth] = useState(() => monthOf(day ?? today));
  const [other, setOther] = useState(() => time !== null && !QUICK.includes(time));

  function pick(next: Picked) {
    const whole = next.day && next.time;
    set('startPicked', whole ? { day: null, time: null } : next);
    set('startsAt', whole ? `${next.day}T${next.time}` : '');
  }

  function type(value: string) {
    const typed = split(value);
    set('startPicked', { day: null, time: null });
    if (typed.day) setMonth(monthOf(typed.day));
    set('startsAt', value);
  }

  // Your own plans, without the one being edited. Their days are the meetup's zone's, like the
  // picked day (owner's decision on #159); My plans uses your own zone.
  const plans = usePlans();
  const mine = (plans.data ?? []).filter((p) => p.status !== 'CANCELLED' && p.id !== event?.id);
  const byDay = byStartDay(mine, zone);
  const on = (key: string) => byDay.get(key) ?? [];
  const agenda = day ? on(day) : [];
  const parts = day ? dayParts(day) : null;

  return (
    <fieldset className="min-w-0">
      <legend className="field-label mb-1.5">Starts</legend>
      <div className="@container">
        <div className="grid items-start gap-4 @min-[38.5rem]:grid-cols-[22.5rem_minmax(0,1fr)]">
          <MonthGrid
            month={month}
            onMonthChange={setMonth}
            selected={day}
            onSelect={(picked) => pick({ day: picked, time })}
            today={today}
            isDisabled={(key) => key < today && key !== original}
            dayLabel={(key) => counted(on(key).length, 'plan')}
            renderDay={(key) => (
              <span className="mt-1 flex gap-0.75">
                {on(key)
                  .slice(0, 3)
                  .map((p) => (
                    <Dot key={p.id} plan={p} />
                  ))}
              </span>
            )}
          >
            <p className="hint px-1.5 pt-2 pb-1">
              {plans.isError
                ? 'Your plans couldn’t load, so they aren’t shown.'
                : 'Dots are your own plans.'}{' '}
              Past days can’t be picked.
            </p>
          </MonthGrid>

          <div className="min-w-0 space-y-4">
            <div className="space-y-2">
              <p id={timeId} className="field-label">
                {parts ? `${parts.weekday}, ${parts.date} · start time` : 'Start time'}
              </p>
              <div
                role="group"
                aria-labelledby={timeId}
                aria-describedby={!other && errors.startsAt ? errorId : undefined}
                className="flex flex-wrap gap-2"
              >
                {QUICK.map((quick) => (
                  <button
                    key={quick}
                    type="button"
                    className={CHIP}
                    aria-pressed={!other && quick === time}
                    onClick={() => {
                      setOther(false);
                      pick({ day, time: quick });
                    }}
                  >
                    {clock(`1970-01-01T${quick}:00Z`, 'UTC')}
                  </button>
                ))}
                <button
                  type="button"
                  className={CHIP}
                  aria-pressed={other}
                  onClick={() => setOther(true)}
                >
                  <Clock aria-hidden="true" className="size-4" />
                  Other…
                </button>
              </div>
              {other ? (
                <Field label="Starts" error={errors.startsAt}>
                  {(p) => (
                    <input
                      {...p}
                      type="datetime-local"
                      value={values.startsAt}
                      onChange={(e) => type(e.target.value)}
                    />
                  )}
                </Field>
              ) : (
                <FieldError id={errorId}>{errors.startsAt}</FieldError>
              )}
            </div>

            {agenda.length > 0 && (
              <section
                aria-labelledby={agendaId}
                className="rounded-card border-control-outline bg-surface-sunken space-y-1.5 border-2 px-3.5 py-3"
              >
                <h3 id={agendaId} className="text-sm font-extrabold">
                  Already that day
                </h3>
                <ul className="space-y-1 text-sm">
                  {agenda.map((p) => {
                    // The plan's own date and zone, where they differ from what's being picked.
                    const own = shownZone(p.timeZone, viewerZone);
                    const ownDay = dayKey(p.startsAt, own);
                    const note = NOTES[kindOf(p)];
                    return (
                      <li key={p.id} className="flex gap-2">
                        <Dot plan={p} className="mt-1.5" />
                        <span className="min-w-0 break-words">
                          {ownDay !== day && `${dayHeading(ownDay)} · `}
                          {clock(p.startsAt, own, own !== zone)} · <Bdi>{p.title}</Bdi>{' '}
                          {note && <span className="text-ink-muted">({note})</span>}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
            {children}
          </div>
        </div>
      </div>
    </fieldset>
  );
}
