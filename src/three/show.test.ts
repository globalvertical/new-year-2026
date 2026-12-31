import { describe, expect, it } from 'vitest';
import { batteriesFor, buildShowTimeline, SHOW_DURATION } from './show';

describe('finale show timeline', () => {
  it('desktop has 7 batteries + 2 foreground low; portrait 5-7', () => {
    const desk = batteriesFor(16 / 9);
    expect(desk).toHaveLength(9);
    expect(desk.filter((b) => b.low)).toHaveLength(2);
    expect(new Set(desk.map((b) => b.layer))).toEqual(new Set(['far', 'mid', 'near']));
    const phone = batteriesFor(390 / 844);
    expect(phone.length).toBeGreaterThanOrEqual(5);
    expect(phone.length).toBeLessThanOrEqual(7);
    for (const b of [...desk, ...phone]) {
      expect(b.x).toBeGreaterThanOrEqual(0.03);
      expect(b.x).toBeLessThanOrEqual(0.97);
    }
  });

  it('nothing fires before T-0 and show runs 33-40s', () => {
    for (const aspect of [16 / 9, 390 / 844]) {
      const events = buildShowTimeline(aspect);
      expect(Math.min(...events.map((e) => e.at))).toBeGreaterThanOrEqual(0);
      expect(Math.max(...events.map((e) => e.at))).toBeLessThanOrEqual(SHOW_DURATION);
      expect(Math.max(...events.map((e) => e.at))).toBeGreaterThan(33);
    }
  });

  it('opening 0-2.5s has 6-9 large shells across batteries/layers', () => {
    const opening = buildShowTimeline(16 / 9).filter((e) => e.at <= 2.5 && e.kind === 'shell');
    expect(opening.length).toBeGreaterThanOrEqual(6);
    expect(opening.length).toBeLessThanOrEqual(9 + 2); // + tilted rings at 1.4/1.7s
    expect(new Set(opening.map((e) => e.x)).size).toBeGreaterThanOrEqual(5);
    expect(opening.some((e) => e.shell === 'brocade' && Math.abs(e.x - 0.5) < 0.01)).toBe(true);
  });

  it('covers 10+ shell types plus waterfall/fountain/comet/fan', () => {
    const events = buildShowTimeline(16 / 9);
    const shells = new Set(events.map((e) => e.shell));
    for (const t of [
      'peony', 'peony-core', 'chrysanthemum', 'willow', 'palm', 'ring',
      'crossette', 'brocade', 'crackle', 'multi-break',
      'waterfall', 'fountain', 'comet', 'fan',
    ] as const) {
      expect(shells.has(t), t).toBe(true);
    }
    expect(shells.size).toBeGreaterThanOrEqual(10);
  });

  it('choreography phases are populated with breathing gaps', () => {
    const events = buildShowTimeline(16 / 9);
    const inPhase = (a: number, b: number) => events.filter((e) => e.at >= a && e.at < b).length;
    expect(inPhase(2.5, 10)).toBeGreaterThanOrEqual(8);
    expect(inPhase(10, 18)).toBeGreaterThanOrEqual(10);
    expect(inPhase(18, 26)).toBeGreaterThanOrEqual(10);
    expect(inPhase(26, 33)).toBeGreaterThanOrEqual(14); // densest: ultimate salvo
    expect(inPhase(33, 40)).toBeLessThan(inPhase(26, 33)); // afterglow thins out
    // no dead air longer than ~2s during the main show
    let prev = 0;
    for (const e of events.filter((e) => e.at < 33)) {
      expect(e.at - prev).toBeLessThan(2.2);
      prev = Math.max(prev, e.at);
    }
  });
});
