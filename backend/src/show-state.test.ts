import { describe, expect, it } from 'vitest';
import { computeState, DEFAULT_CONFIG } from './show-state';
import { corsHeaders, originAllowed, rateLimited, resolveNow, type Env } from './index';

const T0 = DEFAULT_CONFIG.targetAtMs;

describe('backend show state machine (server clock authoritative)', () => {
  it('waiting before 23:59:45, final_countdown T-15..T-1', () => {
    expect(computeState(T0 - 16_000).phase).toBe('waiting');
    expect(computeState(T0 - 15_000).phase).toBe('final_countdown');
    expect(computeState(T0 - 14_000).phase).toBe('final_countdown');
    expect(computeState(T0 - 1_000).phase).toBe('final_countdown');
    expect(computeState(T0 - 1).phase).toBe('final_countdown');
  });

  it('fireworks at T0, greeting at T+0.8, afterglow after finale', () => {
    expect(computeState(T0).phase).toBe('fireworks');
    expect(computeState(T0 + 799).phase).toBe('fireworks');
    expect(computeState(T0 + 800).phase).toBe('greeting');
    expect(computeState(T0 + 3_000).phase).toBe('greeting');
    expect(computeState(T0 + 37_999).phase).toBe('greeting');
    expect(computeState(T0 + 38_000).phase).toBe('afterglow');
    expect(computeState(T0 + 40_000).phase).toBe('afterglow');
  });

  it('state shape carries all cue fields', () => {
    const s = computeState(T0 - 15_000);
    expect(s.targetAt).toBe(T0);
    expect(s.finalCountdownSeconds).toBe(15);
    expect(s.greetingRevealAt).toBe(T0 + 800);
    expect(s.finaleEndAt).toBe(T0 + 38_000);
    expect(s.nextPhaseAt).toBe(T0);
    expect(s.cueSheetVersion).toBeTruthy();
  });

  it('24h celebration then backend rolls to next year waiting', () => {
    const within = computeState(T0 + 23 * 3600 * 1000);
    expect(within.targetAt).toBe(T0);
    expect(within.phase).toBe('afterglow');
    const rolled = computeState(T0 + 25 * 3600 * 1000);
    expect(rolled.targetAt).toBe(Date.parse('2028-01-01T00:00:00+08:00'));
    expect(rolled.phase).toBe('waiting');
  });
});

describe('CORS / Origin / rate limit / test clock guard', () => {
  const env = { ENVIRONMENT: 'production' } as Env;
  const req = (origin?: string, headers: Record<string, string> = {}) =>
    new Request('https://backend.example/ws', {
      headers: { ...(origin ? { Origin: origin } : {}), ...headers },
    });

  it('only allowlisted origins get CORS + WS access', () => {
    expect(originAllowed(req('https://globalvertical.github.io'), env)).toBe(true);
    expect(originAllowed(req('http://localhost:5173'), env)).toBe(true);
    expect(originAllowed(req('https://evil.example'), env)).toBe(false);
    expect(originAllowed(req(), env)).toBe(false);
    expect(corsHeaders(req('https://evil.example'), env)['Access-Control-Allow-Origin']).toBeUndefined();
    expect(corsHeaders(req('https://globalvertical.github.io'), env)['Access-Control-Allow-Origin'])
      .toBe('https://globalvertical.github.io');
  });

  it('test clock is rejected in production without the secret key', () => {
    const before = Date.now();
    const now = resolveNow(req(undefined, { 'x-test-now': String(T0) }), env);
    expect(Math.abs(now - before)).toBeLessThan(5000);
    const devEnv = { ENVIRONMENT: 'development' } as Env;
    expect(resolveNow(req(undefined, { 'x-test-now': String(T0) }), devEnv)).toBe(T0);
    const keyEnv = { ENVIRONMENT: 'production', TEST_CLOCK_KEY: 's3cret' } as Env;
    expect(resolveNow(req(undefined, { 'x-test-now': String(T0), 'x-test-key': 's3cret' }), keyEnv)).toBe(T0);
    expect(resolveNow(req(undefined, { 'x-test-now': String(T0), 'x-test-key': 'wrong' }), keyEnv)).not.toBe(T0);
  });

  it('rate limiter eventually blocks bursts', () => {
    const key = `test-${Math.random()}`;
    let blocked = false;
    for (let i = 0; i < 200; i++) {
      if (rateLimited(key, 1_000_000, 120, 20)) { blocked = true; break; }
    }
    expect(blocked).toBe(true);
  });
});
