/**
 * Countdown time logic — pure & testable.
 * Default target: 2027-01-01T00:00:00+08:00 (the 2026 New Year's Eve).
 * Override with VITE_TARGET_TIME at build time (see README).
 */
export const DEFAULT_TARGET_ISO = '2027-01-01T00:00:00+08:00';
export const TIME_ZONE = 'Asia/Shanghai';
const DAY_MS = 24 * 60 * 60 * 1000;

/** Jan 1 00:00 in Asia/Shanghai (UTC+8, no DST) for a given year, as epoch ms. */
export function shanghaiNewYearMs(year: number): number {
  return Date.UTC(year, 0, 1, 0, 0, 0) - 8 * 60 * 60 * 1000;
}

/** Year of an instant as seen in Asia/Shanghai. */
export function shanghaiYear(ms: number): number {
  return new Date(ms + 8 * 60 * 60 * 1000).getUTCFullYear();
}

export interface ResolvedTarget {
  /** Effective target epoch ms (after possible roll-forward). */
  targetMs: number;
  /** Year being welcomed, e.g. 2027. */
  newYear: number;
  /** Year being farewelled, e.g. 2026. */
  oldYear: number;
  rolledForward: boolean;
}

/**
 * Resolve the effective target for `nowMs`.
 * - If the configured target is in the future, or passed within the last 24h
 *   (celebration window), keep it.
 * - If it passed more than 24h ago, roll forward to the next Jan 1 00:00
 *   Asia/Shanghai strictly after `nowMs` (repeating as needed), so labels
 *   derived from the target stay correct year after year.
 */
export function resolveTarget(nowMs: number, configuredIso?: string): ResolvedTarget {
  const parsed = configuredIso ? Date.parse(configuredIso) : NaN;
  let targetMs = Number.isFinite(parsed) ? parsed : Date.parse(DEFAULT_TARGET_ISO);
  let rolledForward = false;
  if (nowMs - targetMs > DAY_MS) {
    // Next Shanghai New Year after now.
    let year = shanghaiYear(nowMs);
    let candidate = shanghaiNewYearMs(year);
    if (candidate <= nowMs) {
      year += 1;
      candidate = shanghaiNewYearMs(year);
    }
    // If the configured target was a custom future-ish date that merely aged
    // out, the next Jan 1 is still the correct evergreen behaviour.
    targetMs = candidate;
    rolledForward = true;
  }
  const newYear = shanghaiYear(targetMs);
  return { targetMs, newYear, oldYear: newYear - 1, rolledForward };
}

export type Phase = 'counting' | 'final-ten' | 'celebration';

export interface CountdownState {
  phase: Phase;
  /** Milliseconds remaining, clamped at 0 (never negative). */
  remainingMs: number;
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
  /** Whole seconds remaining, ceil so 9.2s shows 10 in the final stretch. */
  totalSecondsCeil: number;
}

export function countdownState(nowMs: number, targetMs: number): CountdownState {
  const remainingMs = Math.max(0, targetMs - nowMs);
  const totalSecondsCeil = Math.ceil(remainingMs / 1000);
  const phase: Phase =
    remainingMs <= 0 ? 'celebration' : remainingMs <= 10_000 ? 'final-ten' : 'counting';
  const totalSec = Math.floor(remainingMs / 1000);
  return {
    phase,
    remainingMs,
    days: Math.floor(totalSec / 86400),
    hours: Math.floor((totalSec % 86400) / 3600),
    minutes: Math.floor((totalSec % 3600) / 60),
    seconds: totalSec % 60,
    totalSecondsCeil,
  };
}

/** Test-only fake clock. Never wired to any user-facing UI. */
export class FakeClock {
  constructor(private t: number) {}
  now(): number {
    return this.t;
  }
  set(t: number): void {
    this.t = t;
  }
  advance(ms: number): void {
    this.t += ms;
  }
}

