// Keeps a schedule in step with its staffing when the manager changes it
// after generating: fewer places take people off (or move them to the other
// shift when that shift has room and the move breaks no rule), more places
// show up as unfilled. Every move and removal is reported so the manager can
// confirm it first; nothing else in the schedule changes.
import { DailySchedule, DayAssignmentMap, Employee, ScheduleVersion, ShiftConfig, ShiftType, SpecialDay } from '../types';
import { dayPlan } from './config';
import { assignmentHints } from './validate';

export interface DayFitChange {
  date: string;
  moved: { id: string; from: ShiftType; to: ShiftType }[];
  removed: { id: string; from: ShiftType }[];
}

export interface DayFit {
  day: DailySchedule;
  change: DayFitChange;
}

export const hasChanges = (c: DayFitChange) => c.moved.length + c.removed.length > 0;

const other = (s: ShiftType) => (s === ShiftType.DAY ? ShiftType.NIGHT : ShiftType.DAY);

// Who keeps a place when a shift shrinks: hand-picked (pinned) people first,
// then in the order they are listed
const keepOrder = (ids: string[], pinned: string[]) =>
  [...ids.filter(id => pinned.includes(id)), ...ids.filter(id => !pinned.includes(id))];

// Fits one day of `schedule` to its staffing under `config`. Returns null when
// the day is missing.
export function fitDay(
  schedule: DailySchedule[],
  date: string,
  config: ShiftConfig,
  employees: Employee[],
  history?: DayAssignmentMap
): DayFit | null {
  const day = schedule.find(d => d.date === date);
  if (!day) return null;
  const plan = dayPlan(config, date);
  const places = { [ShiftType.DAY]: plan.req.day, [ShiftType.NIGHT]: plan.req.night };
  const pinned = day.pinned || [];
  const people = { [ShiftType.DAY]: [...day.dayShift], [ShiftType.NIGHT]: [...day.nightShift] };
  const change: DayFitChange = { date, moved: [], removed: [] };

  // People beyond the places of their shift
  const extra: { id: string; from: ShiftType }[] = [];
  for (const s of [ShiftType.DAY, ShiftType.NIGHT]) {
    const ordered = keepOrder(people[s], pinned);
    const keep = new Set(ordered.slice(0, places[s]));
    ordered.slice(places[s]).forEach(id => extra.push({ id, from: s }));
    people[s] = people[s].filter(id => keep.has(id));
  }
  if (!extra.length) return { day, change };

  const byId = new Map(employees.map(e => [e.id, e]));
  const current = (): DailySchedule => ({ ...day, dayShift: people[ShiftType.DAY], nightShift: people[ShiftType.NIGHT] });
  extra.forEach(({ id, from }) => {
    const to = other(from);
    const e = byId.get(id);
    // Move only into an open place, and only if it breaks no rule
    if (e && people[to].length < places[to]) {
      const trial = schedule.map(d => (d.date === date ? current() : d));
      const errors = assignmentHints(trial, e, date, to, config, history, employees).filter(i => i.severity === 'error');
      if (!errors.length) {
        people[to] = [...people[to], id];
        change.moved.push({ id, from, to });
        return;
      }
    }
    change.removed.push({ id, from });
  });

  const removed = new Set(change.removed.map(r => r.id));
  const keptPins = pinned.filter(id => !removed.has(id));
  const next: DailySchedule = {
    ...current(),
    pinned: keptPins.length ? keptPins : undefined,
    carried: undefined, // edited by the manager: no longer last month's copy
  };
  return { day: next, change };
}

// Fits every day of a version that may change: days the manager locked and
// days carried over from last month stay as they are.
export function fitSchedule(
  version: ScheduleVersion,
  config: ShiftConfig,
  employees: Employee[]
): { schedule: DailySchedule[]; changes: DayFitChange[] } {
  let schedule = version.schedule;
  const changes: DayFitChange[] = [];
  version.schedule.forEach(d => {
    if (d.locked || d.carried) return;
    const fit = fitDay(schedule, d.date, config, employees, version.history);
    if (!fit || !hasChanges(fit.change)) return;
    schedule = schedule.map(x => (x.date === d.date ? fit.day : x));
    changes.push(fit.change);
  });
  return { schedule, changes };
}

// After a manual edit: 2 or more people in the morning, nobody at night and
// more morning people than the day calls for means the manager made it a
// full-shift day. Returns the day's new special-day settings (no night
// shift, the morning sized to who is there), or null to leave it alone.
export function fullDayFromEdit(
  before: DailySchedule,
  after: DailySchedule,
  config: ShiftConfig
): SpecialDay | null {
  const plan = dayPlan(config, after.date);
  if (plan.closed || plan.req.night === 0) return null;
  const isFull = (d: DailySchedule) => d.nightShift.length === 0 && d.dayShift.length >= 2 && d.dayShift.length > plan.req.day;
  if (!isFull(after) || isFull(before)) return null;
  return { ...(config.specialDays?.[after.date] || {}), day: after.dayShift.length, night: 0 };
}
