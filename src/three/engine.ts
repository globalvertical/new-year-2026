import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { AfterimagePass } from 'three/addons/postprocessing/AfterimagePass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { buildShowTimeline, SHOW_DURATION, type ShowEvent } from './show';

export type Quality = 'high' | 'medium' | 'low';
export type AmbientMode = 'off' | 'sparse' | 'final-ten' | 'finale' | 'celebration';
export type ShellType =
  | 'peony' | 'peony-core' | 'chrysanthemum' | 'willow' | 'palm' | 'ring'
  | 'crossette' | 'brocade' | 'crackle' | 'multi-break' | 'double-core'
  | 'waterfall' | 'fountain' | 'comet' | 'fan';
export const SHELL_TYPES: ShellType[] = [
  'peony', 'peony-core', 'chrysanthemum', 'willow', 'palm', 'ring',
  'crossette', 'brocade', 'crackle', 'multi-break', 'double-core',
];

export interface EngineOptions {
  reducedMotion: boolean;
  /** depth01: 0 = near/foreground, 1 = far background (sound delay/muffle). */
  onExplode?: (size: number, pan: number, depth01: number) => void;
  onLaunch?: (size: number, depth01: number, riseSeconds: number) => void;
  onFatal?: (reason: string) => void;
  force2d?: boolean;
}

export interface EngineHandle {
  readonly is3d: boolean;
  quality(): Quality;
  launchAt(nx: number, ny: number, charge?: number): void;
  burstAt(nx: number, ny: number, charge?: number): void;
  launchRandom(size?: number): void;
  setAmbient(mode: AmbientMode): void;
  setAim(nx: number, ny: number): void;
  stardust(nx: number, ny: number, strength?: number): void;
  setZoom(delta: number): void;
  setCountdownText(main: string, labels: string): void;
  prewarm(): void;
  startFinale(offsetSeconds?: number): void;
  resize(): void;
  dispose(): void;
}

const PALETTES: Array<[number, number, number]> = [
  [1.0, 0.78, 0.42], // champagne gold
  [1.0, 0.92, 0.78], // warm ivory
  [0.92, 0.95, 1.0], // silver white
  [1.0, 0.72, 0.36], // deep gold
  [0.92, 0.38, 0.26], // copper red (strontium)
  [0.30, 0.95, 0.58], // emerald (barium)
  [0.36, 0.55, 1.0], // sapphire (copper blue)
  [0.68, 0.50, 1.0], // violet (potassium, sparingly)
];
const WATER_Y = -6.4;
const rand = (a: number, b: number) => a + Math.random() * (b - a);
const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)];

function initialQuality(): Quality {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || navigator.maxTouchPoints > 1;
  const cores = navigator.hardwareConcurrency ?? 4;
  const mem = nav.deviceMemory ?? 4;
  if (!mobile && cores >= 8 && mem >= 8) return 'high';
  if (cores <= 4 || mem <= 2) return 'low';
  return 'medium';
}

/* ------------------------------------------------------------------ */
/* 2D fallback engine                                                  */
/* ------------------------------------------------------------------ */
class Fallback2D implements EngineHandle {
  readonly is3d = false;
  private ctx: CanvasRenderingContext2D;
  private raf = 0;
  private particles: Array<{
    x: number; y: number; vx: number; vy: number; life: number; max: number;
    hue: number; size: number; grav: number;
  }> = [];
  private rockets: Array<{ x: number; y: number; vy: number; ty: number; charge: number }> = [];
  private ambient: AmbientMode = 'sparse';
  private nextAmbient = 0;
  private finaleUntil = 0;
  private last = performance.now();
  private disposed = false;

  constructor(private canvas: HTMLCanvasElement, private opts: EngineOptions) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2d context unavailable');
    this.ctx = ctx;
    this.resize();
    const loop = (t: number) => {
      if (this.disposed) return;
      this.frame(t);
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  quality(): Quality { return 'low'; }
  resize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.floor(this.canvas.clientWidth * dpr);
    this.canvas.height = Math.floor(this.canvas.clientHeight * dpr);
  }
  setAmbient(mode: AmbientMode): void {
    this.ambient = mode;
    if (mode === 'finale') this.finaleUntil = performance.now() + 40_000;
  }
  setAim(): void { /* parallax only */ }
  stardust(): void { /* 2D fallback: burst glow is the feedback */ }
  setZoom(): void { /* no-op in 2D */ }
  setCountdownText(): void { /* DOM countdown is shown in fallback mode */ }
  prewarm(): void { /* nothing to compile in 2D */ }
  startFinale(): void { this.setAmbient('finale'); }

  launchAt(nx: number, ny: number, charge = 0): void {
    const w = this.canvas.width, h = this.canvas.height;
    this.rockets.push({ x: nx * w, y: h * 0.92, vy: -h * rand(0.55, 0.7), ty: ny * h, charge });
    this.opts.onLaunch?.(0.7 + charge, 0.35, 1.0);
  }
  burstAt(nx: number, ny: number, charge = 0): void {
    this.explode(nx * this.canvas.width, ny * this.canvas.height, charge);
  }
  launchRandom(size = 1): void {
    this.launchAt(rand(0.15, 0.85), rand(0.18, 0.45), Math.max(0, size - 0.6));
  }

  private explode(x: number, y: number, charge: number): void {
    const n = Math.floor(160 + charge * 260);
    const hue = pick([42, 36, 12, 330, 200, 265]);
    const speed = this.canvas.height * (0.16 + charge * 0.12);
    for (let i = 0; i < n && this.particles.length < 6500; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = speed * Math.pow(Math.random(), 0.4);
      this.particles.push({
        x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v,
        life: 0, max: rand(1.1, 2.2), hue: hue + rand(-14, 14),
        size: rand(1, 2.4), grav: this.canvas.height * 0.055,
      });
    }
    this.opts.onExplode?.(0.7 + charge, (x / this.canvas.width) * 2 - 1, 0.35);
  }

  private frame(t: number): void {
    const dt = Math.min(0.05, (t - this.last) / 1000);
    this.last = t;
    const { ctx, canvas } = this;
    const w = canvas.width, h = canvas.height;
    // long-exposure: translucent wash instead of a hard clear, so stars
    // paint ribbons of light (matches the 3D afterimage look)
    ctx.fillStyle = 'rgba(5,7,14,0.20)';
    ctx.fillRect(0, 0, w, h);
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, 'rgba(5,6,11,0.16)');
    grad.addColorStop(0.55, 'rgba(11,18,36,0.10)');
    grad.addColorStop(1, 'rgba(5,6,11,0.18)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    // stars (deterministic pseudo-random field)
    ctx.fillStyle = 'rgba(245,235,221,0.7)';
    for (let i = 0; i < 140; i++) {
      const sx = ((i * 2654435761) % 1000) / 1000 * w;
      const sy = ((i * 40503) % 700) / 1000 * h;
      ctx.globalAlpha = 0.25 + ((i * 37) % 60) / 100;
      ctx.fillRect(sx, sy, 1.4, 1.4);
    }
    ctx.globalAlpha = 1;

    if (!this.opts.reducedMotion && this.ambient !== 'off' && t > this.nextAmbient) {
      const finale = this.ambient === 'finale' && t < this.finaleUntil;
      if (finale) {
        // dense layered 2D finale: several shells across the width
        const n = 2 + Math.floor(Math.random() * 3);
        for (let i = 0; i < n; i++) this.launchAt(0.08 + (0.84 * i) / Math.max(1, n - 1) + rand(-0.04, 0.04), rand(0.14, 0.5), rand(0.5, 1.2));
      } else {
        // choreographed phrase, not random spam: solo / pair / curtain
        const phrase = Math.floor(Math.random() * 3);
        if (phrase === 0) this.launchAt(rand(0.35, 0.65), rand(0.2, 0.32), 0.9);
        else if (phrase === 1) {
          this.launchAt(0.28, 0.38, 0.45);
          window.setTimeout(() => !this.disposed && this.launchAt(0.72, 0.24, 0.95), 1100);
        } else {
          this.launchAt(0.2, 0.3, 0.75);
          window.setTimeout(() => !this.disposed && this.launchAt(0.5, 0.22, 0.95), 550);
          window.setTimeout(() => !this.disposed && this.launchAt(0.8, 0.3, 0.75), 1100);
        }
      }
      this.nextAmbient = t + (finale ? rand(420, 800) : this.ambient === 'celebration' ? rand(4200, 6500) : rand(6500, 9500));
    }

    this.rockets = this.rockets.filter((r) => {
      r.y += r.vy * dt;
      r.vy += h * 0.12 * dt;
      ctx.fillStyle = '#ffe9bb';
      ctx.beginPath(); ctx.arc(r.x, r.y, 2.2, 0, Math.PI * 2); ctx.fill();
      if (r.y <= r.ty || r.vy > -h * 0.05) { this.explode(r.x, r.y, r.charge); return false; }
      return true;
    });

    ctx.globalCompositeOperation = 'lighter';
    this.particles = this.particles.filter((p) => {
      p.life += dt;
      if (p.life >= p.max) return false;
      const drag = Math.exp(-0.9 * dt);
      p.vx *= drag; p.vy = p.vy * drag + p.grav * dt;
      p.x += p.vx * dt; p.y += p.vy * dt;
      const a = 1 - p.life / p.max;
      const R = p.size * 5.2 * a + 1.2;
      const glow = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, R);
      glow.addColorStop(0, `hsla(${p.hue}, 100%, 92%, ${a})`);
      glow.addColorStop(0.25, `hsla(${p.hue}, 95%, ${60 + a * 22}%, ${a * 0.75})`);
      glow.addColorStop(1, `hsla(${p.hue}, 90%, 50%, 0)`);
      ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(p.x, p.y, R, 0, Math.PI * 2); ctx.fill();
      // water reflection
      const ry = h * 0.86 + (h * 0.86 - p.y) * 0.35;
      if (ry < h) {
        ctx.fillStyle = `hsla(${p.hue}, 95%, 62%, ${a * 0.55})`;
        ctx.fillRect(p.x + Math.sin(p.y * 0.05 + t * 0.002) * 3, ry, p.size * 3.2, 2.2);
      }
      return true;
    });
    ctx.globalCompositeOperation = 'source-over';
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
  }
}

/* ------------------------------------------------------------------ */
/* Three.js engine                                                     */
/* ------------------------------------------------------------------ */
const MAX_PARTICLES = 50000;
const MAX_TRAILS = 30000; // segments
const MAX_SMOKE = 420;

const particleVert = /* glsl */ `
  attribute float aSize;
  attribute vec3 aColor;
  attribute float aAlpha;
  uniform float uScale;
  uniform float uMirror;
  uniform float uTime;
  uniform float uWaterNdcY;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vFog;
  varying float vMirror;
  varying vec2 vNdc;
  void main() {
    vColor = aColor;
    vAlpha = aAlpha;
    vMirror = uMirror;
    vec3 p = position;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    float dist = max(1.0, -mv.z);
    // aerial perspective: far shells dissolve into the night haze
    vFog = smoothstep(24.0, 46.0, dist);
    gl_PointSize = aSize * uScale / dist;
    vec4 clip = projectionMatrix * mv;
    vNdc = clip.xy / max(clip.w, 0.0001);
    if (uMirror > 0.5) {
      // TRUE water reflection, done in screen space: the burst shape
      // (sphere / willow arcs) is mirrored across the waterline into
      // the water region, vertically compressed like a real reflection
      // seen at a grazing angle, with ripple wobble growing downward.
      float above = vNdc.y - uWaterNdcY;
      if (above < -0.01) { vAlpha = 0.0; } // already below water: no reflection
      float depth = clamp(above * 1.15, 0.0, 1.0);
      float reflY = uWaterNdcY - above * 0.60;
      float ripple = sin(reflY * 90.0 + uTime * 2.6 + vNdc.x * 14.0) * 0.004
                   + sin(reflY * 210.0 - uTime * 3.8) * 0.0035;
      float reflX = vNdc.x + ripple * (0.35 + depth);
      clip.xy = vec2(reflX, reflY) * clip.w;
      vNdc = vec2(reflX, reflY);
      vAlpha *= 1.30 * (1.0 - depth * 0.22);
      gl_PointSize *= 1.30;
    }
    gl_Position = clip;
  }
`;
const particleFrag = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  varying float vFog;
  varying float vMirror;
  varying vec2 vNdc;
  uniform float uTime;
  void main() {
    vec2 uv = gl_PointCoord - 0.5;
    float d = length(uv) * 2.0;
    if (d > 1.0) discard;
    // photographic star: white-hot core, coloured corona, wide soft halo,
    // faint horizontal anamorphic streak — no hard-edged dots.
    float core = exp(-d * d * 14.0);
    float corona = exp(-d * d * 3.2) * 0.38;
    float halo = exp(-d * 2.6) * 0.09;
    float streak = exp(-abs(uv.y) * 26.0) * exp(-abs(uv.x) * 3.4) * 0.16;
    vec3 col = vColor * (corona + halo + streak)
             + mix(vColor, vec3(1.0, 0.98, 0.94), 0.7) * core * 1.45;
    col = mix(col, vec3(0.05, 0.07, 0.13), vFog * 0.72);
    float a = clamp(core + corona + halo + streak, 0.0, 1.0) * vAlpha * (1.0 - vFog * 0.45);
    if (vMirror > 0.5) {
      // water surface breakup: horizontal ripple bands shatter the
      // reflected shape into shimmering fragments, never a solid copy
      float band = sin(vNdc.y * 260.0 + sin(vNdc.x * 46.0 + uTime * 1.9) * 2.4 + uTime * 3.2);
      a *= 0.78 + 0.22 * smoothstep(-1.0, 0.35, band);
      col *= vec3(1.25, 1.32, 1.55); // bright enough to read as the burst mirrored in water
    }
    if (a < 0.003) discard;
    gl_FragColor = vec4(col, a);
  }
`;
const trailVert = /* glsl */ `
  attribute vec3 aColor;
  attribute float aAlpha;
  uniform float uMirror;
  uniform float uTime;
  uniform float uWaterNdcY;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vColor = aColor;
    vAlpha = aAlpha;
    vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    if (uMirror > 0.5) {
      vec2 ndc = clip.xy / max(clip.w, 0.0001);
      float above = ndc.y - uWaterNdcY;
      if (above < -0.01) vAlpha = 0.0;
      float depth = clamp(above * 1.15, 0.0, 1.0);
      float reflY = uWaterNdcY - above * 0.60;
      float ripple = sin(reflY * 90.0 + uTime * 2.6 + ndc.x * 14.0) * 0.004
                   + sin(reflY * 210.0 - uTime * 3.8) * 0.0035;
      clip.xy = vec2(ndc.x + ripple * (0.35 + depth), reflY) * clip.w;
      vAlpha *= 1.05 * (1.0 - depth * 0.22);
    }
    gl_Position = clip;
  }
`;
const trailFrag = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() { gl_FragColor = vec4(vColor, vAlpha); }
`;

interface Rocket {
  x: number; y: number; z: number;
  vx: number; vy: number;
  targetY: number; charge: number;
  type: ShellType; color: [number, number, number];
  wobble: number; age: number;
}

class Engine3D implements EngineHandle {
  readonly is3d = true;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private composer: EffectComposer | null = null;
  private bloom: UnrealBloomPass | null = null;
  private afterimage: AfterimagePass | null = null;
  private raf = 0;
  private disposed = false;
  private last = performance.now();
  private elapsed = 0;

  private q: Quality = initialQuality();
  private frameEma = 16;
  private lastQualityChange = 0;
  private dynScale = 1;

  // particle pool (struct-of-arrays, swap-remove, zero per-frame allocation)
  private pCount = 0;
  private pPos = new Float32Array(MAX_PARTICLES * 3);
  private pVel = new Float32Array(MAX_PARTICLES * 3);
  private pBase = new Float32Array(MAX_PARTICLES * 3);
  private pLife = new Float32Array(MAX_PARTICLES);
  private pMaxLife = new Float32Array(MAX_PARTICLES);
  private pSize = new Float32Array(MAX_PARTICLES);
  private pDrag = new Float32Array(MAX_PARTICLES);
  private pGrav = new Float32Array(MAX_PARTICLES);
  private pFlag = new Uint8Array(MAX_PARTICLES); // 1 flicker, 2 crossette-split, 4 crackle-spawn, 8 trail
  private pSeed = new Float32Array(MAX_PARTICLES);
  private pGeo = new THREE.BufferGeometry();
  private pColAttr = new THREE.BufferAttribute(new Float32Array(MAX_PARTICLES * 3), 3);
  private pAlphaAttr = new THREE.BufferAttribute(new Float32Array(MAX_PARTICLES), 1);
  private pSizeAttr = new THREE.BufferAttribute(new Float32Array(MAX_PARTICLES), 1);
  private pMat: THREE.ShaderMaterial;
  private pMirrorMat: THREE.ShaderMaterial;

  // trail segments pool
  private tCount = 0;
  private tPos = new Float32Array(MAX_TRAILS * 6);
  private tCol = new Float32Array(MAX_TRAILS * 6);
  private tLife = new Float32Array(MAX_TRAILS);
  private tMaxLife = new Float32Array(MAX_TRAILS);
  private tAlpha = new Float32Array(MAX_TRAILS);
  private tGeo = new THREE.BufferGeometry();
  private tAlphaAttr = new THREE.BufferAttribute(new Float32Array(MAX_TRAILS * 2), 1);
  private tMat: THREE.ShaderMaterial;
  private tMirrorMat: THREE.ShaderMaterial;

  // smoke pool
  private sCount = 0;
  private sPos = new Float32Array(MAX_SMOKE * 3);
  private sVel = new Float32Array(MAX_SMOKE * 3);
  private sLife = new Float32Array(MAX_SMOKE);
  private sMaxLife = new Float32Array(MAX_SMOKE);
  private sTint = new Float32Array(MAX_SMOKE * 3);
  private sGeo = new THREE.BufferGeometry();
  private sColAttr = new THREE.BufferAttribute(new Float32Array(MAX_SMOKE * 3), 3);
  private sAlphaAttr = new THREE.BufferAttribute(new Float32Array(MAX_SMOKE), 1);
  private sSizeAttr = new THREE.BufferAttribute(new Float32Array(MAX_SMOKE), 1);

  private rockets: Rocket[] = [];
  private flashes: Array<{ light: THREE.PointLight; life: number; max: number; peak: number }> = [];
  private flashPool: THREE.PointLight[] = [];

  private aimX = 0; private aimY = 0;
  private camX = 0; private camY = 0;
  private zoom = 22; private zoomTarget = 22;
  private ambient: AmbientMode = 'sparse';
  private nextAmbient = 900;
  private ambientQueue: Array<{
    at: number; x: number; y: number; charge: number;
    type: ShellType; z: number; color: [number, number, number];
  }> = [];
  private showEvents: ShowEvent[] = [];
  private showIdx = 0;
  private showStartElapsed = 0;
  private shake = 0;
  private emitters: Array<{ x: number; z: number; until: number; next: number }> = [];
  private wind = 0.25;

  // 3D countdown digits (canvas texture plane)
  private digitCanvas = document.createElement('canvas');
  private digitTexture: THREE.CanvasTexture;
  private digitPlane: THREE.Mesh;
  private digitMain = '';
  private digitLabels = '';
  private digitPrev = '';
  private digitAnim = 1;

  private waterUniforms: Record<string, THREE.IUniform> = {};
  private onContextLost = (e: Event) => {
    e.preventDefault();
    this.opts.onFatal?.('webgl-context-lost');
  };

  constructor(private canvas: HTMLCanvasElement, private opts: EngineOptions) {
    this.renderer = new THREE.WebGLRenderer({
      canvas, antialias: false, alpha: false, powerPreference: 'high-performance',
      stencil: false, depth: true,
    });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.02;
    canvas.addEventListener('webglcontextlost', this.onContextLost);

    this.camera = new THREE.PerspectiveCamera(50, 1, 0.1, 120);
    this.camera.position.set(0, 0.4, this.zoom);

    this.buildSky();
    this.buildCityAndWater();
    this.buildStars();

    // particles
    const posAttr = new THREE.BufferAttribute(this.pPos, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    this.pColAttr.setUsage(THREE.DynamicDrawUsage);
    this.pAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.pSizeAttr.setUsage(THREE.DynamicDrawUsage);
    this.pGeo.setAttribute('position', posAttr);
    this.pGeo.setAttribute('aColor', this.pColAttr);
    this.pGeo.setAttribute('aAlpha', this.pAlphaAttr);
    this.pGeo.setAttribute('aSize', this.pSizeAttr);
    this.pGeo.setDrawRange(0, 0);
    const mkParticleMat = (mirror: boolean) => new THREE.ShaderMaterial({
      vertexShader: particleVert, fragmentShader: particleFrag,
      uniforms: {
        uScale: { value: 300 }, uMirror: { value: mirror ? 1 : 0 }, uTime: { value: 0 }, uWaterNdcY: { value: -0.37 },
      },
      transparent: true, depthWrite: false, depthTest: !mirror, blending: THREE.AdditiveBlending,
    });
    this.pMat = mkParticleMat(false);
    this.pMirrorMat = mkParticleMat(true);
    const points = new THREE.Points(this.pGeo, this.pMat);
    points.frustumCulled = false;
    points.renderOrder = 6;
    this.scene.add(points);
    const mirror = new THREE.Points(this.pGeo, this.pMirrorMat);
    mirror.frustumCulled = false;
    mirror.renderOrder = 8;
    this.scene.add(mirror);

    // trails
    const tPosAttr = new THREE.BufferAttribute(this.tPos, 3);
    tPosAttr.setUsage(THREE.DynamicDrawUsage);
    const tColAttr = new THREE.BufferAttribute(this.tCol, 3);
    tColAttr.setUsage(THREE.DynamicDrawUsage);
    this.tAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.tGeo.setAttribute('position', tPosAttr);
    this.tGeo.setAttribute('aColor', tColAttr);
    this.tGeo.setAttribute('aAlpha', this.tAlphaAttr);
    this.tGeo.setDrawRange(0, 0);
    const mkTrailMat = (mirror: boolean) => new THREE.ShaderMaterial({
      vertexShader: trailVert, fragmentShader: trailFrag,
      uniforms: { uMirror: { value: mirror ? 1 : 0 }, uTime: { value: 0 }, uWaterNdcY: { value: -0.37 } },
      transparent: true, depthWrite: false, depthTest: !mirror, blending: THREE.AdditiveBlending,
    });
    this.tMat = mkTrailMat(false);
    this.tMirrorMat = mkTrailMat(true);
    const trails = new THREE.LineSegments(this.tGeo, this.tMat);
    trails.frustumCulled = false;
    trails.renderOrder = 5;
    this.scene.add(trails);
    const trailsMirror = new THREE.LineSegments(this.tGeo, this.tMirrorMat);
    trailsMirror.frustumCulled = false;
    trailsMirror.renderOrder = 7;
    this.scene.add(trailsMirror);

    // smoke
    const sPosAttr = new THREE.BufferAttribute(this.sPos, 3);
    sPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.sColAttr.setUsage(THREE.DynamicDrawUsage);
    this.sAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.sSizeAttr.setUsage(THREE.DynamicDrawUsage);
    this.sGeo.setAttribute('position', sPosAttr);
    this.sGeo.setAttribute('aColor', this.sColAttr);
    this.sGeo.setAttribute('aAlpha', this.sAlphaAttr);
    this.sGeo.setAttribute('aSize', this.sSizeAttr);
    this.sGeo.setDrawRange(0, 0);
    const smokeMat = new THREE.ShaderMaterial({
      vertexShader: particleVert,
      fragmentShader: /* glsl */ `
        varying vec3 vColor; varying float vAlpha; varying float vFog;
        void main() {
          float d = length(gl_PointCoord - 0.5) * 2.0;
          float a = smoothstep(1.0, 0.15, d) * vAlpha;
          if (a < 0.002) discard;
          gl_FragColor = vec4(vColor, a);
        }`,
      uniforms: { uScale: { value: 300 }, uMirror: { value: 0 }, uTime: { value: 0 }, uWaterNdcY: { value: -0.37 } },
      transparent: true, depthWrite: false, blending: THREE.NormalBlending,
    });
    const smoke = new THREE.Points(this.sGeo, smokeMat);
    smoke.frustumCulled = false;
    smoke.renderOrder = 4;
    this.scene.add(smoke);
    this.smokeMat = smokeMat;

    // flash lights pool
    for (let i = 0; i < 4; i++) {
      const light = new THREE.PointLight(0xffd9a0, 0, 42, 1.6);
      this.scene.add(light);
      this.flashPool.push(light);
    }
    this.scene.add(new THREE.AmbientLight(0x2a3555, 1.4));

    // countdown digits plane
    this.digitCanvas.width = 1400;
    this.digitCanvas.height = 360;
    this.digitTexture = new THREE.CanvasTexture(this.digitCanvas);
    this.digitTexture.anisotropy = 4;
    const digitMat = new THREE.MeshBasicMaterial({
      map: this.digitTexture, transparent: true, depthWrite: false,
    });
    this.digitPlane = new THREE.Mesh(new THREE.PlaneGeometry(13.2, 3.4), digitMat);
    this.digitPlane.position.set(0, -3.1, -1.5);
    this.digitPlane.renderOrder = 2;
    this.scene.add(this.digitPlane);

    this.applyQuality(true);
    this.resize();
    const loop = (t: number) => {
      if (this.disposed) return;
      this.frame(t);
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  private smokeMat!: THREE.ShaderMaterial;

  quality(): Quality { return this.q; }

  private particleCap(): number {
    return this.q === 'high' ? 38000 : this.q === 'medium' ? 10500 : 4500;
  }

  private applyQuality(force = false): void {
    void force;
    const dprCap = this.q === 'high' ? 2 : this.q === 'medium' ? 1.75 : 1.35;
    const dpr = Math.min(window.devicePixelRatio || 1, dprCap) * this.dynScale;
    this.renderer.setPixelRatio(Math.max(0.75, dpr));
    if (this.q === 'low') {
      this.composer = null;
      this.bloom = null;
      this.afterimage = null;
    } else if (!this.composer) {
      const size = new THREE.Vector2();
      this.renderer.getSize(size);
      this.composer = new EffectComposer(this.renderer);
      this.composer.addPass(new RenderPass(this.scene, this.camera));
      // Long-exposure frame feedback: stars paint luminous ribbons instead
      // of dotted particle trails — the single biggest realism lever.
      this.afterimage = new AfterimagePass(
        this.opts.reducedMotion ? 0.5 : this.q === 'high' ? 0.76 : 0.62,
      );
      this.composer.addPass(this.afterimage);
      this.bloom = new UnrealBloomPass(size, this.q === 'high' ? 0.72 : 0.42, 0.55, 0.58);
      this.composer.addPass(this.bloom);
      const grain = new ShaderPass({
        uniforms: { tDiffuse: { value: null }, uTime: { value: 0 } },
        vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
        fragmentShader: /* glsl */ `
          uniform sampler2D tDiffuse; uniform float uTime; varying vec2 vUv;
          float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
          void main(){
            vec4 c = texture2D(tDiffuse, vUv);
            c.rgb = c.rgb / (1.0 + max(c.rgb - 0.85, 0.0) * 0.9); // soft highlight roll-off
            float d = distance(vUv, vec2(0.5, 0.46));
            c.rgb *= smoothstep(0.95, 0.42, d) * 0.38 + 0.62; // vignette
            c.rgb += (hash(vUv * vec2(1920.0,1080.0) + fract(uTime)) - 0.5) * 0.028; // film grain
            gl_FragColor = c;
          }`,
      });
      grain.uniforms.uTime.value = 0;
      this.grainPass = grain;
      this.composer.addPass(grain);
      this.composer.addPass(new OutputPass());
    } else if (this.bloom) {
      this.bloom.strength = this.q === 'high' ? 0.72 : 0.42;
    }
    this.resize();
  }
  private grainPass: ShaderPass | null = null;

  resize(): void {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.composer?.setSize(w, h);
    const scale = h * this.renderer.getPixelRatio() * 0.17;
    this.pMat.uniforms.uScale.value = scale;
    this.pMirrorMat.uniforms.uScale.value = scale;
    if (this.smokeMat) this.smokeMat.uniforms.uScale.value = scale;
    // keep digits inside the visible width on portrait phones
    const visH = 2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * this.zoom;
    const visW = visH * this.camera.aspect;
    const dw = Math.min(13.2, visW * 0.9);
    this.digitPlane.scale.set(dw / 13.2, dw / 13.2, 1);
    this.digitPlane.position.y = this.camera.aspect < 0.8 ? -1.7 : -2.35;
  }

  private buildSky(): void {
    const mat = new THREE.ShaderMaterial({
      depthWrite: false,
      uniforms: { uTime: { value: 0 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: /* glsl */ `
        uniform float uTime; varying vec2 vUv;
        float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
        float noise(vec2 p){
          vec2 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1,0)), f.x),
                     mix(hash(i + vec2(0,1)), hash(i + vec2(1,1)), f.x), f.y);
        }
        void main(){
          vec3 top = vec3(0.012, 0.016, 0.035);
          vec3 mid = vec3(0.026, 0.042, 0.088);
          vec3 low = vec3(0.020, 0.024, 0.047);
          vec3 col = mix(low, mid, smoothstep(0.0, 0.45, vUv.y));
          col = mix(col, top, smoothstep(0.45, 1.0, vUv.y));
          // faint nebula
          float n = noise(vUv * vec2(5.0, 3.0) + vec2(uTime * 0.004, 0.0));
          n = smoothstep(0.55, 0.95, n) * 0.10 * smoothstep(0.25, 0.8, vUv.y);
          col += vec3(0.35, 0.30, 0.55) * n;
          float n2 = noise(vUv * vec2(3.0, 2.0) + 7.3);
          col += vec3(0.55, 0.42, 0.22) * smoothstep(0.62, 0.98, n2) * 0.05;
          // horizon warmth (city glow)
          col += vec3(0.34, 0.22, 0.09) * pow(1.0 - vUv.y, 6.0) * 0.38;
          col += vec3(0.10, 0.12, 0.20) * pow(1.0 - vUv.y, 3.0) * 0.35;
          // moon: small bright disc with a wide silver halo, upper right
          vec2 mp = (vUv - vec2(0.80, 0.82)) * vec2(1.9, 1.0);
          float md = length(mp);
          col += vec3(0.85, 0.90, 1.0) * exp(-md * md * 900.0) * 1.5;
          col += vec3(0.45, 0.52, 0.72) * exp(-md * 7.0) * 0.16;
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    this.skyMat = mat;
    const sky = new THREE.Mesh(new THREE.PlaneGeometry(160, 90), mat);
    sky.position.set(0, 6, -34);
    sky.renderOrder = -2;
    this.scene.add(sky);
  }
  private skyMat!: THREE.ShaderMaterial;

  private buildStars(): void {
    const N = 1100;
    const pos = new Float32Array(N * 3);
    const col = new Float32Array(N * 3);
    const alpha = new Float32Array(N);
    const size = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      pos[i * 3] = rand(-55, 55);
      pos[i * 3 + 1] = rand(-4, 34);
      pos[i * 3 + 2] = rand(-30, -18);
      const warm = Math.random() < 0.35;
      const b = rand(0.35, 1);
      col[i * 3] = b;
      col[i * 3 + 1] = b * (warm ? 0.88 : 0.94);
      col[i * 3 + 2] = b * (warm ? 0.72 : 1);
      alpha[i] = rand(0.25, 0.9);
      size[i] = rand(0.5, 1.5);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1));
    geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    const mat = new THREE.ShaderMaterial({
      vertexShader: particleVert, fragmentShader: particleFrag,
      uniforms: { uScale: { value: 160 }, uMirror: { value: 0 }, uTime: { value: 0 }, uWaterNdcY: { value: -0.37 } },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const stars = new THREE.Points(geo, mat);
    stars.frustumCulled = false;
    stars.renderOrder = -1;
    this.scene.add(stars);
  }

  private buildCityAndWater(): void {
    const skyline = (seedInit: number, fill: string, winAlpha: number, hMax: number) => {
      const c = document.createElement('canvas');
      c.width = 2048; c.height = 256;
      const g = c.getContext('2d')!;
      let seed = seedInit;
      const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      let x = -20;
      while (x < c.width) {
        const bw = 18 + Math.pow(rnd(),1.6) * 110;
        const bh = 28 + Math.pow(rnd(),1.35) * hMax;
        const top = c.height - bh;
        const bg = g.createLinearGradient(0, top, 0, c.height);
        bg.addColorStop(0, fill);
        bg.addColorStop(1, '#1a2340');
        g.fillStyle = bg;
        g.fillRect(x, top, bw, bh);
        g.fillStyle = fill;
        // irregular roofline: stepped setbacks / sloped caps
        const steps = Math.floor(rnd() * 3);
        for (let sIdx = 0; sIdx < steps; sIdx++) {
          const sw = bw * (0.25 + rnd() * 0.5);
          g.fillRect(x + rnd() * (bw - sw), top - 4 - rnd() * 14, sw, 6 + rnd() * 12);
        }
        if (rnd() < 0.22) {
          g.beginPath();
          g.moveTo(x, top); g.lineTo(x + bw / 2, top - 10 - rnd() * 22); g.lineTo(x + bw, top);
          g.closePath(); g.fill();
        }
        // rooftop details: parapet, antenna, water tower, beacon
        if (rnd() < 0.5) g.fillRect(x + bw * 0.2, top - 5, bw * 0.6, 5);
        if (rnd() < 0.3) {
          const ax = x + bw * (0.3 + rnd() * 0.4);
          g.fillRect(ax, top - 22 - rnd() * 18, 2, 24 + rnd() * 18);
          if (rnd() < 0.6) {
            g.fillStyle = 'rgba(255,90,70,0.9)';
            g.beginPath(); g.arc(ax + 1, top - 24 - rnd() * 16, 2.2, 0, Math.PI * 2); g.fill();
            g.fillStyle = fill;
          }
        }
        for (let wy = top + 8; wy < c.height - 6; wy += 7 + rnd() * 5) {
          for (let wx = x + 4; wx < x + bw - 4; wx += 6 + rnd() * 5) {
            const r = rnd();
            if (r < 0.26) {
              const warm = rnd();
              g.fillStyle = warm < 0.72
                ? `rgba(255,${190 + Math.floor(rnd() * 40)},${110 + Math.floor(rnd() * 50)},${winAlpha})`
                : `rgba(185,212,255,${winAlpha * 0.9})`;
              g.globalAlpha = 0.35 + rnd() * 0.65; g.fillRect(wx, wy, 1.6 + rnd() * 2.6, 2.4 + rnd() * 3.6); g.globalAlpha = 1;
            } else if (r < 0.32) {
              g.fillStyle = 'rgba(120,140,190,0.10)';
              g.fillRect(wx, wy, 3, 4.4);
            }
          }
        }
        x += bw + rnd() * 10;
      }
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      return tex;
    };
    const far = new THREE.Mesh(
      new THREE.PlaneGeometry(112, 9.4),
      new THREE.MeshBasicMaterial({ map: skyline(1234, '#131c38', 0.75, 215), transparent: true, depthWrite: false, opacity: 0.85 }),
    );
    far.position.set(-4, WATER_Y + 2.4, -24);
    far.renderOrder = 0;
    this.scene.add(far);
    const near = new THREE.Mesh(
      new THREE.PlaneGeometry(94, 7.8),
      new THREE.MeshBasicMaterial({ map: skyline(42, '#070a16', 1.0, 195), transparent: true, depthWrite: false }),
    );
    near.position.set(0, WATER_Y + 1.75, -18);
    near.renderOrder = 0;
    this.scene.add(near);
    const cityReflection = new THREE.Mesh(
      new THREE.PlaneGeometry(94, 7.8),
      new THREE.MeshBasicMaterial({
        map: (near.material as THREE.MeshBasicMaterial).map,
        transparent: true, depthWrite: false, opacity: 0.16,
      }),
    );
    cityReflection.scale.y = -0.55;
    cityReflection.position.set(0, WATER_Y - 2.15, -17.5);
    cityReflection.renderOrder = 2;
    this.scene.add(cityReflection);

    // obsidian water: gradient + shimmering reflection streaks from recent bursts
    const burstUniforms: THREE.IUniform[] = [];
    for (let i = 0; i < 8; i++) burstUniforms.push({ value: new THREE.Vector4(0, 0, -10, 0) });
    const burstColors: THREE.IUniform[] = [];
    for (let i = 0; i < 8; i++) burstColors.push({ value: new THREE.Color(0, 0, 0) });
    this.waterUniforms = {
      uTime: { value: 0 },
      uBursts: { value: burstUniforms.map((u) => u.value) },
      uBurstColors: { value: burstColors.map((u) => u.value) },
    };
    const waterMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: this.waterUniforms,
      vertexShader: /* glsl */ `
        varying vec2 vUv; varying vec3 vWorld;
        void main(){
          vUv = uv;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorld = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec4 uBursts[8];      // x, y, startTime, strength
        uniform vec3 uBurstColors[8];
        varying vec2 vUv; varying vec3 vWorld;
        float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
        float noise(vec2 p){
          vec2 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1,0)), f.x),
                     mix(hash(i + vec2(0,1)), hash(i + vec2(1,1)), f.x), f.y);
        }
        void main(){
          vec3 deep = vec3(0.016, 0.022, 0.045);
          vec3 sheen = vec3(0.028, 0.04, 0.07);
          vec3 col = mix(sheen, deep, smoothstep(0.0, 1.0, vUv.y));
          float ripple = noise(vec2(vWorld.x * 1.6, vWorld.z * 3.2 - uTime * 0.35));
          col += vec3(0.06, 0.07, 0.10) * smoothstep(0.62, 0.95, ripple) * 0.35;
          // golden path shimmer under each recent burst
          for (int i = 0; i < 8; i++) {
            vec4 b = uBursts[i];
            float age = uTime - b.z;
            if (b.w <= 0.0 || age < 0.0 || age > 3.2) continue;
            float fade = (1.0 - age / 3.2) * b.w;
            float dx = abs(vWorld.x - b.x + sin(vWorld.z * 4.0 + uTime * 2.2) * 0.22);
            float streak = exp(-dx * dx * 1.15);
            float sparkle = step(0.72, noise(vec2(vWorld.x * 14.0, vWorld.z * 26.0 - uTime * 3.0)));
            col += uBurstColors[i] * streak * (0.045 + sparkle * 0.16) * fade;
          }
          float alpha = mix(0.62, 0.94, vUv.y);
          gl_FragColor = vec4(col, alpha);
        }`,
    });
    const water = new THREE.Mesh(new THREE.PlaneGeometry(120, 26), waterMat);
    water.rotation.x = -Math.PI / 2;
    water.position.set(0, WATER_Y, -4);
    water.renderOrder = 1;
    this.scene.add(water);
  }
  private burstCursor = 0;

  private noteBurstForWater(x: number, y: number, color: [number, number, number], strength: number): void {
    const bursts = this.waterUniforms.uBursts.value as THREE.Vector4[];
    const colors = this.waterUniforms.uBurstColors.value as THREE.Color[];
    const i = this.burstCursor++ % 8;
    bursts[i].set(x, y, this.elapsed, strength);
    colors[i].setRGB(color[0], color[1], color[2]);
  }

  /* ---------------- spawning ---------------- */
  private spawn(
    x: number, y: number, z: number, vx: number, vy: number, vz: number,
    color: [number, number, number], life: number, size: number,
    drag: number, grav: number, flag: number,
  ): void {
    if (this.pCount >= Math.min(MAX_PARTICLES, this.particleCap())) return;
    const i = this.pCount++;
    this.pPos.set([x, y, z], i * 3);
    this.pVel.set([vx, vy, vz], i * 3);
    this.pBase.set(color, i * 3);
    this.pLife[i] = 0;
    this.pMaxLife[i] = life;
    this.pSize[i] = size;
    this.pDrag[i] = drag;
    this.pGrav[i] = grav;
    this.pFlag[i] = flag;
    this.pSeed[i] = Math.random() * 100;
  }

  private spawnTrail(
    x0: number, y0: number, z0: number, x1: number, y1: number, z1: number,
    color: [number, number, number], alpha: number, life: number,
  ): void {
    if (this.tCount >= MAX_TRAILS) return;
    const i = this.tCount++;
    this.tPos.set([x0, y0, z0, x1, y1, z1], i * 6);
    this.tCol.set([...color, ...color], i * 6);
    this.tLife[i] = 0;
    this.tMaxLife[i] = life;
    this.tAlpha[i] = alpha;
  }

  private spawnSmoke(x: number, y: number, z: number, tint: [number, number, number], big: boolean): void {
    if (this.sCount >= MAX_SMOKE) return;
    const i = this.sCount++;
    this.sPos.set([x + rand(-0.6, 0.6), y + rand(-0.4, 0.4), z + rand(-0.4, 0.4)], i * 3);
    this.sVel.set([rand(-0.25, 0.25) + this.wind * 0.4, rand(0.12, 0.4), rand(-0.1, 0.1)], i * 3);
    this.sLife[i] = 0;
    this.sMaxLife[i] = rand(3.5, 6.5);
    // smoke lit by the burst, cooling to blue-grey
    this.sTint.set([tint[0] * 0.5 + 0.08, tint[1] * 0.42 + 0.09, tint[2] * 0.4 + 0.14], i * 3);
    this.sSizeAttr.array[i] = big ? rand(26, 44) : rand(14, 26);
  }

  private viewSize(): { w: number; h: number } {
    const h = 2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * this.zoom;
    return { w: h * this.camera.aspect, h };
  }
  private toWorld(nx: number, ny: number): { x: number; y: number } {
    const { w, h } = this.viewSize();
    return { x: (nx - 0.5) * w, y: (0.5 - ny) * h + 0.4 };
  }

  launchAt(nx: number, ny: number, charge = 0): void {
    const { x, y } = this.toWorld(nx, ny);
    this.launchTo(x, Math.max(y, -1), charge);
  }
  burstAt(nx: number, ny: number, charge = 0): void {
    const { x, y } = this.toWorld(nx, ny);
    this.explode(x, Math.max(y, -2), rand(-2.5, 1.5), charge, pick(SHELL_TYPES), pick(PALETTES));
  }
  launchRandom(size = 1): void {
    const { w } = this.viewSize();
    const x = rand(-0.42, 0.42) * Math.min(w, 34);
    const y = rand(1.2, 6.8);
    this.launchTo(x, y, Math.max(0, Math.min(1.4, size - 0.55)));
  }

  private launchTo(
    x: number, targetY: number, charge: number,
    type?: ShellType, z?: number, startXOverride?: number,
    color?: [number, number, number],
  ): void {
    const startX = startXOverride ?? x + rand(-1.6, 1.6);
    const dy = targetY - (WATER_Y + 0.3);
    const vy = Math.sqrt(2 * 5.2 * Math.max(2, dy)) * rand(0.98, 1.05);
    this.rockets.push({
      x: startX, y: WATER_Y + 0.3, z: z ?? rand(-3, 1),
      vx: (x - startX) * 0.55, vy,
      targetY, charge,
      type: type ?? pick(SHELL_TYPES),
      color: color ?? pick(PALETTES),
      wobble: rand(0, Math.PI * 2), age: 0,
    });
    const depth01 = Math.min(1, Math.max(0, (2.2 - (z ?? -1)) / 9.7));
    this.opts.onLaunch?.(0.65 + charge * 0.7, depth01, Math.min(1.6, (vy / 5.2) * 0.88));
  }

  private explode(
    x: number, y: number, z: number, charge: number,
    type: ShellType, color: [number, number, number],
  ): void {
    const scale = 0.75 + charge * 0.85 + rand(-0.08, 0.14);
    const budget = this.q === 'high' ? 0.92 : this.q === 'medium' ? 0.42 : 0.28;
    const white: [number, number, number] = [1, 0.97, 0.9];
    const sphere = (
      n: number, speed: number, life: [number, number], size: number,
      col: [number, number, number], drag: number, grav: number, flag: number,
      squashY = 1,
    ) => {
      for (let i = 0; i < n; i++) {
        const u = Math.random() * 2 - 1;
        const th = Math.random() * Math.PI * 2;
        const s = Math.sqrt(1 - u * u);
        const v = speed * (0.94 + Math.random() * 0.11); // thin spherical shell, like a real break
        this.spawn(
          x, y, z,
          Math.cos(th) * s * v, u * v * squashY, Math.sin(th) * s * v * 0.7,
          col, rand(life[0], life[1]), size * rand(0.75, 1.3), drag, grav, flag,
        );
      }
    };

    switch (type) {
      case 'peony':
        sphere(Math.floor(470 * budget * scale), 6.4 * scale, [1.5, 2.4], 2.1, color, 1.15, 1.5, 8);
        break;
      case 'willow': {
        const gold: [number, number, number] = [1, 0.76, 0.38];
        sphere(Math.floor(560 * budget * scale), 4.9 * scale, [3.6, 5.4], 1.7, gold, 0.42, 3.1, 8);
        break;
      }
      case 'ring': {
        // randomly tilted ring plane
        const nrm = new THREE.Vector3(rand(-0.7, 0.7), rand(-0.45, 0.45), 1).normalize();
        const uAxis = new THREE.Vector3(0, 1, 0).cross(nrm).normalize();
        const vAxis = nrm.clone().cross(uAxis).normalize();
        const n = Math.floor(240 * budget * scale);
        const speed = 6.8 * scale;
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2 + rand(-0.012, 0.012);
          const dir = uAxis.clone().multiplyScalar(Math.cos(a))
            .add(vAxis.clone().multiplyScalar(Math.sin(a)));
          const v = speed * rand(0.97, 1.03);
          this.spawn(x, y, z, dir.x * v, dir.y * v, dir.z * v * 0.7,
            color, rand(1.7, 2.5), 2.0, 1.0, 1.25, 8);
        }
        sphere(Math.floor(40 * budget), 1.6 * scale, [1, 1.6], 1.8, white, 1.2, 1.2, 0);
        break;
      }
      case 'palm': {
        const n = Math.floor(130 * budget * scale);
        for (let i = 0; i < n; i++) {
          const a = Math.random() * Math.PI * 2;
          const tilt = Math.pow(Math.random(), 1.6) * 0.85;
          const v = rand(6.5, 9) * scale;
          this.spawn(x, y, z,
            Math.cos(a) * Math.sin(tilt) * v, Math.cos(tilt) * v, Math.sin(a) * Math.sin(tilt) * v * 0.6,
            color, rand(2.2, 3.4), 2.6, 0.7, 3.1, 8);
        }
        break;
      }
      case 'crossette': {
        const n = Math.floor(90 * budget * scale);
        for (let i = 0; i < n; i++) {
          const u = Math.random() * 2 - 1;
          const th = Math.random() * Math.PI * 2;
          const s = Math.sqrt(1 - u * u);
          const v = 5.6 * scale * rand(0.85, 1.1);
          this.spawn(x, y, z, Math.cos(th) * s * v, u * v, Math.sin(th) * s * v * 0.7,
            color, rand(1.5, 2.1), 2.8, 0.95, 1.7, 2 | 8);
        }
        break;
      }
      case 'crackle':
        sphere(Math.floor(340 * budget * scale), 6.0 * scale, [1.8, 2.9], 1.9, color, 1.05, 1.6, 1 | 4 | 8);
        break;
      case 'peony-core': {
        const core = pick(PALETTES);
        sphere(Math.floor(460 * budget * scale), 6.6 * scale, [1.6, 2.5], 2.1, color, 1.15, 1.5, 8);
        sphere(Math.floor(190 * budget * scale), 3.1 * scale, [1.9, 2.7], 1.9, core, 1.0, 1.35, 8);
        break;
      }
      case 'chrysanthemum':
        // dense, long drooping trails
        sphere(Math.floor(560 * budget * scale), 6.2 * scale, [2.4, 3.6], 1.9, color, 0.8, 2.1, 8);
        break;
      case 'brocade': {
        // golden brocade crown: slow, dense, glittering fall
        const gold: [number, number, number] = [1, 0.74, 0.34];
        sphere(Math.floor(540 * budget * scale), 4.7 * scale, [3.4, 5.0], 2.0, gold, 0.5, 2.8, 8 | 1);
        sphere(Math.floor(120 * budget * scale), 3.2 * scale, [2.2, 3.4], 1.7, white, 0.7, 2.0, 8 | 1);
        break;
      }
      case 'multi-break': {
        // parent stars that each break again into a small bouquet
        const n = Math.floor(64 * budget * scale);
        for (let i = 0; i < n; i++) {
          const u = Math.random() * 2 - 1;
          const th = Math.random() * Math.PI * 2;
          const sp = Math.sqrt(1 - u * u);
          const v = 5.2 * scale * rand(0.85, 1.1);
          this.spawn(x, y, z, Math.cos(th) * sp * v, u * v, Math.sin(th) * sp * v * 0.7,
            color, rand(1.7, 2.3), 2.7, 0.9, 1.6, 16 | 8);
        }
        break;
      }
      case 'waterfall': {
        // golden waterfall: a horizontal curtain that pours downward
        const gold: [number, number, number] = [1, 0.76, 0.36];
        const n = Math.floor(620 * budget * scale);
        for (let i = 0; i < n; i++) {
          const ox = (Math.random() * 2 - 1) * 3.4 * scale;
          this.spawn(x + ox, y + rand(-0.25, 0.25), z + rand(-0.5, 0.5),
            rand(-0.35, 0.35), rand(-0.4, 0.5), rand(-0.15, 0.15),
            gold, rand(2.8, 4.4), 1.8, 0.45, 3.4, 8 | 1);
        }
        break;
      }
      case 'fountain': {
        const n = Math.floor(300 * budget * scale);
        for (let i = 0; i < n; i++) {
          const a = Math.random() * Math.PI * 2;
          const tilt = Math.pow(Math.random(), 1.8) * 0.42;
          const v = rand(5.5, 9.5) * scale;
          this.spawn(x, WATER_Y + 0.25, z,
            Math.cos(a) * Math.sin(tilt) * v, Math.cos(tilt) * v, Math.sin(a) * Math.sin(tilt) * v * 0.5,
            i % 3 ? [1, 0.78, 0.42] : white, rand(1.2, 2.1), 1.8, 0.55, 4.6, 8 | 1);
        }
        break;
      }
      case 'comet':
        sphere(Math.floor(150 * budget * scale), 3.6 * scale, [1.1, 1.8], 2.4, color, 1.0, 1.8, 8);
        break;
      case 'fan':
        sphere(Math.floor(320 * budget * scale), 5.6 * scale, [1.5, 2.3], 2.0, color, 1.05, 1.7, 8);
        break;
      case 'double-core': {
        const inner = pick(PALETTES);
        sphere(Math.floor(360 * budget * scale), 7.0 * scale, [1.6, 2.5], 2.0, color, 1.1, 1.5, 8);
        sphere(Math.floor(200 * budget * scale), 3.4 * scale, [1.9, 2.8], 1.9, inner, 1.0, 1.3, 8);
        sphere(Math.floor(50 * budget), 1.2 * scale, [0.9, 1.4], 2.2, white, 1.3, 1.0, 0);
        break;
      }
    }

    // core flash particles + smoke + light + water streak
    sphere(Math.floor(26 * budget), 1.1 * scale, [0.35, 0.7], 4.2, white, 2.2, 0.2, 0);
    this.spawn(x, y, z, 0, 0, 0,
      [color[0] * 0.6 + 0.4, color[1] * 0.6 + 0.38, color[2] * 0.6 + 0.34],
      0.3, 15 * scale, 3.0, 0, 0); // soft break flash, decays like a photograph
    const smokeN = this.q === 'low' ? 3 : 7;
    for (let i = 0; i < smokeN; i++) this.spawnSmoke(x, y, z - 0.5, color, charge > 0.6);
    const light = this.flashPool.find((l) => l.intensity <= 0.01) ?? this.flashPool[0];
    light.position.set(x, y, z + 3);
    light.color.setRGB(color[0], color[1], color[2]);
    const peak = this.opts.reducedMotion ? 60 : 150 * scale;
    light.intensity = peak;
    this.flashes = this.flashes.filter((f) => f.light !== light);
    this.flashes.push({ light, life: 0, max: 0.55, peak });
    this.noteBurstForWater(x, y, color, Math.min(1.4, scale));
    const { w } = this.viewSize();
    this.opts.onExplode?.(0.65 + charge * 0.8, THREE.MathUtils.clamp(x / (w / 2), -1, 1),
      Math.min(1, Math.max(0, (2.2 - z) / 9.7)));
  }


  /**
   * Ambient director: the page performs on its own like a real fireworks
   * show — phrases with rhythm, far/mid/near layers, size contrast and
   * deliberate pauses — never random particle spam. Same launch/burst
   * physics as tap-to-fire.
   */
  private scheduleAmbientPhrase(): void {
    const { w } = this.viewSize();
    const span = Math.min(w, 36);
    const X = (f: number) => f * span;
    const gold = PALETTES[0], ivory = PALETTES[1], silver = PALETTES[2];
    const deepGold = PALETTES[3], copper = PALETTES[4], emerald = PALETTES[5];
    const sapphire = PALETTES[6];
    const jewel = pick([copper, emerald, sapphire]);
    const now = this.elapsed;
    const q = this.ambientQueue;
    const chargeScale = this.q === 'high' ? 1 : 0.72;
    const add = (dt: number, x: number, y: number, charge: number,
      type: ShellType, z: number, color: [number, number, number]) =>
      q.push({ at: now + dt, x, y, charge: charge * chargeScale, type, z, color });
    const celebration = this.ambient === 'celebration';
    const phrase = Math.floor(Math.random() * (celebration ? 6 : 5));
    let duration = 3;
    switch (phrase) {
      case 0: // solo statement, far and high, then silence
        add(0, X(rand(-0.18, 0.18)), rand(4.6, 6.4), 0.95, pick(['chrysanthemum', 'peony-core'] as ShellType[]), -6.5, gold);
        duration = 3.4;
        break;
      case 1: // call and answer: near small, far large
        add(0, X(-0.30), 3.4, 0.45, 'peony', 1.6, jewel);
        add(1.15, X(0.26), 5.6, 1.0, 'peony-core', -5.5, ivory);
        duration = 3.8;
        break;
      case 2: // golden curtain: willow + brocade staggered across the sky
        add(0, X(-0.34), 5.2, 0.85, 'willow', -4.5, gold);
        add(0.55, X(0.02), 6.0, 1.0, 'brocade', -6, deepGold);
        add(1.1, X(0.36), 5.0, 0.8, 'willow', -3.5, gold);
        duration = 5.2;
        break;
      case 3: // crescendo trio rising left to right, then a ring punctuation
        add(0, X(-0.36), 3.2, 0.4, 'crackle', 0.5, silver);
        add(0.7, X(-0.05), 4.4, 0.65, 'peony', -2.5, jewel);
        add(1.4, X(0.28), 5.8, 0.95, 'chrysanthemum', -5, gold);
        add(2.3, X(0.05), 6.4, 0.7, 'ring', -6.5, ivory);
        duration = 5.4;
        break;
      case 4: // intimate pair low over the water, reflections carry it
        add(0, X(-0.16), 2.6, 0.5, 'palm', 1.8, deepGold);
        add(0.9, X(0.18), 3.1, 0.55, 'crossette', 0.8, jewel);
        duration = 4.2;
        break;
      default: // celebration volley: layered fan with a double-core crown
        for (let i = 0; i < 5; i++) {
          add(i * 0.22, X(-0.4 + i * 0.2), 4.2 + (i % 2) * 1.1, 0.7,
            pick(['peony', 'crackle', 'peony-core'] as ShellType[]),
            i % 2 ? -5.5 : -1.5, i % 2 ? gold : jewel);
        }
        add(1.5, 0, 6.6, 1.15, 'double-core', -6, ivory);
        duration = 5.6;
    }
    q.sort((a, b) => a.at - b.at);
    // breathing room after each phrase — restraint is what reads expensive
    const pause = celebration ? rand(3.0, 5.0) : this.q === 'high' ? rand(3.5, 6.5) : rand(8.0, 13.0);
    this.nextAmbient = performance.now() + (duration + pause) * 1000;
  }

  /* ---------------- controls ---------------- */
  setAmbient(mode: AmbientMode): void {
    if (mode === 'finale' && this.ambient !== 'finale') this.startFinale();
    else this.ambient = mode;
    this.nextAmbient = Math.min(this.nextAmbient, performance.now() + 400);
  }

  /** Directed 40s finale. Must only be called at/after calibrated T-0. */
  startFinale(offsetSeconds = 0): void {
    this.ambient = 'finale';
    this.showEvents = buildShowTimeline(this.camera.aspect || 16 / 9);
    // Joining mid-show: skip cues already past, never replay from the top.
    this.showIdx = this.showEvents.findIndex((e) => e.at > offsetSeconds);
    if (this.showIdx < 0) this.showIdx = this.showEvents.length;
    this.showStartElapsed = this.elapsed - offsetSeconds;
    if (!this.opts.reducedMotion && offsetSeconds < 1) this.shake = Math.max(this.shake, 0.10);
  }

  /** Warm shaders/textures/pools in the last seconds so T-0 does not hitch. */
  prewarm(): void {
    try {
      this.renderer.compile(this.scene, this.camera);
      this.renderer.initTexture(this.digitTexture);
      this.drawDigits(1);
    } catch { /* prewarm is best-effort */ }
  }

  private fireShowEvent(e: ShowEvent): void {
    const { w, h } = this.viewSize();
    const x = (e.x - 0.5) * Math.min(w, 44);
    const y = (0.5 - e.y) * h + 0.4;
    const z = e.layer === 'far' ? -7.5 : e.layer === 'near' ? 2.2 : -2.5;
    const scaleCharge = this.camera.aspect < 0.85 ? e.charge * 0.92 : e.charge;
    if (!this.opts.reducedMotion && (e.at < 1 || (e.at >= 26 && e.at < 33))) {
      this.shake = Math.max(this.shake, 0.055);
    }
    switch (e.kind) {
      case 'fountain':
        this.explode(x, WATER_Y + 0.3, z, scaleCharge, 'fountain', [1, 0.78, 0.42]);
        this.emitters.push({ x, z, until: this.elapsed + 2.6, next: this.elapsed + 0.35 });
        break;
      case 'fan': {
        const n = 7;
        for (let i = 0; i < n; i++) {
          const spread = (i / (n - 1) - 0.5) * Math.min(w * 0.72, 26);
          this.launchTo(x + spread, y + Math.abs(i - 3) * -0.35, scaleCharge * rand(0.8, 1),
            pick(['peony', 'peony-core', 'crackle', 'chrysanthemum'] as ShellType[]), z, x);
        }
        break;
      }
      case 'comet':
        this.launchTo(x, y, scaleCharge, 'comet', z);
        break;
      case 'waterfall':
        this.launchTo(x, y, scaleCharge, 'waterfall', z);
        break;
      default:
        // Opening wave bursts instantly at T-0 (no rise time) for a full screen.
        if (e.at <= 1.15) this.explode(x, y, z, scaleCharge, e.shell as ShellType, pick(PALETTES));
        else this.launchTo(x, y, scaleCharge, e.shell as ShellType, z);
    }
  }
  setAim(nx: number, ny: number): void {
    this.aimX = (nx - 0.5) * 2;
    this.aimY = (0.5 - ny) * 2;
  }
  /** Meteor stardust: a few falling motes of light trailing the pointer. */
  stardust(nx: number, ny: number, strength = 1): void {
    const { x, y } = this.toWorld(nx, ny);
    const n = Math.round(3 * strength);
    for (let i = 0; i < n; i++) {
      this.spawn(
        x + rand(-0.14, 0.14), y + rand(-0.1, 0.14), rand(0.5, 2),
        rand(-0.35, 0.1), rand(-1.15, -0.45), 0,
        Math.random() < 0.7 ? [1, 0.84, 0.52] : [0.92, 0.95, 1],
        rand(0.55, 1.15), rand(0.85, 1.5), 1.1, 0.55, 8,
      );
    }
  }
  setZoom(delta: number): void {
    this.zoomTarget = THREE.MathUtils.clamp(this.zoomTarget + delta, 17.5, 26);
  }

  setCountdownText(main: string, labels: string): void {
    if (main === this.digitMain && labels === this.digitLabels) return;
    this.digitPrev = this.digitMain;
    this.digitMain = main;
    this.digitLabels = labels;
    this.digitAnim = 0;
    this.drawDigits(0);
  }

  private drawDigits(progress: number): void {
    const c = this.digitCanvas;
    const g = c.getContext('2d');
    if (!g) return;
    g.clearRect(0, 0, c.width, c.height);
    const draw = (text: string, yOff: number, alpha: number) => {
      if (!text) return;
      g.save();
      g.globalAlpha = alpha;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      let fontSize = 215;
      g.font = `300 ${fontSize}px "Noto Serif SC", "Songti SC", "STSong", serif`;
      const measured = g.measureText(text).width;
      if (measured > c.width * 0.92) {
        fontSize = Math.floor(fontSize * (c.width * 0.92) / measured);
        g.font = `300 ${fontSize}px "Noto Serif SC", "Songti SC", "STSong", serif`;
      }
      // metallic champagne gradient
      const grad = g.createLinearGradient(0, 40 + yOff, 0, 290 + yOff);
      grad.addColorStop(0, '#fff6e0');
      grad.addColorStop(0.38, '#e8cf96');
      grad.addColorStop(0.55, '#b08d4f');
      grad.addColorStop(0.72, '#f0dcab');
      grad.addColorStop(1, '#8a6d3b');
      g.shadowColor = 'rgba(0,0,0,0.85)';
      g.shadowBlur = 26;
      g.shadowOffsetY = 4;
      g.fillStyle = grad;
      g.fillText(text, c.width / 2, 168 + yOff);
      g.shadowBlur = 0;
      g.strokeStyle = 'rgba(20,14,4,0.55)';
      g.lineWidth = 1;
      g.strokeText(text, c.width / 2, 168 + yOff);
      g.restore();
    };
    const eased = 1 - Math.pow(1 - progress, 3);
    if (progress < 1 && this.digitPrev) draw(this.digitPrev, -eased * 46, 1 - eased);
    draw(this.digitMain, (1 - eased) * 46, Math.min(1, eased + 0.25));
    if (this.digitLabels) {
      g.save();
      g.textAlign = 'center';
      g.font = '400 34px "Noto Serif SC", "Songti SC", serif';
      g.fillStyle = 'rgba(245,235,221,0.72)';
      g.fillText(this.digitLabels, c.width / 2, 322);
      g.restore();
    }
    this.digitTexture.needsUpdate = true;
  }

  /* ---------------- frame ---------------- */
  private frame(t: number): void {
    const dtMs = t - this.last;
    this.last = t;
    const dt = Math.min(0.05, Math.max(0.001, dtMs / 1000));
    this.elapsed += dt;
    this.wind = 0.25 + Math.sin(this.elapsed * 0.13) * 0.35;

    // adaptive quality (EMA + hysteresis + cooldown)
    this.frameEma = this.frameEma * 0.95 + Math.min(dtMs, 100) * 0.05;
    if (t - this.lastQualityChange > 6000) {
      if (this.frameEma > 26 && this.q !== 'low') {
        this.q = this.q === 'high' ? 'medium' : 'low';
        this.lastQualityChange = t;
        this.applyQuality();
      } else if (this.frameEma > 30 && this.q === 'low' && this.dynScale > 0.76) {
        this.dynScale = Math.max(0.75, this.dynScale - 0.12);
        this.lastQualityChange = t;
        this.applyQuality();
      } else if (this.frameEma < 12.5 && this.q !== 'high' && this.elapsed > 20) {
        this.q = this.q === 'low' ? 'medium' : 'high';
        this.lastQualityChange = t;
        this.applyQuality();
      }
    }

    // ambient director scheduler (choreographed phrases, see above)
    if (!this.opts.reducedMotion && this.ambient !== 'off') {
      while (this.ambientQueue.length && this.ambientQueue[0].at <= this.elapsed) {
        const e = this.ambientQueue.shift()!;
        this.launchTo(e.x, e.y, e.charge, e.type, e.z, undefined, e.color);
      }
      if (t >= this.nextAmbient) {
        if (this.ambient === 'finale') {
          this.nextAmbient = t + 120;
        } else if (this.ambient === 'final-ten') {
          this.nextAmbient = t + 900; // App drives one-per-second launches
        } else {
          this.scheduleAmbientPhrase();
        }
      }
    }

    // finale show scheduler (burst times; rockets launched ~1.15s ahead)
    if (this.ambient === 'finale') {
      const showT = this.elapsed - this.showStartElapsed;
      while (this.showIdx < this.showEvents.length) {
        const e = this.showEvents[this.showIdx];
        const fireAt = e.at <= 1.15 || e.kind === 'fountain' ? e.at : e.at - 1.15;
        if (showT < fireAt) break;
        this.fireShowEvent(e);
        this.showIdx++;
      }
      if (showT > SHOW_DURATION + 1) {
        this.ambient = 'celebration';
        this.nextAmbient = t + 1800;
      }
    }
    // ground fountain emitters
    for (let i = this.emitters.length - 1; i >= 0; i--) {
      const em = this.emitters[i];
      if (this.elapsed > em.until) { this.emitters.splice(i, 1); continue; }
      if (this.elapsed >= em.next) {
        em.next = this.elapsed + 0.4;
        this.explode(em.x, WATER_Y + 0.3, em.z, 0.55, 'fountain', [1, 0.78, 0.42]);
      }
    }

    // rockets
    for (let i = this.rockets.length - 1; i >= 0; i--) {
      const r = this.rockets[i];
      r.age += dt;
      const prevX = r.x, prevY = r.y;
      r.vy -= 5.2 * dt;
      r.x += (r.vx + Math.sin(r.age * 9 + r.wobble) * 0.35) * dt;
      r.y += r.vy * dt;
      // tail flame
      for (let s = 0; s < 2; s++) {
        this.spawn(r.x + rand(-0.05, 0.05), r.y - 0.12 - s * 0.14, r.z,
          rand(-0.3, 0.3), rand(-2.6, -1.2), 0,
          [1, 0.72, 0.34], rand(0.3, 0.6), rand(1.5, 2.5), 1.6, -0.6, 0);
      }
      this.spawnTrail(prevX, prevY, r.z, r.x, r.y, r.z, [1, 0.8, 0.45], 0.75, 0.4);
      if (r.y >= r.targetY || r.vy < 0.4) {
        this.rockets.splice(i, 1);
        this.explode(r.x, r.y, r.z, r.charge, r.type, r.color);
      }
    }

    this.updateParticles(dt);
    this.updateTrails(dt);
    this.updateSmoke(dt);

    // flashes decay
    for (let i = this.flashes.length - 1; i >= 0; i--) {
      const f = this.flashes[i];
      f.life += dt;
      const k = Math.max(0, 1 - f.life / f.max);
      f.light.intensity = f.peak * k * k;
      if (k <= 0) this.flashes.splice(i, 1);
    }

    // camera: slow push-in + pointer parallax (off for reduced motion)
    const sway = this.opts.reducedMotion ? 0 : 1;
    this.camX += ((this.aimX * 1.15 + Math.sin(this.elapsed * 0.07) * 0.35 * sway) - this.camX) * Math.min(1, dt * 2.2);
    this.camY += ((0.4 + this.aimY * 0.55) - this.camY) * Math.min(1, dt * 2.2);
    this.zoom += (this.zoomTarget - this.zoom) * Math.min(1, dt * 3);
    this.shake *= Math.exp(-dt * 3.2);
    const shX = this.shake > 0.001 ? (Math.random() * 2 - 1) * this.shake : 0;
    const shY = this.shake > 0.001 ? (Math.random() * 2 - 1) * this.shake * 0.7 : 0;
    this.camera.position.set(this.camX + shX, this.camY + shY, this.zoom);
    this.camera.lookAt(this.camX * 0.55, 0.1, 0);

    // digit roll animation
    if (this.digitAnim < 1) {
      this.digitAnim = Math.min(1, this.digitAnim + dt / 0.5);
      this.drawDigits(this.digitAnim);
    }
    const breathe = 0.94 + Math.sin(this.elapsed * 0.9) * 0.06;
    (this.digitPlane.material as THREE.MeshBasicMaterial).opacity = breathe;

    const time = this.elapsed;
    // waterline in NDC for the screen-space reflection mirror
    const wl = new THREE.Vector3(0, WATER_Y + 0.55, -16).project(this.camera);
    this.pMirrorMat.uniforms.uWaterNdcY.value = wl.y;
    this.tMirrorMat.uniforms.uWaterNdcY.value = wl.y;
    this.pMat.uniforms.uTime.value = time;
    this.pMirrorMat.uniforms.uTime.value = time;
    this.tMat.uniforms.uTime.value = time;
    this.tMirrorMat.uniforms.uTime.value = time;
    this.skyMat.uniforms.uTime.value = time;
    this.waterUniforms.uTime.value = time;
    if (this.grainPass) this.grainPass.uniforms.uTime.value = time;

    if (this.composer) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }

  private updateParticles(dt: number): void {
    const col = this.pColAttr.array as Float32Array;
    const alpha = this.pAlphaAttr.array as Float32Array;
    const size = this.pSizeAttr.array as Float32Array;
    let i = 0;
    while (i < this.pCount) {
      this.pLife[i] += dt;
      const life = this.pLife[i];
      const max = this.pMaxLife[i];
      if (life >= max) {
        // swap-remove with last
        const last = --this.pCount;
        if (i !== last) {
          this.pPos.copyWithin(i * 3, last * 3, last * 3 + 3);
          this.pVel.copyWithin(i * 3, last * 3, last * 3 + 3);
          this.pBase.copyWithin(i * 3, last * 3, last * 3 + 3);
          this.pLife[i] = this.pLife[last];
          this.pMaxLife[i] = this.pMaxLife[last];
          this.pSize[i] = this.pSize[last];
          this.pDrag[i] = this.pDrag[last];
          this.pGrav[i] = this.pGrav[last];
          this.pFlag[i] = this.pFlag[last];
          this.pSeed[i] = this.pSeed[last];
        }
        continue;
      }
      const i3 = i * 3;
      const prevX = this.pPos[i3], prevY = this.pPos[i3 + 1], prevZ = this.pPos[i3 + 2];
      const dragK = Math.exp(-this.pDrag[i] * dt);
      const turb = Math.sin(this.elapsed * 2.1 + this.pSeed[i]) * 0.22;
      this.pVel[i3] = this.pVel[i3] * dragK + (this.wind + turb) * dt;
      this.pVel[i3 + 1] = this.pVel[i3 + 1] * dragK - this.pGrav[i] * dt;
      this.pVel[i3 + 2] *= dragK;
      this.pPos[i3] += this.pVel[i3] * dt;
      this.pPos[i3 + 1] += this.pVel[i3 + 1] * dt;
      this.pPos[i3 + 2] += this.pVel[i3 + 2] * dt;

      const ratio = life / max;
      const flag = this.pFlag[i];

      // crossette split at ~55% life
      if ((flag & 2) && ratio > 0.55 && ratio - dt / max <= 0.55) {
        const base: [number, number, number] = [this.pBase[i3], this.pBase[i3 + 1], this.pBase[i3 + 2]];
        for (let k = 0; k < 4; k++) {
          const a = (k / 4) * Math.PI * 2 + this.pSeed[i];
          this.spawn(
            this.pPos[i3], this.pPos[i3 + 1], this.pPos[i3 + 2],
            this.pVel[i3] * 0.55 + Math.cos(a) * 1.9,
            this.pVel[i3 + 1] * 0.55 + Math.sin(a) * 1.9,
            this.pVel[i3 + 2] * 0.55,
            base, rand(0.7, 1.1), 1.7, 1.1, 1.8, 8,
          );
        }
      }
      // multi-break: parent star breaks into a small bouquet
      if ((flag & 16) && ratio > 0.45 && ratio - dt / max <= 0.45) {
        const base: [number, number, number] = [this.pBase[i3], this.pBase[i3 + 1], this.pBase[i3 + 2]];
        for (let k = 0; k < 9; k++) {
          const u = Math.random() * 2 - 1;
          const th = Math.random() * Math.PI * 2;
          const sp = Math.sqrt(1 - u * u);
          this.spawn(
            this.pPos[i3], this.pPos[i3 + 1], this.pPos[i3 + 2],
            this.pVel[i3] * 0.5 + Math.cos(th) * sp * 2.1,
            this.pVel[i3 + 1] * 0.5 + u * 2.1,
            this.pVel[i3 + 2] * 0.5 + Math.sin(th) * sp * 1.4,
            base, rand(0.8, 1.3), 1.6, 1.1, 1.9, 8,
          );
        }
      }
      // crackle secondary sparks
      if ((flag & 4) && ratio > 0.35 && Math.random() < dt * 2.4) {
        this.spawn(
          this.pPos[i3], this.pPos[i3 + 1], this.pPos[i3 + 2],
          rand(-1.4, 1.4), rand(-1.4, 1.4), rand(-0.6, 0.6),
          [1, 0.94, 0.8], rand(0.12, 0.3), 1.3, 1.8, 1.2, 1,
        );
      }
      // velocity-aligned trail segment (subset, to respect budget)
      const trailMod = this.q === 'low' ? 3 : 1;
      if ((flag & 8) && i % trailMod === 0) {
        const speed = Math.hypot(this.pVel[i3], this.pVel[i3 + 1]);
        if (speed > 1.1) {
          this.spawnTrail(
            prevX - this.pVel[i3] * 0.14, prevY - this.pVel[i3 + 1] * 0.14, prevZ,
            this.pPos[i3], this.pPos[i3 + 1], this.pPos[i3 + 2],
            [this.pBase[i3], this.pBase[i3 + 1], this.pBase[i3 + 2]],
            0.36 * (1 - ratio * 0.7), 0.95,
          );
        }
      }

      // colour temperature: white-hot -> shell colour -> ember orange
      let r = this.pBase[i3], g = this.pBase[i3 + 1], b = this.pBase[i3 + 2];
      if (ratio < 0.12) {
        const k = 1 - ratio / 0.12;
        r += (1 - r) * k * 0.85;
        g += (0.97 - g) * k * 0.85;
        b += (0.9 - b) * k * 0.85;
      } else if (ratio > 0.68) {
        const k = (ratio - 0.68) / 0.32;
        r += (1 - r) * k * 0.7;
        g += (0.42 - g) * k * 0.7;
        b += (0.12 - b) * k * 0.7;
      }
      const hdr = 1.02 - ratio * 0.38;
      col[i3] = r * hdr; col[i3 + 1] = g * hdr; col[i3 + 2] = b * hdr;
      let a = Math.min(1, life / 0.04) * Math.pow(1 - ratio, 1.25) * 0.88;
      a *= 0.84 + 0.16 * Math.sin(this.elapsed * (5 + (this.pSeed[i] % 7)) + this.pSeed[i] * 9);
      if (flag & 1) {
        // strobe / crackle flicker, kept below photosensitivity risk rates
        a *= Math.sin(this.elapsed * 17 + this.pSeed[i] * 7) > 0.15 ? 1 : 0.12;
      }
      if (ratio > 0.78 && this.pSeed[i] % 3 < 1) {
        // ember flicker / brief reignition near end of life
        a *= Math.sin(this.elapsed * 11 + this.pSeed[i] * 13) > -0.25 ? 1.15 : 0.18;
      }
      alpha[i] = a;
      size[i] = this.pSize[i] * 1.22 * (1 - ratio * 0.35);
      i++;
    }
    this.pGeo.setDrawRange(0, this.pCount);
    (this.pGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    this.pColAttr.needsUpdate = true;
    this.pAlphaAttr.needsUpdate = true;
    this.pSizeAttr.needsUpdate = true;
  }

  private updateTrails(dt: number): void {
    const alpha = this.tAlphaAttr.array as Float32Array;
    let i = 0;
    while (i < this.tCount) {
      this.tLife[i] += dt;
      if (this.tLife[i] >= this.tMaxLife[i]) {
        const last = --this.tCount;
        if (i !== last) {
          this.tPos.copyWithin(i * 6, last * 6, last * 6 + 6);
          this.tCol.copyWithin(i * 6, last * 6, last * 6 + 6);
          this.tLife[i] = this.tLife[last];
          this.tMaxLife[i] = this.tMaxLife[last];
          this.tAlpha[i] = this.tAlpha[last];
        }
        continue;
      }
      const a = this.tAlpha[i] * (1 - this.tLife[i] / this.tMaxLife[i]);
      alpha[i * 2] = a * 0.25;
      alpha[i * 2 + 1] = a;
      i++;
    }
    this.tGeo.setDrawRange(0, this.tCount * 2);
    (this.tGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.tGeo.getAttribute('aColor') as THREE.BufferAttribute).needsUpdate = true;
    this.tAlphaAttr.needsUpdate = true;
  }

  private updateSmoke(dt: number): void {
    const col = this.sColAttr.array as Float32Array;
    const alpha = this.sAlphaAttr.array as Float32Array;
    const size = this.sSizeAttr.array as Float32Array;
    let i = 0;
    while (i < this.sCount) {
      this.sLife[i] += dt;
      if (this.sLife[i] >= this.sMaxLife[i]) {
        const last = --this.sCount;
        if (i !== last) {
          this.sPos.copyWithin(i * 3, last * 3, last * 3 + 3);
          this.sVel.copyWithin(i * 3, last * 3, last * 3 + 3);
          this.sTint.copyWithin(i * 3, last * 3, last * 3 + 3);
          this.sLife[i] = this.sLife[last];
          this.sMaxLife[i] = this.sMaxLife[last];
          size[i] = size[last];
        }
        continue;
      }
      const i3 = i * 3;
      this.sPos[i3] += (this.sVel[i3] + this.wind * 0.55) * dt;
      this.sPos[i3 + 1] += this.sVel[i3 + 1] * dt;
      this.sPos[i3 + 2] += this.sVel[i3 + 2] * dt;
      const ratio = this.sLife[i] / this.sMaxLife[i];
      const lit = Math.max(0, 1 - ratio * 2.4); // burst light fades off the smoke
      col[i3] = 0.10 + this.sTint[i3] * lit;
      col[i3 + 1] = 0.11 + this.sTint[i3 + 1] * lit;
      col[i3 + 2] = 0.16 + this.sTint[i3 + 2] * lit;
      alpha[i] = Math.sin(Math.min(1, ratio) * Math.PI) * 0.09;
      size[i] += dt * 7; // slow expansion
      i++;
    }
    this.sGeo.setDrawRange(0, this.sCount);
    (this.sGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    this.sColAttr.needsUpdate = true;
    this.sAlphaAttr.needsUpdate = true;
    this.sSizeAttr.needsUpdate = true;
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      mesh.geometry?.dispose?.();
      const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat?.dispose?.();
    });
    this.digitTexture.dispose();
    this.composer?.dispose();
    this.renderer.dispose();
  }
}

export function createEngine(canvas: HTMLCanvasElement, opts: EngineOptions): EngineHandle {
  if (!opts.force2d) {
    try {
      const test = document.createElement('canvas');
      const gl = test.getContext('webgl2') ?? test.getContext('webgl');
      if (gl) {
        (gl as WebGLRenderingContext).getExtension('WEBGL_lose_context')?.loseContext();
        return new Engine3D(canvas, opts);
      }
    } catch {
      /* fall through to 2D */
    }
  }
  return new Fallback2D(canvas, opts);
}
