import { describe, expect, it } from 'vitest';
import { fitDay, fitSchedule, fullDayFromEdit, hasChanges } from '../src/lib/fitDay';
import { dayPlan, withSpecialDay } from '../src/lib/config';
import { validateSchedule } from '../src/lib/validate';
import { runEngine } from '../src/lib/engine';
import { DailySchedule, ScheduleVersion, ShiftType, WorkerPreference } from '../src/types';
import { config, team, worker } from './helpers';

const day = (date: string, dayShift: string[], nightShift: string[], extra: Partial<DailySchedule> = {}): DailySchedule =>
  ({ date, dayShift, nightShift, ...extra });

// Mon 14 Dec – Wed 16 Dec 2026; Tue has 1 in the morning and 2 at night
const week = (tue: Partial<DailySchedule> = {}, mon: [string[], string[]] = [[], []]): DailySchedule[] => [
  day('2026-12-14', mon[0], mon[1]),
  day('2026-12-15', ['A'], ['B', 'C'], tue),
  day('2026-12-16', [], []),
];
const people = [worker('A'), worker('B'), worker('C'), worker('D')];
const TUE = '2026-12-15';
const withTue = (s: Parameters<typeof withSpecialDay>[2]) => withSpecialDay(config(), TUE, s);

describe('fitting a day to new staffing', () => {
  it('2 in the morning, no night: a night worker moves to the open morning place, the other is taken off', () => {
    const fit = fitDay(week(), TUE, withTue({ day: 2, night: 0 }), people)!;
    expect(fit.change.moved).toEqual([{ id: 'B', from: ShiftType.NIGHT, to: ShiftType.DAY }]);
    expect(fit.change.removed).toEqual([{ id: 'C', from: ShiftType.NIGHT }]);
    expect(fit.day.dayShift).toEqual(['A', 'B']);
    expect(fit.day.nightShift).toEqual([]);
    expect(dayPlan(withTue({ day: 2, night: 0 }), TUE).fullDay).toBe(true);
  });

  it('never moves someone into a rule break (night before → no morning shift)', () => {
    const fit = fitDay(week({}, [[], ['B']]), TUE, withTue({ day: 2, night: 0 }), people)!;
    expect(fit.change.removed).toEqual([{ id: 'B', from: ShiftType.NIGHT }]);
    expect(fit.change.moved).toEqual([{ id: 'C', from: ShiftType.NIGHT, to: ShiftType.DAY }]);
  });

  it('keeps hand-picked (pinned) people when a shift gets fewer places', () => {
    const fit = fitDay(week({ pinned: ['C'] }), TUE, withTue({ night: 1 }), people)!;
    expect(fit.day.nightShift).toEqual(['C']);
    expect(fit.change.removed).toEqual([{ id: 'B', from: ShiftType.NIGHT }]);
    expect(fit.day.pinned).toEqual(['C']);
  });

  it('respects shift types: a day-only worker is not moved to nights', () => {
    const team2 = [worker('A', WorkerPreference.DAY_ONLY), worker('B'), worker('C')];
    const fit = fitDay(week(), TUE, withTue({ day: 0, night: 3 }), team2)!;
    expect(fit.change.removed).toEqual([{ id: 'A', from: ShiftType.DAY }]);
    expect(fit.day.nightShift).toEqual(['B', 'C']);
  });

  it('more places change nothing (they show as unfilled)', () => {
    const schedule = week();
    const fit = fitDay(schedule, TUE, withTue({ day: 3, night: 3 }), people)!;
    expect(hasChanges(fit.change)).toBe(false);
    expect(fit.day).toBe(schedule[1]);
  });

  it('a closed day takes everyone off and clears pins', () => {
    const fit = fitDay(week({ pinned: ['A'] }), TUE, withTue({ closed: true }), people)!;
    expect(fit.change.removed.map(r => r.id)).toEqual(['A', 'B', 'C']);
    expect(fit.day.dayShift).toEqual([]);
    expect(fit.day.nightShift).toEqual([]);
    expect(fit.day.pinned).toBeUndefined();
  });

  it('a hand-edited carried day stops being last month\'s copy; an unchanged one stays', () => {
    expect(fitDay(week({ carried: true }), TUE, withTue({ night: 1 }), people)!.day.carried).toBeUndefined();
    expect(fitDay(week({ carried: true }), TUE, config(), people)!.day.carried).toBe(true);
  });

  it('applying new rules to a version leaves locked and carried days alone', () => {
    const v: ScheduleVersion = {
      id: 'v', timestamp: 0, name: 'v', month: 11, year: 2026, stats: {},
      schedule: [
        day('2026-12-15', ['A'], ['B', 'C']),
        day('2026-12-17', ['A'], ['B', 'C'], { locked: true }),
        day('2026-12-01', ['A'], ['B', 'C'], { carried: true }),
      ],
    };
    const cfg = config();
    for (let i = 0; i < 7; i++) cfg.requirements[i] = { day: 1, night: 1 };
    const { schedule, changes } = fitSchedule(v, cfg, people);
    expect(changes.map(c => c.date)).toEqual(['2026-12-15']);
    expect(schedule[0].nightShift).toEqual(['B']);
    expect(schedule[1]).toBe(v.schedule[1]);
    expect(schedule[2]).toBe(v.schedule[2]);
  });
});

describe('full-shift day from hand edits', () => {
  const cfg = config(); // Tuesday: 1 morning, 2 night
  it('2 in the morning and nobody at night makes it a full-shift day, keeping its name', () => {
    const named = withSpecialDay(cfg, TUE, { label: 'Event' });
    const before = day(TUE, ['A'], ['B']);
    expect(fullDayFromEdit(before, day(TUE, ['A', 'D'], []), named)).toEqual({ label: 'Event', day: 2, night: 0 });
  });

  it('leaves the day alone otherwise', () => {
    const before = day(TUE, ['A'], ['B']);
    expect(fullDayFromEdit(before, day(TUE, ['A'], []), cfg)).toBeNull();          // cleared nights to reassign
    expect(fullDayFromEdit(before, day(TUE, ['A', 'D'], ['B']), cfg)).toBeNull();  // still has a night shift
    expect(fullDayFromEdit(day(TUE, ['A', 'D'], []), day(TUE, ['A', 'D', 'C'], []), cfg)).toBeNull(); // already full
    const twoMornings = withSpecialDay(cfg, TUE, { day: 2 });
    expect(fullDayFromEdit(before, day(TUE, ['A', 'D'], []), twoMornings)).toBeNull(); // 2 is the normal morning
    expect(fullDayFromEdit(before, day(TUE, ['A', 'D'], []), withSpecialDay(cfg, TUE, { closed: true }))).toBeNull();
  });
});

describe('full-shift day rules', () => {
  it('a night-only full day starts in the morning: not right after a night shift', () => {
    const cfg = withSpecialDay(config(), TUE, { day: 0, night: 2 });
    const schedule = [day('2026-12-14', [], ['B']), day(TUE, [], ['B', 'C'])];
    const kinds = validateSchedule(schedule, people, cfg).issues.filter(i => i.empId === 'B').map(i => i.kind);
    expect(kinds).toContain('dayAfterNight');
    // a normal night after a night is fine
    expect(validateSchedule(schedule, people, config()).issues.filter(i => i.kind === 'dayAfterNight')).toEqual([]);
  });

  it('the generator fills full-shift days with no hard-rule breaks', () => {
    const cfg = config();
    cfg.specialDays = { '2026-12-15': { day: 2, night: 0 }, '2026-12-22': { day: 0, night: 2 } };
    const employees = team();
    const res = runEngine({ employees, year: 2026, month: 11, config: cfg, seed: 7, iterations: 15000, restarts: 1 });
    const schedule = res.days.map(d => ({ date: d.date, dayShift: d.dayShift, nightShift: d.nightShift, isPadding: !d.inMonth }));
    const tue = schedule.find(d => d.date === '2026-12-15')!;
    expect(tue.dayShift).toHaveLength(2);
    expect(tue.nightShift).toHaveLength(0);
    const errors = validateSchedule(schedule, employees, cfg).issues.filter(i => i.severity === 'error' && i.kind !== 'empty');
    expect(errors).toEqual([]);
  });
});
