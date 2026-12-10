/**
 * Run against run: the same simulation before and after a change. Day by day, which days turned good and which turned bad; metric
 * by metric, where each line ends and how often it went backward; and the first day the two runs stop being the same run.
 */
import { scenarioDiff } from './scenario.ts';
import type { DayVerdict, Run } from './simulate.ts';

/** the days (counted from 1) on which a metric moved the wrong way from its last reading */
export function backwardDays(run: Run, metric: string): number[] {
  const better = run.metrics[metric]?.better;
  if (!better) return [];
  const out: number[] = [];
  let last: number | null = null;
  for (const d of run.days) {
    const v = d.metrics[metric];
    if (v === null || v === undefined) continue;
    if (last !== null && (better === 'up' ? v < last : v > last)) out.push(d.day);
    last = v;
  }
  return out;
}

/** a metric's first and last reading in a run (null when it was never read) */
export function span(run: Run, metric: string): { first: number | null; last: number | null } {
  const vs = run.days.map(d => d.metrics[metric]).filter((v): v is number => typeof v === 'number');
  return { first: vs[0] ?? null, last: vs[vs.length - 1] ?? null };
}

export interface DayChange { day: number; before: DayVerdict | null; after: DayVerdict | null; change: 'fixed' | 'broke' | 'same' | 'only before' | 'only after' }
export interface MetricChange {
  name: string;
  better: 'up' | 'down';
  unit?: string;
  before: number | null;
  after: number | null;
  /** how the last reading compares; "unknown" when either run never read it */
  change: 'better' | 'worse' | 'same' | 'unknown';
  backwardBefore: number;
  backwardAfter: number;
}
export interface Comparison {
  days: DayChange[];
  metrics: MetricChange[];
  fixed: number;
  broke: number;
  /** the first day on which the two runs differ in what happened or what the agent returned; null when they never do */
  partsAt: number | null;
  usdBefore: number | null;
  usdAfter: number | null;
  /** how the two runs' scenarios differ, a sentence a difference: empty when they ran the same situation, null when a run was made
   *  before runs kept their scenario. Two runs of different scenarios are not a before and an after of one change */
  scenario: string[] | null;
}

export function compareRuns(before: Run, after: Run): Comparison {
  const n = Math.max(before.days.length, after.days.length);
  const days: DayChange[] = [];
  let partsAt: number | null = null;
  for (let i = 0; i < n; i++) {
    const b = before.days[i], a = after.days[i];
    const change: DayChange['change'] = !b ? 'only after' : !a ? 'only before' : b.verdict === 'bad' && a.verdict === 'good' ? 'fixed' : b.verdict === 'good' && a.verdict === 'bad' ? 'broke' : 'same';
    days.push({ day: i + 1, before: b?.verdict ?? null, after: a?.verdict ?? null, change });
    if (partsAt === null && (!b || !a || JSON.stringify([b.events.map(e => [e.kind, e.text]), b.turns.map(t => [t.kind, t.text, t.error ?? ''])]) !== JSON.stringify([a.events.map(e => [e.kind, e.text]), a.turns.map(t => [t.kind, t.text, t.error ?? ''])]))) partsAt = i + 1;
  }
  const metrics: MetricChange[] = Object.keys({ ...before.metrics, ...after.metrics }).map(name => {
    const m = after.metrics[name] ?? before.metrics[name]!;
    const b = span(before, name).last, a = span(after, name).last;
    const change: MetricChange['change'] = b === null || a === null ? 'unknown' : a === b ? 'same' : (m.better === 'up' ? a > b : a < b) ? 'better' : 'worse';
    return { name, better: m.better, ...(m.unit ? { unit: m.unit } : {}), before: b, after: a, change, backwardBefore: backwardDays(before, name).length, backwardAfter: backwardDays(after, name).length };
  });
  return { days, metrics, fixed: days.filter(d => d.change === 'fixed').length, broke: days.filter(d => d.change === 'broke').length, partsAt, usdBefore: before.totals.usd, usdAfter: after.totals.usd, scenario: before.scenario && after.scenario ? scenarioDiff(before.scenario, after.scenario) : null };
}

/** worth failing a build over: a day that was good is bad, or a metric ends worse */
export const worse = (c: Comparison): boolean => c.broke > 0 || c.metrics.some(m => m.change === 'worse');
