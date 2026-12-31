/**
 * Authoritative show state machine — pure & unit-tested.
 * The backend server clock is the only authority; client time is never used.
 */
export interface ShowConfig {
  targetAtMs: number;
  finalCountdownSeconds: number;
  greetingDelayMs: number;
  finaleDurationMs: number;
  cueSheetVersion: string;
}

export const DEFAULT_CONFIG: ShowConfig = {
  targetAtMs: Date.parse('2027-01-01T00:00:00+08:00'),
  finalCountdownSeconds: 15,
  greetingDelayMs: 800,
  finaleDurationMs: 38_000,
  cueSheetVersion: 'finale-40s-v1',
};

export type ShowPhase = 'waiting' | 'final_countdown' | 'fireworks' | 'greeting' | 'afterglow';

export interface ShowState {
  serverNow: number;
  targetAt: number;
  finalCountdownSeconds: number;
  phase: ShowPhase;
  phaseStartedAt: number;
  nextPhaseAt: number | null;
  greetingRevealAt: number;
  finaleEndAt: number;
  cueSheetVersion: string;
}

const DAY_MS = 24 * 3600 * 1000;

/** Next Jan 1 00:00 Asia/Shanghai strictly after `ms`. */
export function nextShanghaiNewYear(ms: number): number {
  const year = new Date(ms + 8 * 3600 * 1000).getUTCFullYear();
  let candidate = Date.UTC(year, 0, 1) - 8 * 3600 * 1000;
  if (candidate <= ms) candidate = Date.UTC(year + 1, 0, 1) - 8 * 3600 * 1000;
  return candidate;
}

/**
 * Effective target: configured target, rolled forward by the backend when it
 * is more than 24h in the past (celebration window is the first 24h).
 */
export function effectiveTarget(nowMs: number, configuredMs: number): number {
  if (nowMs - configuredMs <= DAY_MS) return configuredMs;
  return nextShanghaiNewYear(nowMs);
}

export function computeState(nowMs: number, cfg: ShowConfig = DEFAULT_CONFIG): ShowState {
  const targetAt = effectiveTarget(nowMs, cfg.targetAtMs);
  const finalStart = targetAt - cfg.finalCountdownSeconds * 1000;
  const greetingRevealAt = targetAt + cfg.greetingDelayMs;
  const finaleEndAt = targetAt + cfg.finaleDurationMs;

  let phase: ShowPhase;
  let phaseStartedAt: number;
  let nextPhaseAt: number | null;
  if (nowMs < finalStart) {
    phase = 'waiting';
    phaseStartedAt = finalStart - DAY_MS; // nominal; waiting has no fixed start
    nextPhaseAt = finalStart;
  } else if (nowMs < targetAt) {
    phase = 'final_countdown';
    phaseStartedAt = finalStart;
    nextPhaseAt = targetAt;
  } else if (nowMs < greetingRevealAt) {
    phase = 'fireworks';
    phaseStartedAt = targetAt;
    nextPhaseAt = greetingRevealAt;
  } else if (nowMs < finaleEndAt) {
    phase = 'greeting';
    phaseStartedAt = greetingRevealAt;
    nextPhaseAt = finaleEndAt;
  } else {
    phase = 'afterglow';
    phaseStartedAt = finaleEndAt;
    // afterglow lasts until the 24h celebration window closes, then the
    // backend rolls to next year and returns to waiting.
    nextPhaseAt = targetAt + DAY_MS;
  }

  return {
    serverNow: nowMs,
    targetAt,
    finalCountdownSeconds: cfg.finalCountdownSeconds,
    phase,
    phaseStartedAt,
    nextPhaseAt,
    greetingRevealAt,
    finaleEndAt,
    cueSheetVersion: cfg.cueSheetVersion,
  };
}

export function configFromEnv(env: Record<string, string | undefined>): ShowConfig {
  const target = env.SHOW_TARGET_AT ? Date.parse(env.SHOW_TARGET_AT) : NaN;
  const num = (v: string | undefined, fallback: number) => {
    const n = v ? Number(v) : NaN;
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  return {
    targetAtMs: Number.isFinite(target) ? target : DEFAULT_CONFIG.targetAtMs,
    finalCountdownSeconds: num(env.FINAL_COUNTDOWN_SECONDS, DEFAULT_CONFIG.finalCountdownSeconds),
    greetingDelayMs: num(env.GREETING_DELAY_MS, DEFAULT_CONFIG.greetingDelayMs),
    finaleDurationMs: num(env.FINALE_DURATION_MS, DEFAULT_CONFIG.finaleDurationMs),
    cueSheetVersion: env.CUE_SHEET_VERSION || DEFAULT_CONFIG.cueSheetVersion,
  };
}
