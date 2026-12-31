import { describe, expect, it } from 'vitest';
import { ServerClock, fallbackShowState, phaseAt, sampleOriginDateHeader, wsUrl, type ShowState } from './backend';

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

describe('mobile sync fallbacks', () => {
  it('fallback state keeps a real remaining countdown and correct phases', () => {
    const fb = fallbackShowState(T0 - 5 * 3600_000, T0);
    expect(fb.targetAt).toBe(T0);
    expect(phaseAt(T0 - 5 * 3600_000, fb)).toBe('waiting');
    expect(phaseAt(T0 - 10_000, fb)).toBe('final_countdown');
    expect(phaseAt(T0, fb)).toBe('fireworks');
    expect(phaseAt(T0 + 800, fb)).toBe('greeting');
  });

  it('same-origin Date header calibrates when workers.dev is unreachable', async () => {
    const clock = new ServerClock();
    clock.anchor(Date.now() - 60_000); // device clock a minute slow
    const serverNow = Date.now();
    const fake = (async () =>
      new Response('ok', { headers: { date: new Date(serverNow).toUTCString() } })) as typeof fetch;
    expect(await sampleOriginDateHeader(clock, 'https://example.github.io/new-year-2026/', fake, 2)).toBe(true);
    expect(Math.abs(clock.now() - serverNow)).toBeLessThan(1500);
  });

  it('origin fallback failure leaves the device-anchored clock running', async () => {
    const clock = new ServerClock();
    const anchored = Date.now();
    clock.anchor(anchored);
    const blocked = (async () => { throw new Error('down'); }) as typeof fetch;
    expect(await sampleOriginDateHeader(clock, 'https://example.github.io/', blocked, 1)).toBe(false);
    expect(Math.abs(clock.now() - anchored)).toBeLessThan(1000);
  });
});
