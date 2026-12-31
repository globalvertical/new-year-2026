import { describe, expect, it } from 'vitest';
import { GestureMachine, classifyPose, palmCentre, type Landmark } from './gesture';

/** Build synthetic 21-point landmarks for an open palm or a fist. */
function hand(pose: 'open' | 'fist', cx = 0.5, cy = 0.5): Landmark[] {
  const pts: Landmark[] = Array.from({ length: 21 }, () => ({ x: cx, y: cy }));
  pts[0] = { x: cx, y: cy + 0.16 }; // wrist
  const mcpX = [-0.09, -0.03, 0.03, 0.09];
  const mcpIdx = [5, 9, 13, 17];
  const tipIdx = [8, 12, 16, 20];
  mcpIdx.forEach((idx, i) => {
    pts[idx] = { x: cx + mcpX[i], y: cy };
    pts[tipIdx[i]] =
      pose === 'open'
        ? { x: cx + mcpX[i] * 1.25, y: cy - 0.17 } // extended, far from wrist
        : { x: cx + mcpX[i] * 0.8, y: cy + 0.055 }; // curled back toward wrist
  });
  pts[4] = { x: cx - 0.13, y: cy + 0.02 }; // thumb tip
  return pts;
}

describe('classifyPose', () => {
  it('recognises open palm and fist, rejects junk', () => {
    expect(classifyPose(hand('open'))).toBe('open');
    expect(classifyPose(hand('fist'))).toBe('fist');
    expect(classifyPose(null)).toBe('unknown');
    expect(classifyPose([{ x: 0, y: 0 }])).toBe('unknown');
  });

  it('palm centre tracks the hand', () => {
    const c = palmCentre(hand('open', 0.3, 0.4));
    expect(c.x).toBeCloseTo(0.3, 1);
    expect(c.y).toBeGreaterThan(0.38);
    expect(c.y).toBeLessThan(0.46);
  });
});

describe('GestureMachine', () => {
  it('aim is mirrored for selfie view', () => {
    const m = new GestureMachine();
    const events = m.update(hand('open', 0.25, 0.5), 0);
    const aim = events.find((e) => e.type === 'aim');
    expect(aim && aim.type === 'aim' && aim.x).toBeGreaterThan(0.6);
  });

  it('static open palm never launches', () => {
    const m = new GestureMachine();
    let launches = 0;
    for (let t = 0; t <= 3000; t += 50) {
      for (const e of m.update(hand('open'), t)) {
        if (e.type === 'wave-launch' || e.type === 'release-charged') launches++;
      }
    }
    expect(launches).toBe(0);
  });

  it('fist 0.3s starts charging, ~1.8s to full, open palm releases', () => {
    const m = new GestureMachine();
    m.update(hand('open'), 0);
    // fist from t=100; charging should begin around t=400
    let chargingAt: number | null = null;
    let maxProgress = 0;
    for (let t = 100; t <= 2400; t += 50) {
      for (const e of m.update(hand('fist'), t)) {
        if (e.type === 'charging') {
          chargingAt ??= t;
          maxProgress = Math.max(maxProgress, e.progress);
        }
      }
    }
    expect(chargingAt).not.toBeNull();
    expect(chargingAt!).toBeGreaterThanOrEqual(350);
    expect(chargingAt!).toBeLessThanOrEqual(500);
    expect(maxProgress).toBe(1);
    const events = m.update(hand('open'), 2500);
    const release = events.find((e) => e.type === 'release-charged');
    expect(release && release.type === 'release-charged' && release.charge).toBe(1);
  });

  it('brief fist (<0.3s) then open does not release a charged shell', () => {
    const m = new GestureMachine();
    m.update(hand('fist'), 0);
    m.update(hand('fist'), 150);
    const events = m.update(hand('open'), 200);
    expect(events.some((e) => e.type === 'release-charged')).toBe(false);
  });

  it('fast wave with open palm launches once, cooldown blocks repeats', () => {
    const m = new GestureMachine();
    let launches = 0;
    // sweep x 0.2 -> 0.8 in 300ms (speed 2.0 units/s), then keep waving
    for (let t = 0; t <= 900; t += 30) {
      const x = 0.2 + 0.6 * Math.min(1, t / 300) + (t > 300 ? Math.sin(t / 60) * 0.08 : 0);
      for (const e of m.update(hand('open', x, 0.5), t)) {
        if (e.type === 'wave-launch') launches++;
      }
    }
    expect(launches).toBe(1);
  });

  it('hand lost >0.6s cancels charge without launching', () => {
    const m = new GestureMachine();
    for (let t = 0; t <= 900; t += 50) m.update(hand('fist'), t);
    expect(m.charging).toBe(true);
    let cancelled = false;
    let launched = false;
    for (let t = 950; t <= 2000; t += 50) {
      for (const e of m.update(null, t)) {
        if (e.type === 'charge-cancelled') cancelled = true;
        if (e.type === 'release-charged' || e.type === 'wave-launch') launched = true;
      }
    }
    expect(cancelled).toBe(true);
    expect(launched).toBe(false);
    expect(m.charging).toBe(false);
  });
});
