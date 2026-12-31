import { describe, expect, it } from 'vitest';
import {
  FakeClock, countdownState, resolveTarget, shanghaiNewYearMs,
} from './time';

const TARGET = Date.parse('2027-01-01T00:00:00+08:00');

describe('resolveTarget', () => {
  it('defaults to 2027-01-01 Beijing time, labels 2026 -> 2027', () => {
    const r = resolveTarget(Date.parse('2026-12-31T12:00:00+08:00'));
    expect(r.targetMs).toBe(TARGET);
    expect(r.oldYear).toBe(2026);
    expect(r.newYear).toBe(2027);
    expect(r.rolledForward).toBe(false);
  });

  it('keeps the target during the 24h celebration window', () => {
    const r = resolveTarget(TARGET + 23 * 3600 * 1000);
    expect(r.targetMs).toBe(TARGET);
    expect(r.newYear).toBe(2027);
  });

  it('rolls forward after >24h, labels become 2027 -> 2028', () => {
    const r = resolveTarget(TARGET + 24 * 3600 * 1000 + 1);
    expect(r.rolledForward).toBe(true);
    expect(r.targetMs).toBe(shanghaiNewYearMs(2028));
    expect(r.oldYear).toBe(2027);
    expect(r.newYear).toBe(2028);
  });

  it('honours VITE_TARGET_TIME override and survives bad values', () => {
    const custom = '2030-01-01T00:00:00+08:00';
    expect(resolveTarget(TARGET, custom).targetMs).toBe(Date.parse(custom));
    expect(resolveTarget(TARGET, 'not-a-date').targetMs).toBe(TARGET);
  });
});

describe('countdownState with fake clock', () => {
  it('T-10s enters final-ten', () => {
    const clock = new FakeClock(TARGET - 10_000);
    const s = countdownState(clock.now(), TARGET);
    expect(s.phase).toBe('final-ten');
    expect(s.totalSecondsCeil).toBe(10);
    clock.advance(9_000);
    expect(countdownState(clock.now(), TARGET).totalSecondsCeil).toBe(1);
  });

  it('T-0 and T+1 are celebration, never negative', () => {
    expect(countdownState(TARGET, TARGET).phase).toBe('celebration');
    const after = countdownState(TARGET + 1000, TARGET);
    expect(after.phase).toBe('celebration');
    expect(after.remainingMs).toBe(0);
    expect(after.seconds).toBe(0);
  });

  it('splits days/hours/minutes/seconds', () => {
    const s = countdownState(TARGET - (2 * 86400 + 3 * 3600 + 4 * 60 + 5) * 1000, TARGET);
    expect([s.days, s.hours, s.minutes, s.seconds]).toEqual([2, 3, 4, 5]);
    expect(s.phase).toBe('counting');
  });
});

describe('midnight is Beijing time regardless of visitor timezone', () => {
  it('target instant is identical under any local offset interpretation', () => {
    // The same instant expressed from New York / Los Angeles / London / Shanghai
    const asShanghai = Date.parse('2027-01-01T00:00:00+08:00');
    const asNewYork = Date.parse('2026-12-31T11:00:00-05:00');
    const asLosAngeles = Date.parse('2026-12-31T08:00:00-08:00');
    const asLondon = Date.parse('2026-12-31T16:00:00+00:00');
    expect(asNewYork).toBe(asShanghai);
    expect(asLosAngeles).toBe(asShanghai);
    expect(asLondon).toBe(asShanghai);
    expect(resolveTarget(asShanghai - 60_000).targetMs).toBe(asShanghai);
  });

  it('T-3 / T-0 / T+0.1 / T+3 / T+25 / T+30 phases', () => {
    expect(countdownState(TARGET - 3000, TARGET).phase).toBe('final-ten');
    expect(countdownState(TARGET - 1, TARGET).phase).toBe('final-ten');
    expect(countdownState(TARGET, TARGET).phase).toBe('celebration');
    expect(countdownState(TARGET + 100, TARGET).phase).toBe('celebration');
    expect(countdownState(TARGET + 3000, TARGET).phase).toBe('celebration');
    expect(countdownState(TARGET + 25_000, TARGET).phase).toBe('celebration');
    expect(countdownState(TARGET + 30_000, TARGET).phase).toBe('celebration');
  });

  it('reopen 5 minutes after midnight: celebration; >24h: next year', () => {
    const fiveMin = resolveTarget(TARGET + 5 * 60 * 1000);
    expect(fiveMin.targetMs).toBe(TARGET);
    expect(countdownState(TARGET + 5 * 60 * 1000, fiveMin.targetMs).phase).toBe('celebration');
    const later = resolveTarget(TARGET + 25 * 3600 * 1000);
    expect(later.newYear).toBe(2028);
    expect(countdownState(TARGET + 25 * 3600 * 1000, later.targetMs).phase).toBe('counting');
  });
});
