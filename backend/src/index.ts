import { computeState, configFromEnv, type ShowConfig, type ShowState } from './show-state';

/**
 * Cloudflare Worker + Durable Object authoritative show backend.
 * - GET /api/health     liveness + phase summary
 * - GET /api/time       minimal {serverNow} for RTT sampling (no-store)
 * - GET /api/show/state full show state + anonymous onlineCount
 * - WS  /ws             sync snapshot on connect, phase_changed broadcasts,
 *                       presence count, ping/pong heartbeat (15-20s client)
 * Server clock is the only authority. Client-supplied time/phase is ignored.
 */

export interface Env {
  SHOW_ROOM: DurableObjectNamespace;
  SHOW_TARGET_AT?: string;
  FINAL_COUNTDOWN_SECONDS?: string;
  GREETING_DELAY_MS?: string;
  FINALE_DURATION_MS?: string;
  CUE_SHEET_VERSION?: string;
  ENVIRONMENT?: string;
  /** Optional secret; when set, test-clock header requires this key. */
  TEST_CLOCK_KEY?: string;
  ALLOWED_ORIGINS?: string;
}

const DEFAULT_ORIGINS = [
  'https://globalvertical.github.io',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
];

export function allowedOrigins(env: Env): string[] {
  if (env.ALLOWED_ORIGINS) return env.ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
  return DEFAULT_ORIGINS;
}

export function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('Origin');
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  };
  if (origin && allowedOrigins(env).includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

export function originAllowed(request: Request, env: Env): boolean {
  const origin = request.headers.get('Origin');
  if (!origin) return false;
  return allowedOrigins(env).includes(origin);
}

/**
 * Test clock injection: ONLY when ENVIRONMENT !== 'production', or when the
 * caller presents the TEST_CLOCK_KEY secret. Production has no public
 * time-travel endpoint.
 */
export function resolveNow(request: Request, env: Env): number {
  const testNow = request.headers.get('x-test-now');
  if (testNow) {
    const nonProd = (env.ENVIRONMENT ?? 'production') !== 'production';
    const keyOk = !!env.TEST_CLOCK_KEY && request.headers.get('x-test-key') === env.TEST_CLOCK_KEY;
    if (nonProd || keyOk) {
      const parsed = Number(testNow);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return Date.now();
}

/* Simple per-IP token bucket (per isolate; DO also caps WS connections). */
const buckets = new Map<string, { tokens: number; updated: number }>();
export function rateLimited(key: string, nowMs: number, capacity = 120, refillPerSec = 20): boolean {
  const bucket = buckets.get(key) ?? { tokens: capacity, updated: nowMs };
  bucket.tokens = Math.min(capacity, bucket.tokens + ((nowMs - bucket.updated) / 1000) * refillPerSec);
  bucket.updated = nowMs;
  if (bucket.tokens < 1) {
    buckets.set(key, bucket);
    return true;
  }
  bucket.tokens -= 1;
  buckets.set(key, bucket);
  if (buckets.size > 5000) buckets.clear();
  return false;
}

function json(body: unknown, request: Request, env: Env, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...corsHeaders(request, env),
    },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const cfg = configFromEnv(env as unknown as Record<string, string | undefined>);
    const now = resolveNow(request, env);
    const ip = request.headers.get('CF-Connecting-IP') ?? 'local';

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }
    if (request.method !== 'GET') {
      return json({ error: 'method_not_allowed' }, request, env, 405);
    }
    if (rateLimited(`${ip}:${url.pathname}`, now)) {
      return json({ error: 'rate_limited' }, request, env, 429);
    }

    if (url.pathname === '/api/time') {
      // Minimal response for RTT sampling. serverNow sampled as late as possible.
      return json({ serverNow: resolveNow(request, env) }, request, env);
    }
    if (url.pathname === '/api/health') {
      const state = computeState(now, cfg);
      return json(
        { ok: true, serverNow: state.serverNow, targetAt: state.targetAt, phase: state.phase },
        request, env,
      );
    }
    if (url.pathname === '/api/show/state') {
      const stub = env.SHOW_ROOM.get(env.SHOW_ROOM.idFromName('show'));
      const res = await stub.fetch(new Request('https://do/state', { headers: request.headers }));
      const body = (await res.json()) as Record<string, unknown>;
      return json(body, request, env);
    }
    if (url.pathname === '/ws') {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return json({ error: 'expected_websocket' }, request, env, 426);
      }
      if (!originAllowed(request, env)) {
        return json({ error: 'origin_not_allowed' }, request, env, 403);
      }
      const stub = env.SHOW_ROOM.get(env.SHOW_ROOM.idFromName('show'));
      return stub.fetch(request);
    }
    return json({ error: 'not_found' }, request, env, 404);
  },
};

/* ------------------------------------------------------------------ */
export class ShowRoom {
  private cfg: ShowConfig;
  private lastPhase: string | null = null;

  constructor(
    private state: DurableObjectState,
    private env: Env,
  ) {
    this.cfg = configFromEnv(env as unknown as Record<string, string | undefined>);
  }

  private now(request?: Request): number {
    return request ? resolveNow(request, this.env) : Date.now();
  }

  private snapshot(nowMs: number): ShowState & { onlineCount: number } {
    return { ...computeState(nowMs, this.cfg), onlineCount: this.state.getWebSockets().length };
  }

  private broadcast(message: unknown): void {
    const text = JSON.stringify(message);
    for (const ws of this.state.getWebSockets()) {
      try { ws.send(text); } catch { /* dead socket; hibernation API cleans up */ }
    }
  }

  private async scheduleAlarm(nowMs: number): Promise<void> {
    const state = computeState(nowMs, this.cfg);
    if (state.nextPhaseAt && state.nextPhaseAt > nowMs) {
      // Wake slightly after the boundary so the new phase is in effect.
      await this.state.storage.setAlarm(state.nextPhaseAt + 5);
    }
  }

  async alarm(): Promise<void> {
    const nowMs = Date.now();
    const state = this.snapshot(nowMs);
    if (state.phase !== this.lastPhase) {
      this.lastPhase = state.phase;
      this.broadcast({ type: 'phase_changed', state });
    }
    await this.scheduleAlarm(nowMs);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const nowMs = this.now(request);

    if (url.pathname === '/state') {
      return new Response(JSON.stringify(this.snapshot(nowMs)), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.pathname === '/ws') {
      if (this.state.getWebSockets().length >= 5000) {
        return new Response(JSON.stringify({ error: 'room_full' }), { status: 503 });
      }
      const pair = new WebSocketPair();
      const [client, server] = [pair[0], pair[1]];
      this.state.acceptWebSocket(server);
      const state = this.snapshot(Date.now());
      this.lastPhase = state.phase;
      server.send(JSON.stringify({ type: 'sync', state }));
      this.broadcast({ type: 'presence', onlineCount: this.state.getWebSockets().length });
      await this.scheduleAlarm(Date.now());
      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    // Only ping is honoured; any client-supplied time/phase is ignored.
    let type = '';
    try {
      type = (JSON.parse(typeof message === 'string' ? message : '') as { type?: string }).type ?? '';
    } catch { /* ignore malformed */ }
    if (type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong', serverNow: Date.now(), onlineCount: this.state.getWebSockets().length }));
    }
  }

  async webSocketClose(): Promise<void> {
    this.broadcast({ type: 'presence', onlineCount: Math.max(0, this.state.getWebSockets().length - 1) });
  }

  async webSocketError(): Promise<void> {
    this.broadcast({ type: 'presence', onlineCount: Math.max(0, this.state.getWebSockets().length - 1) });
  }
}
