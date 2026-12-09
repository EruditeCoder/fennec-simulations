/**
 * The pretend clock and the seeded dice. A simulated month has to be the same month every time it is run, or two runs cannot be
 * compared: so time only moves when the simulation moves it, and every random choice comes from one seed.
 */

export interface Clock {
  /** milliseconds since the epoch, as Date.now() gives them */
  now(): number;
  date(): Date;
  iso(): string;
}
export interface PretendClock extends Clock { advance(ms: number): void }

export function pretendClock(start: string | number | Date): PretendClock {
  let t = new Date(start).getTime();
  if (Number.isNaN(t)) throw new Error('The simulation\'s start is not a date: ' + String(start));
  return { now: () => t, date: () => new Date(t), iso: () => new Date(t).toISOString(), advance(ms) { if (!(ms >= 0)) throw new Error('A clock only moves forward.'); t += ms; } };
}

/** a small seeded generator (mulberry32): the same seed gives the same numbers in [0, 1) on every machine */
export function dice(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const DAY_MS = 86_400_000;
