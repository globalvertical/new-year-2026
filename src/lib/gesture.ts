/**
 * Hand-gesture classification + charge state machine.
 * Pure functions / plain class — no DOM, no MediaPipe types — so the whole
 * interaction can be unit-tested with synthetic landmarks.
 *
 * Landmark indices follow MediaPipe Hands (21 points):
 * 0 wrist, 4 thumb tip, 5/9/13/17 finger MCPs, 8/12/16/20 fingertips.
 */
export interface Landmark {
  x: number;
  y: number;
  z?: number;
}

export type HandPose = 'open' | 'fist' | 'unknown';

const dist = (a: Landmark, b: Landmark) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * Curl ratio per finger: fingertip distance to wrist vs MCP distance.
 * Extended fingers have tip much farther than MCP; curled fingers fold back.
 */
export function fingerExtension(landmarks: Landmark[]): number[] {
  const wrist = landmarks[0];
  const pairs: Array<[number, number]> = [
    [8, 5],
    [12, 9],
    [16, 13],
    [20, 17],
  ];
  return pairs.map(([tip, mcp]) => {
    const mcpD = dist(landmarks[mcp], wrist);
    if (mcpD < 1e-6) return 0;
    return dist(landmarks[tip], wrist) / mcpD;
  });
}

export function classifyPose(landmarks: Landmark[] | null | undefined): HandPose {
  if (!landmarks || landmarks.length < 21) return 'unknown';
  const ext = fingerExtension(landmarks);
  const extended = ext.filter((v) => v > 1.45).length;
  const curled = ext.filter((v) => v < 1.15).length;
  if (extended >= 3) return 'open';
  if (curled >= 3) return 'fist';
  return 'unknown';
}

/** Palm centre (average of wrist + MCPs), normalised 0..1 image coords. */
export function palmCentre(landmarks: Landmark[]): { x: number; y: number } {
  const idx = [0, 5, 9, 13, 17];
  let x = 0;
  let y = 0;
  for (const i of idx) {
    x += landmarks[i].x;
    y += landmarks[i].y;
  }
  return { x: x / idx.length, y: y / idx.length };
}

export type GestureEvent =
  | { type: 'aim'; x: number; y: number }
  | { type: 'charging'; progress: number; x: number; y: number }
  | { type: 'release-charged'; charge: number; x: number; y: number }
  | { type: 'wave-launch'; x: number; y: number }
  | { type: 'charge-cancelled' }
  | { type: 'lost' };

export interface GestureConfig {
  /** Fist must be held this long before charging starts. */
  fistHoldMs: number;
  /** Time from charge start to full charge. */
  chargeFullMs: number;
  /** Hand missing longer than this cancels any charge. */
  lostCancelMs: number;
  /** Minimum gap between launches. */
  cooldownMs: number;
  /** Palm speed (normalised units/sec) that counts as a wave/push. */
  waveSpeed: number;
}

export const DEFAULT_GESTURE_CONFIG: GestureConfig = {
  fistHoldMs: 300,
  chargeFullMs: 1800,
  lostCancelMs: 600,
  cooldownMs: 900,
  waveSpeed: 1.15,
};

/**
 * State machine with hysteresis:
 *  - fist held ≥ fistHoldMs → charging (progress 0→1 over chargeFullMs)
 *  - open palm while charging → release-charged (after cooldown check)
 *  - fast palm movement while open & not charging → wave-launch
 *    (a static open palm never fires)
 *  - hand lost > lostCancelMs → charge cancelled, nothing launched
 */
export class GestureMachine {
  private pose: HandPose = 'unknown';
  private fistSince: number | null = null;
  private chargeStart: number | null = null;
  private lastSeenAt: number | null = null;
  private lastLaunchAt = -Infinity;
  private prevPalm: { x: number; y: number; t: number } | null = null;
  private smoothPalm: { x: number; y: number } | null = null;
  charge = 0;
  charging = false;

  constructor(private cfg: GestureConfig = DEFAULT_GESTURE_CONFIG) {}

  reset(): void {
    this.pose = 'unknown';
    this.fistSince = null;
    this.chargeStart = null;
    this.lastSeenAt = null;
    this.prevPalm = null;
    this.smoothPalm = null;
    this.charge = 0;
    this.charging = false;
  }

  /**
   * Feed one frame. `landmarks` null = no hand detected.
   * Coordinates are mirrored for display (selfie view): x' = 1 - x.
   */
  update(landmarks: Landmark[] | null, nowMs: number): GestureEvent[] {
    const events: GestureEvent[] = [];

    if (!landmarks) {
      if (this.lastSeenAt !== null && nowMs - this.lastSeenAt > this.cfg.lostCancelMs) {
        if (this.charging || this.charge > 0) events.push({ type: 'charge-cancelled' });
        events.push({ type: 'lost' });
        this.reset();
        this.lastSeenAt = null;
      }
      return events;
    }

    this.lastSeenAt = nowMs;
    const raw = palmCentre(landmarks);
    const palm = { x: 1 - raw.x, y: raw.y }; // mirror
    // Exponential smoothing for a calm reticle.
    if (!this.smoothPalm) this.smoothPalm = { ...palm };
    else {
      const a = 0.35;
      this.smoothPalm.x += (palm.x - this.smoothPalm.x) * a;
      this.smoothPalm.y += (palm.y - this.smoothPalm.y) * a;
    }
    const aim = { ...this.smoothPalm };
    events.push({ type: 'aim', ...aim });

    // Palm speed from unsmoothed positions.
    let speed = 0;
    if (this.prevPalm && nowMs > this.prevPalm.t) {
      const dt = (nowMs - this.prevPalm.t) / 1000;
      speed = Math.hypot(palm.x - this.prevPalm.x, palm.y - this.prevPalm.y) / dt;
    }
    this.prevPalm = { ...palm, t: nowMs };

    const pose = classifyPose(landmarks);
    const prevPose = this.pose;
    // Hysteresis: only accept a pose change away from 'unknown' immediately;
    // 'unknown' keeps the previous pose briefly (single-frame noise).
    if (pose !== 'unknown') this.pose = pose;

    if (this.pose === 'fist') {
      if (this.fistSince === null) this.fistSince = nowMs;
      if (!this.charging && nowMs - this.fistSince >= this.cfg.fistHoldMs) {
        this.charging = true;
        this.chargeStart = nowMs;
      }
      if (this.charging && this.chargeStart !== null) {
        this.charge = Math.min(1, (nowMs - this.chargeStart) / this.cfg.chargeFullMs);
        events.push({ type: 'charging', progress: this.charge, ...aim });
      }
    } else {
      this.fistSince = null;
    }

    if (this.pose === 'open') {
      if (this.charging) {
        // Fist → open palm: release the charged firework.
        if (nowMs - this.lastLaunchAt >= this.cfg.cooldownMs) {
          events.push({ type: 'release-charged', charge: this.charge, ...aim });
          this.lastLaunchAt = nowMs;
        }
        this.charging = false;
        this.charge = 0;
        this.chargeStart = null;
      } else if (
        prevPose === 'open' &&
        speed >= this.cfg.waveSpeed &&
        nowMs - this.lastLaunchAt >= this.cfg.cooldownMs
      ) {
        events.push({ type: 'wave-launch', ...aim });
        this.lastLaunchAt = nowMs;
      }
    }

    return events;
  }
}
