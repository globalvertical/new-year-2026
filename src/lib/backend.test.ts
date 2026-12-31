import { describe, expect, it } from 'vitest';
import { ServerClock, phaseAt, wsUrl, type ShowState } from './backend';

const T0 = Date.parse('2027-01-01T00:00:00+08:00');
const state: ShowState = {
  serverNow: T0 - 60_000,
  targetAt: T0,
  finalCountdownSeconds: 15,
  phase: 'waiting',
  phaseStartedAt: 0,
  nextPhaseAt: T0 - 15_000,
  greetingRevealAt: T0 + 800,
  finaleEndAt: T0 + 38_000,
  cueSheetVersion: 'finale-40s-v1',
};

describe('frontend phase derivation from backend cue times', () => {
  it('T-15/T-1/T0/T+0.8/T+40 boundaries', () => {
    expect(phaseAt(T0 - 15_001, state)).toBe('waiting');
    expect(phaseAt(T0 - 15_000, state)).toBe('final_countdown');
    expect(phaseAt(T0 - 1_000, state)).toBe('final_countdown');
    expect(phaseAt(T0, state)).toBe('fireworks');
    expect(phaseAt(T0 + 799, state)).toBe('fireworks');
    expect(phaseAt(T0 + 800, state)).toBe('greeting');
    expect(phaseAt(T0 + 40_000, state)).toBe('afterglow');
  });

  it('ws url derives from backend base', () => {
    expect(wsUrl('https://x.workers.dev')).toBe('wss://x.workers.dev/ws');
    expect(wsUrl('http://localhost:8787')).toBe('ws://localhost:8787/ws');
  });
});

describe('ServerClock sampling', () => {
  it('anchors to server time with min-RTT sample and advances monotonically', async () => {
    const clock = new ServerClock();
    const serverBase = Date.now() + 5000; // server 5s ahead of this device
    const fake = (async () =>
      new Response(JSON.stringify({ serverNow: serverBase }), {
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch;
    expect(await clock.sample('https://backend.example', fake, 3)).toBe(true);
    expect(Math.abs(clock.now() - serverBase)).toBeLessThan(1000);
    const t1 = clock.now();
    await new Promise((r) => setTimeout(r, 30));
    expect(clock.now()).toBeGreaterThan(t1);
  });

  it('failed sampling does not fabricate a calibrated clock', async () => {
    const clock = new ServerClock();
    const blocked = (async () => { throw new Error('down'); }) as typeof fetch;
    expect(await clock.sample('https://backend.example', blocked, 2)).toBe(false);
    expect(clock.calibrated).toBe(false);
  });
});
