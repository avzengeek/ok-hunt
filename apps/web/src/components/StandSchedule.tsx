// Stand assignments: who sits where, and when.
//
//  - <PinSchedule>   on a stand or blind: who's booked it, and a form to book it.
//  - <ScheduleSheet> from the menu: every booking on the property, by day.
//
// Two people CAN book the same stand at the same time (a phone with no signal
// can't know what others booked). When that happens, both bookings are shown
// with a warning so the hunters sort it out, instead of one silently vanishing.
import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { assignmentConflicts, SIT_PERIODS, type Pin, type SitPeriod, type StandAssignment, type User } from '@ok-hunt/shared';
import * as store from '../offline/store';
import { useDataVersion } from '../offline/hooks';
import { newId, nowIso } from '../ids';
import { dayLabel, localDate } from '../dates';
import { Choice } from './Choice';
import { Sheet } from './Sheet';

const periodLabel = (p: SitPeriod) => SIT_PERIODS.find((x) => x.key === p)!.label.toLowerCase();

/** Upcoming bookings (today on) and the hunters, kept fresh as data syncs. */
function useSchedule(propertyId: string) {
  const [assignments, setAssignments] = useState<StandAssignment[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  // False until the first read: don't flash "nobody's booked" while loading.
  const [loaded, setLoaded] = useState(false);
  const version = useDataVersion();
  useEffect(() => {
    void Promise.all([store.listAssignments(propertyId, localDate(new Date())), store.listUsers()]).then(([a, u]) => {
      setAssignments(a);
      setUsers(u);
      setLoaded(true);
    });
  }, [propertyId, version]);
  const name = (id: string) => users.find((u) => u.id === id)?.display_name ?? 'Unknown hunter';
  return { assignments, users, name, loaded };
}

/** "Kai already has Oak stand Saturday morning." */
function clashText(clashes: StandAssignment[], name: (id: string) => string) {
  return clashes.map((c) => `${name(c.user_id)} (${periodLabel(c.period)})`).join(', ');
}

export function PinSchedule({ pin, propertyId, me, onError }: { pin: { id: string; name: string }; propertyId: string; me: User; onError: (m: string) => void }) {
  const { assignments, users, name, loaded } = useSchedule(propertyId);
  const mine = assignments.filter((a) => a.pin_id === pin.id);
  const [userId, setUserId] = useState(me.id);
  const [date, setDate] = useState(localDate(new Date()));
  const [period, setPeriod] = useState<SitPeriod>('am');
  const [saving, setSaving] = useState(false);

  // Would this booking clash with one already made? Checked as you choose.
  const clashes = assignmentConflicts({ id: '', pin_id: pin.id, hunt_date: date, period }, assignments);

  async function book() {
    setSaving(true);
    try {
      await store.saveAssignment(newId(), { pin_id: pin.id, user_id: userId, hunt_date: date, period, note: '', updated_at: nowIso() });
    } catch (err) {
      onError(`Could not book: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  }

  async function cancel(a: StandAssignment) {
    if (!confirm(`Cancel ${name(a.user_id)} on ${dayLabel(a.hunt_date)} (${periodLabel(a.period)})?`)) return;
    try {
      await store.deleteAssignment(a.id);
    } catch (err) {
      onError(`Could not cancel: ${(err as Error).message}`);
    }
  }

  return (
    <div className="schedule">
      {mine.length ? (
        <ul className="list">
          {mine.map((a) => {
            const clash = assignmentConflicts(a, assignments);
            return (
              <li key={a.id} className="list-row">
                <span className="list-main">
                  <span>{dayLabel(a.hunt_date)}, {periodLabel(a.period)}: {name(a.user_id)}</span>
                  {clash.length > 0 && (
                    <span className="list-sub warn"><AlertTriangle size={15} aria-hidden /> Also booked: {clashText(clash, name)}</span>
                  )}
                </span>
                <button type="button" className="icon-btn" aria-label={`Cancel ${name(a.user_id)} on ${dayLabel(a.hunt_date)}`} onClick={() => cancel(a)}>
                  <X size={20} aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        loaded && <p className="hint">Nobody's booked here yet.</p>
      )}

      <div className="book-form">
        <div className="field-row">
          <div>
            <label className="field-label" htmlFor="book-hunter">Hunter</label>
            <select id="book-hunter" value={userId} onChange={(e) => setUserId(e.target.value)}>
              {users.filter((u) => !u.disabled || u.id === userId).map((u) => (
                <option key={u.id} value={u.id}>{u.display_name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="book-date">Day</label>
            <input id="book-date" type="date" value={date} min={localDate(new Date())} onChange={(e) => e.target.value && setDate(e.target.value)} />
          </div>
        </div>
        <label className="field-label">When</label>
        <Choice label="When" options={SIT_PERIODS} value={period} onChange={(v) => v && setPeriod(v)} />
        {clashes.length > 0 && (
          <p className="hint warn" role="status">
            <AlertTriangle size={16} aria-hidden /> Already booked then: {clashText(clashes, name)}.
          </p>
        )}
        <div className="actions">
          <button type="button" className="btn" disabled={saving} onClick={book}>
            {clashes.length ? 'Book anyway' : `Book ${pin.name}`}
          </button>
        </div>
      </div>
    </div>
  );
}

export function ScheduleSheet({ propertyId, pins, onOpenPin, onClose }: {
  propertyId: string; pins: Pin[]; onOpenPin: (pinId: string) => void; onClose: () => void;
}) {
  const { assignments, name, loaded } = useSchedule(propertyId);
  const pinName = (id: string) => pins.find((p) => p.id === id)?.name ?? 'Deleted stand';
  const byDay = useMemo(() => {
    const groups: { date: string; items: StandAssignment[] }[] = [];
    for (const a of assignments) {
      if (groups.at(-1)?.date !== a.hunt_date) groups.push({ date: a.hunt_date, items: [] });
      groups.at(-1)!.items.push(a);
    }
    return groups;
  }, [assignments]);

  return (
    <Sheet title="Stand schedule" onClose={onClose}>
      {loaded && !byDay.length && (
        <p className="hint">No stands booked. To book one, tap a stand or blind on the map and choose a hunter and day.</p>
      )}
      {byDay.map((day) => (
        <section key={day.date}>
          <h3 className="day-head">{dayLabel(day.date)}</h3>
          <ul className="list">
            {day.items.map((a) => {
              const clash = assignmentConflicts(a, assignments);
              return (
                <li key={a.id}>
                  <button type="button" className="list-row" onClick={() => onOpenPin(a.pin_id)}>
                    <span className="list-main">
                      <span>{pinName(a.pin_id)}</span>
                      <span className="list-sub">{name(a.user_id)}, {periodLabel(a.period)}</span>
                      {clash.length > 0 && (
                        <span className="list-sub warn"><AlertTriangle size={15} aria-hidden /> Double-booked with {clashText(clash, name)}</span>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </Sheet>
  );
}
