// Milestone 10 helpers in the shared package: counting harvests against
// seasons and bag limits, and building a day's plan. No database needed.
import { describe, expect, it } from 'vitest';
import {
  dayPlan, harvestKind, limitWarning, planMessage, tallySeason,
  type HuntLog, type Pin, type Prediction, type Season, type StandAssignment, type WindHour,
} from '@ok-hunt/shared';

const KAI = '00000000-0000-4000-8000-000000000001';
const SAM = '00000000-0000-4000-8000-000000000002';

const season = (over: Partial<Season> = {}): Season => ({
  id: 's1', name: 'Deer gun', species: 'deer', start_date: '2026-11-21', end_date: '2026-12-06',
  bag_limit: 2, limit_per: 'season', limit_sex: 'any', notes: '',
  updated_at: '', created_at: '', deleted_at: null, created_by: null, updated_by: null, server_seq: '1',
  ...over,
});
type L = Pick<HuntLog, 'hunt_date' | 'species' | 'harvests' | 'waterfowl' | 'hunter_ids' | 'created_by' | 'deleted_at'>;
const log = (over: Partial<L>): L => ({
  hunt_date: '2026-11-25', species: ['deer'], harvests: [], waterfowl: null, hunter_ids: [KAI], created_by: KAI, deleted_at: null,
  ...over,
});
const h = (species: string, over: Partial<HuntLog['harvests'][number]> = {}) =>
  ({ species, count: 1, sex: null, notes: '', hunter_id: null, ...over });

describe('what a harvest row is', () => {
  it('reads the words people type', () => {
    expect(harvestKind('Buck', [])).toBe('deer');
    expect(harvestKind('2 does', [])).toBe('deer');
    expect(harvestKind('Green-winged teal', [])).toBe('waterfowl');
    expect(harvestKind('Mallard drake', [])).toBe('waterfowl');
    expect(harvestKind('Gobbler', [])).toBe('turkey');
    expect(harvestKind('Feral hog', [])).toBe('hog');
    expect(harvestKind('Crappie', [])).toBe('fishing');
  });
  it("falls back to the log's only species", () => {
    expect(harvestKind('8 point', ['deer'])).toBe('deer');
    expect(harvestKind('8 point', ['deer', 'hog'])).toBe('other');
  });
});

describe('season tally', () => {
  it('counts each hunter inside the season and warns near the limit', () => {
    const logs = [
      log({ harvests: [h('Buck', { sex: 'male' })] }),                       // Kai (only hunter)
      log({ hunt_date: '2026-11-30', hunter_ids: [KAI, SAM], harvests: [h('Doe', { hunter_id: SAM }), h('Doe')] }),
      log({ hunt_date: '2026-11-10', harvests: [h('Buck')] }),               // before the season
      log({ harvests: [h('Hog')] }),                                          // not deer
      log({ harvests: [h('Buck')], deleted_at: '2026-11-26T00:00:00Z' }),   // deleted
    ];
    const t = tallySeason(season(), logs, '2026-12-01');
    expect(t.state).toBe('open');
    expect(t.hunters).toEqual([
      { hunter_id: KAI, total: 1, today: 0, best_day: 1 },
      { hunter_id: SAM, total: 1, today: 0, best_day: 1 },
      // Two hunters on the log and nobody picked: can't tell whose.
      { hunter_id: null, total: 1, today: 0, best_day: 1 },
    ]);
    expect(limitWarning(season(), t.hunters[0])).toBe('near');
    expect(limitWarning(season(), { ...t.hunters[0], total: 2 })).toBe('at');
    expect(limitWarning(season(), { ...t.hunters[0], total: 3 })).toBe('over');
    expect(limitWarning(season({ bag_limit: null }), t.hunters[0])).toBeNull();
  });

  it('counts only the right sex for a buck-only limit', () => {
    const logs = [log({ harvests: [h('Buck', { sex: 'male' }), h('Doe', { sex: 'female' }), h('Deer')] })];
    expect(tallySeason(season({ limit_sex: 'male' }), logs, '2026-11-25').hunters).toEqual([
      { hunter_id: KAI, total: 1, today: 1, best_day: 1 },
    ]);
  });

  it('uses today for a daily limit, and "Ducks shot" when there are no rows', () => {
    const duck = season({ species: 'waterfowl', bag_limit: 6, limit_per: 'day', start_date: '2026-11-01', end_date: '2027-01-31' });
    const wf = (n: number) => ({ ducks_seen: null, ducks_harvested: n, species: [], flight_first_light: null, flight_mid_morning: null,
      flight_afternoon: null, worked_decoys: null, decoy_spread: '', water_condition: null });
    const logs = [
      log({ hunt_date: '2026-12-01', species: ['waterfowl'], waterfowl: wf(6) }),
      log({ hunt_date: '2026-12-02', species: ['waterfowl'], waterfowl: wf(9), harvests: [h('Mallard', { count: 5 })] }),
    ];
    const [kai] = tallySeason(duck, logs, '2026-12-02').hunters;
    // Day 1 from "Ducks shot" (no rows); day 2 from the rows (5), not the 9.
    expect(kai).toEqual({ hunter_id: KAI, total: 11, today: 5, best_day: 6 });
    expect(limitWarning(duck, kai)).toBe('near');
    expect(tallySeason(duck, logs, '2026-10-01').state).toBe('upcoming');
  });
});

describe('day plan', () => {
  const pin = (id: string, name: string, good: Pin['good_winds']): Pin => ({
    id, name, type: 'stand', good_winds: good, notes: '', attributes: {}, property_id: 'p',
    geom: { type: 'Point', coordinates: [-97.055, 36.12] },
  } as unknown as Pin);
  const sit = (id: string, pin_id: string, user_id: string, period: StandAssignment['period']): StandAssignment => ({
    id, pin_id, user_id, period, hunt_date: '2026-12-11', note: '', property_id: 'p',
    updated_at: '', created_at: '', deleted_at: null, created_by: null, updated_by: null, server_seq: '1',
  });
  const wind: WindHour[] = Array.from({ length: 48 }, (_, i) => ({
    time: new Date(Date.parse('2026-12-11T00:00:00Z') + i * 3600_000).toISOString(), deg: 315, mph: 12,
  }));
  const dayOf = (score: number, label: string) => ({
    date: '2026-12-11', score, label, sunrise: '2026-12-11T13:28:00Z', sunset: '2026-12-11T23:10:00Z',
    shooting: { start: '2026-12-11T12:58:00Z', end: '2026-12-11T23:40:00Z' },
  });
  const pred = (score: number, label: string) => ({ days: [dayOf(score, label)] }) as unknown as Prediction;

  it("lists each sit's wind and fit, morning sits first, with the best forecast", () => {
    const plan = dayPlan({
      date: '2026-12-11',
      predictions: { duck: pred(6, 'Good'), deer: pred(8, 'Great'), fish: null },
      pins: [pin('a', 'Oak stand', ['NW']), pin('b', 'Creek stand', ['S'])],
      assignments: [sit('1', 'b', SAM, 'pm'), sit('2', 'a', KAI, 'am'), sit('3', 'a', SAM, 'all')],
      wind,
    });
    expect(plan.scores.map((s) => s.species)).toEqual(['deer', 'duck']);
    expect(plan.legal.deer?.start).toBe('2026-12-11T12:58:00Z');
    expect(plan.sits.map((s) => `${s.pin_name} ${s.period}`)).toEqual(['Oak stand am', 'Oak stand all', 'Creek stand pm']);
    expect(plan.sits[0].checks).toEqual([expect.objectContaining({ kind: 'morning', fit: 'good' })]);
    expect(plan.sits[1].checks.map((c) => c.kind)).toEqual(['morning', 'evening']);
    expect(plan.sits[2].checks[0].fit).toBe('bad');

    expect(planMessage(plan, KAI, 'America/Chicago')).toBe(
      'Oak stand, morning: NW 12 mph at 8 AM, good wind. Legal light 6:58 AM. Best forecast: Deer 8 (Great).');
    expect(planMessage(plan, '00000000-0000-4000-8000-000000000009', 'America/Chicago')).toBeNull();
  });
});
