/**
 * Directed 40-second finale show timeline (pure data + builder, unit-tested).
 *
 * Batteries are expressed as horizontal fractions of the visible width so the
 * same choreography re-blocks for portrait phones (5-7 batteries) and
 * desktop (7 batteries + 2 foreground low positions) without cropping.
 * Layers: 'far' | 'mid' | 'near' give three depth planes.
 * No event may fire before t=0 (the calibrated midnight).
 */
export type ShowShell =
  | 'peony' | 'peony-core' | 'chrysanthemum' | 'willow' | 'palm' | 'ring'
  | 'crossette' | 'brocade' | 'crackle' | 'multi-break' | 'double-core'
  | 'waterfall' | 'fountain' | 'comet' | 'fan';

export interface ShowEvent {
  /** Seconds after calibrated T-0. */
  at: number;
  kind: 'shell' | 'waterfall' | 'fountain' | 'comet' | 'fan';
  shell: ShowShell;
  /** Horizontal battery position, 0..1 across the visible width. */
  x: number;
  /** Target burst height, 0..1 of the visible height (0 = top). */
  y: number;
  layer: 'far' | 'mid' | 'near';
  charge: number; // 0..1.4
}

export interface Battery {
  x: number;
  layer: 'far' | 'mid' | 'near';
  low?: boolean;
}

export function batteriesFor(aspect: number): Battery[] {
  if (aspect < 0.85) {
    // portrait: 7 positions covering left/right edges and top/bottom thirds
    return [
      { x: 0.08, layer: 'far' }, { x: 0.26, layer: 'mid' },
      { x: 0.5, layer: 'mid' }, { x: 0.74, layer: 'mid' },
      { x: 0.92, layer: 'far' }, { x: 0.18, layer: 'near', low: true },
      { x: 0.82, layer: 'near', low: true },
    ];
  }
  // desktop / landscape: 7 across + 2 foreground low
  return [
    { x: 0.05, layer: 'far' }, { x: 0.19, layer: 'mid' },
    { x: 0.34, layer: 'mid' }, { x: 0.5, layer: 'mid' },
    { x: 0.66, layer: 'mid' }, { x: 0.81, layer: 'mid' },
    { x: 0.95, layer: 'far' }, { x: 0.28, layer: 'near', low: true },
    { x: 0.72, layer: 'near', low: true },
  ];
}

const ev = (
  at: number, shell: ShowShell, x: number, y: number,
  layer: ShowEvent['layer'], charge: number,
  kind: ShowEvent['kind'] = 'shell',
): ShowEvent => ({ at, kind, shell, x, y, layer, charge });

export const SHOW_DURATION = 40;

export function buildShowTimeline(aspect: number): ShowEvent[] {
  const b = batteriesFor(aspect);
  const at = (i: number) => b[Math.min(i, b.length - 1)].x;
  const events: ShowEvent[] = [
    /* 0-2.5s opening salvo: 8 large shells, golden brocade centre,
       coloured peonies flanking, low comets + ground fountains */
    ev(0.0, 'brocade', at(3), 0.22, 'mid', 1.35),
    ev(0.05, 'peony', at(1), 0.30, 'mid', 1.15),
    ev(0.05, 'peony-core', at(5), 0.30, 'mid', 1.15),
    ev(0.15, 'chrysanthemum', at(0), 0.26, 'far', 1.1),
    ev(0.15, 'chrysanthemum', at(6), 0.26, 'far', 1.1),
    ev(0.35, 'comet', at(7), 0.55, 'near', 0.7, 'comet'),
    ev(0.35, 'comet', at(8), 0.55, 'near', 0.7, 'comet'),
    ev(0.5, 'fountain', at(7), 0.92, 'near', 0.9, 'fountain'),
    ev(0.5, 'fountain', at(8), 0.92, 'near', 0.9, 'fountain'),
    ev(1.4, 'ring', at(2), 0.24, 'mid', 1.0),
    ev(1.7, 'ring', at(4), 0.24, 'mid', 1.0),

    /* 2.5-10s paired peonies / cores / crossette / strobe / comets */
    ev(2.8, 'peony-core', at(2), 0.28, 'mid', 1.0),
    ev(3.1, 'peony-core', at(4), 0.28, 'mid', 1.0),
    ev(4.2, 'crossette', at(1), 0.32, 'mid', 0.95),
    ev(4.5, 'crossette', at(5), 0.32, 'mid', 0.95),
    ev(5.6, 'crackle', at(3), 0.20, 'far', 1.05),
    ev(6.6, 'comet', at(0), 0.45, 'far', 0.8, 'comet'),
    ev(6.9, 'comet', at(6), 0.45, 'far', 0.8, 'comet'),
    ev(7.8, 'peony', at(7), 0.42, 'near', 0.9),
    ev(8.1, 'peony', at(8), 0.42, 'near', 0.9),
    ev(9.2, 'double-core', at(3), 0.26, 'mid', 1.1),

    /* 10-18s golden willow / brocade curtain + waterfall + palm / ring layers */
    ev(10.4, 'willow', at(0), 0.20, 'far', 1.25),
    ev(10.8, 'willow', at(2), 0.18, 'mid', 1.3),
    ev(11.2, 'brocade', at(3), 0.16, 'mid', 1.35),
    ev(11.6, 'willow', at(4), 0.18, 'mid', 1.3),
    ev(12.0, 'willow', at(6), 0.20, 'far', 1.25),
    ev(13.2, 'waterfall', at(1), 0.30, 'mid', 1.2, 'waterfall'),
    ev(13.6, 'waterfall', at(3), 0.28, 'mid', 1.3, 'waterfall'),
    ev(14.0, 'waterfall', at(5), 0.30, 'mid', 1.2, 'waterfall'),
    ev(15.2, 'palm', at(7), 0.40, 'near', 1.0),
    ev(15.5, 'palm', at(8), 0.40, 'near', 1.0),
    ev(16.4, 'ring', at(3), 0.22, 'far', 1.15),
    ev(17.3, 'peony-core', at(1), 0.34, 'near', 0.85),
    ev(17.6, 'peony-core', at(5), 0.34, 'near', 0.85),

    /* 18-26s accelerating: big rings, multi-break, chrysanthemum, strobe, low fountains */
    ev(18.6, 'ring', at(2), 0.20, 'mid', 1.3),
    ev(19.0, 'ring', at(4), 0.20, 'mid', 1.3),
    ev(20.0, 'multi-break', at(3), 0.24, 'mid', 1.2),
    ev(21.0, 'chrysanthemum', at(0), 0.28, 'far', 1.25),
    ev(21.3, 'chrysanthemum', at(6), 0.28, 'far', 1.25),
    ev(22.2, 'crackle', at(1), 0.30, 'mid', 1.1),
    ev(22.5, 'crackle', at(5), 0.30, 'mid', 1.1),
    ev(23.4, 'fountain', at(7), 0.92, 'near', 1.1, 'fountain'),
    ev(23.4, 'fountain', at(8), 0.92, 'near', 1.1, 'fountain'),
    ev(23.6, 'fan', at(3), 0.35, 'mid', 1.0, 'fan'),
    ev(24.8, 'multi-break', at(1), 0.26, 'far', 1.1),
    ev(25.1, 'multi-break', at(5), 0.26, 'far', 1.1),

    /* 26-33s ultimate all-battery salvos, gold/white, dense crackle close */
    ev(26.2, 'brocade', at(3), 0.18, 'mid', 1.4),
    ev(26.4, 'peony', at(1), 0.26, 'mid', 1.3),
    ev(26.4, 'peony', at(5), 0.26, 'mid', 1.3),
    ev(26.7, 'chrysanthemum', at(0), 0.24, 'far', 1.3),
    ev(26.7, 'chrysanthemum', at(6), 0.24, 'far', 1.3),
    ev(27.6, 'fan', at(3), 0.32, 'near', 1.15, 'fan'),
    ev(28.4, 'willow', at(2), 0.16, 'mid', 1.35),
    ev(28.7, 'willow', at(4), 0.16, 'mid', 1.35),
    ev(29.6, 'crackle', at(3), 0.22, 'mid', 1.3),
    ev(30.2, 'comet', at(7), 0.50, 'near', 0.9, 'comet'),
    ev(30.2, 'comet', at(8), 0.50, 'near', 0.9, 'comet'),
    ev(30.9, 'double-core', at(1), 0.28, 'mid', 1.3),
    ev(31.2, 'double-core', at(5), 0.28, 'mid', 1.3),
    ev(32.0, 'brocade', at(3), 0.20, 'mid', 1.4),
    ev(32.3, 'crackle', at(0), 0.30, 'far', 1.2),
    ev(32.3, 'crackle', at(6), 0.30, 'far', 1.2),
    ev(32.6, 'fountain', at(7), 0.92, 'near', 1.2, 'fountain'),
    ev(32.6, 'fountain', at(8), 0.92, 'near', 1.2, 'fountain'),

    /* 33-40s afterglow: sparse small shells, smoke and stars take over */
    ev(34.2, 'peony', at(2), 0.34, 'far', 0.65),
    ev(35.4, 'willow', at(4), 0.28, 'far', 0.7),
    ev(36.8, 'peony-core', at(3), 0.36, 'mid', 0.6),
    ev(38.4, 'crackle', at(1), 0.38, 'far', 0.55),
    ev(39.6, 'peony', at(5), 0.34, 'far', 0.6),
  ];
  return events.sort((a, b2) => a.at - b2.at);
}
