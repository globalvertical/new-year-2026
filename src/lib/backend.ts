/**
 * Backend (Cloudflare Worker + Durable Object) client.
 * The backend server clock is the only authority for midnight; this module
 * estimates the offset to it (min-RTT sampling) and advances it with
 * performance.now() so network jitter at T-0 cannot stall or jump the show.
 */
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
  onlineCount?: number;
}

export function backendBaseUrl(): string {
  const configured = import.meta.env.VITE_BACKEND_URL as string | undefined;
  if (configured) return configured.replace(/\/$/, '');
  // Local development default only; production builds must inject
  // VITE_BACKEND_URL (CI does this from the deployed Worker URL).
  return import.meta.env.DEV ? 'http://localhost:8787' : '';
}

export class ServerClock {
  private anchorPerf = performance.now();
  private anchorServerMs = 0;
  calibrated = false;
  lastRttMs = Infinity;

  now(): number {
    return this.anchorServerMs + (performance.now() - this.anchorPerf);
  }

  /** Anchor to a server timestamp known to correspond to `atPerf`. */
  anchor(serverMs: number, atPerf = performance.now()): void {
    this.anchorServerMs = serverMs;
    this.anchorPerf = atPerf;
    this.calibrated = true;
  }

  /**
   * NTP-style sampling of GET /api/time: several requests, keep the
   * minimum-RTT sample, offset = serverNow + RTT/2 at receive time.
   */
  async sample(base: string, fetchFn: typeof fetch = fetch, attempts = 5): Promise<boolean> {
    let best: { rtt: number; serverAtReceive: number; perfAtReceive: number } | null = null;
    for (let i = 0; i < attempts; i++) {
      try {
        const sentPerf = performance.now();
        const res = await fetchFn(`${base}/api/time`, { cache: 'no-store' });
        const perfAtReceive = performance.now();
        if (!res.ok) continue;
        const body = (await res.json()) as { serverNow?: number };
        if (typeof body.serverNow !== 'number') continue;
        const rtt = perfAtReceive - sentPerf;
        const serverAtReceive = body.serverNow + rtt / 2;
        if (!best || rtt < best.rtt) best = { rtt, serverAtReceive, perfAtReceive };
      } catch {
        /* retry / fall through */
      }
    }
    if (!best) return false;
    this.lastRttMs = best.rtt;
    this.anchor(best.serverAtReceive, best.perfAtReceive);
    return true;
  }
}

export async function fetchShowState(base: string, fetchFn: typeof fetch = fetch): Promise<ShowState> {
  const res = await fetchFn(`${base}/api/show/state`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`state HTTP ${res.status}`);
  return (await res.json()) as ShowState;
}

/** Derive the phase locally from calibrated server time + backend cue times.
 *  The target itself always comes from the backend; never computed here. */
export function phaseAt(serverNow: number, s: ShowState): ShowPhase {
  if (serverNow < s.targetAt - s.finalCountdownSeconds * 1000) return 'waiting';
  if (serverNow < s.targetAt) return 'final_countdown';
  if (serverNow < s.greetingRevealAt) return 'fireworks';
  if (serverNow < s.finaleEndAt) return 'greeting';
  return 'afterglow';
}

export type WsMessage =
  | { type: 'sync'; state: ShowState }
  | { type: 'phase_changed'; state: ShowState }
  | { type: 'presence'; onlineCount: number }
  | { type: 'pong'; serverNow: number; onlineCount?: number };

export function wsUrl(base: string): string {
  return `${base.replace(/^http/, 'ws')}/ws`;
}
