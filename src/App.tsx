import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { countdownState, resolveTarget, shanghaiYear } from './lib/time';
import {
  ServerClock, backendBaseUrl, fallbackShowState, fetchShowState, phaseAt,
  sampleOriginDateHeader, wsUrl, type ShowState, type WsMessage,
} from './lib/backend';
import { FireworkAudio } from './lib/audio';
import { createEngine, type EngineHandle } from './three/engine';

const pad = (n: number) => String(n).padStart(2, '0');

export default function App() {
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<EngineHandle | null>(null);
  const audioRef = useRef<FireworkAudio | null>(null);
  const clockRef = useRef<ServerClock | null>(null);
  const [show, setShow] = useState<ShowState | null>(null);
  const showRef = useRef<ShowState | null>(null);
  const [onlineCount, setOnlineCount] = useState(0);
  const [conn, setConn] = useState<'connecting' | 'connected' | 'origin' | 'device'>('connecting');
  const [showActive, setShowActive] = useState(false);
  const soundOnRef = useRef(false);
  const finaleStartedRef = useRef(false);
  const [ready, setReady] = useState(false);
  const [is3d, setIs3d] = useState(true);
  const [force2d, setForce2d] = useState(false);
  const [soundOn, setSoundOn] = useState(false);
  const [toast, setToast] = useState('');
  const [aim, setAim] = useState({ x: 0.5, y: 0.42, visible: false });
  const [charge, setCharge] = useState(0);
  const reducedMotion = useMemo(
    () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
    [],
  );

  // Target/phase authority: the backend when reachable. Until then a
  // fallback state (origin server time, then device time) keeps the real
  // remaining time on screen; backend state replaces it seamlessly.
  const [nowMs, setNowMs] = useState(() => Date.now());
  const fallback = useMemo(
    () => fallbackShowState(Date.now(), resolveTarget(Date.now()).targetMs), [],
  );
  const effShow = show ?? fallback;
  const targetMs = effShow.targetAt;
  const newYear = shanghaiYear(targetMs);
  const target = { targetMs, newYear, oldYear: newYear - 1 };
  const state = countdownState(nowMs || targetMs, targetMs || nowMs);
  const phase = phaseAt(nowMs, effShow);
  const celebration = phase === 'fireworks' || phase === 'greeting' || phase === 'afterglow';
  const finalSeconds = Math.max(1, Math.min(15, Math.ceil((targetMs - nowMs) / 1000)));
  const lastSecondRef = useRef(-1);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(''), 3600);
  }, []);

  /* ---------- engine lifecycle ---------- */
  useEffect(() => {
    const host = canvasHostRef.current;
    if (!host) return;
    const canvas = document.createElement('canvas');
    canvas.className = 'stage-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    host.appendChild(canvas);
    if (!audioRef.current) audioRef.current = new FireworkAudio();
    const engine = createEngine(canvas, {
      reducedMotion,
      force2d,
      onLaunch: (size) => audioRef.current?.launch(size),
      onExplode: (size, pan) => audioRef.current?.explode(size, pan),
      onFatal: () => {
        if (!force2d) {
          showToast('图形环境已切换为兼容模式，倒计时与烟花仍可使用');
          setForce2d(true);
        }
      },
    });
    engineRef.current = engine;
    setIs3d(engine.is3d);
    const onResize = () => engine.resize();
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    const t = window.setTimeout(() => setReady(true), 450);
    // opening salvo so the first frame already feels alive
    const salvo = window.setTimeout(() => {
      engine.launchRandom(0.85);
      window.setTimeout(() => engine.launchRandom(0.65), 650);
    }, 700);
    return () => {
      window.clearTimeout(t);
      window.clearTimeout(salvo);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
      engine.dispose();
      canvas.remove();
      engineRef.current = null;
    };
  }, [force2d, reducedMotion, showToast]);

  /* ---------- time sync: backend > same-origin server > device ----------
   * The countdown must appear immediately on every network. Mobile /
   * in-app browsers often cannot reach *.workers.dev, so: anchor to the
   * device clock at once, calibrate against the backend when possible,
   * else against the same-origin Date header, and keep retrying the
   * backend in the background for a seamless correction. */
  useEffect(() => {
    const base = backendBaseUrl();
    const clock = new ServerClock();
    clock.anchor(Date.now()); // device time first: countdown runs now
    clockRef.current = clock;
    let closed = false;
    let ws: WebSocket | null = null;
    let pollTimer = 0;
    let pingTimer = 0;
    let retryTimer = 0;
    let wsTimer = 0;
    let lastSampleAt = 0;
    let pingSentPerf = 0;
    let backendOk = false;

    const applyState = (st: ShowState) => {
      showRef.current = st;
      setShow(st);
      if (typeof st.onlineCount === 'number') setOnlineCount(st.onlineCount);
      setConn('connected');
      backendOk = true;
    };
    const sample = async () => {
      if (!base) return false;
      lastSampleAt = Date.now();
      return clock.sample(base);
    };
    const refresh = async (): Promise<boolean> => {
      if (!base) return false;
      try {
        applyState(await fetchShowState(base));
        return true;
      } catch {
        return false;
      }
    };
    const originFallback = async () => {
      if (backendOk || closed) return;
      const ok = await sampleOriginDateHeader(clock, window.location.href);
      if (!backendOk && !closed) setConn(ok ? 'origin' : 'device');
    };
    const startPolling = () => {
      if (pollTimer) return;
      pollTimer = window.setInterval(() => void refresh(), 4000);
    };
    const stopPolling = () => {
      window.clearInterval(pollTimer);
      pollTimer = 0;
    };
    const connectWs = () => {
      if (closed || !base) return;
      try {
        ws = new WebSocket(wsUrl(base));
      } catch {
        startPolling();
        retryTimer = window.setTimeout(connectWs, 6000);
        return;
      }
      window.clearTimeout(wsTimer);
      wsTimer = window.setTimeout(() => {
        if (ws && ws.readyState !== WebSocket.OPEN) ws.close();
      }, 5000);
      ws.onopen = () => {
        window.clearTimeout(wsTimer);
        stopPolling();
        void sample();
        void refresh();
        window.clearInterval(pingTimer);
        pingTimer = window.setInterval(() => {
          if (ws?.readyState === WebSocket.OPEN) {
            pingSentPerf = performance.now();
            ws.send(JSON.stringify({ type: 'ping' }));
          }
        }, 16_000);
      };
      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as WsMessage;
          if (msg.type === 'sync' || msg.type === 'phase_changed') applyState(msg.state);
          else if (msg.type === 'presence') setOnlineCount(msg.onlineCount);
          else if (msg.type === 'pong') {
            const rtt = performance.now() - pingSentPerf;
            clock.anchor(msg.serverNow + rtt / 2);
            if (typeof msg.onlineCount === 'number') setOnlineCount(msg.onlineCount);
          }
        } catch { /* ignore malformed frames */ }
      };
      ws.onclose = () => {
        window.clearInterval(pingTimer);
        window.clearTimeout(wsTimer);
        if (closed) return;
        startPolling();
        retryTimer = window.setTimeout(connectWs, 6000);
      };
      ws.onerror = () => ws?.close();
    };

    void (async () => {
      const sampled = await sample();
      const got = await refresh();
      if (!got && !sampled) await originFallback();
      else if (!got && sampled) setConn('origin');
      connectWs();
      // Keep trying the backend until it answers (mobile networks recover,
      // users switch Wi-Fi, in-app browser restrictions lift...).
      const retry = window.setInterval(() => {
        if (closed || backendOk) { window.clearInterval(retry); return; }
        void (async () => {
          if (await refresh()) { await sample(); window.clearInterval(retry); }
        })();
      }, 6000);
    })();

    const recal = window.setInterval(() => {
      const remaining = (showRef.current?.targetAt ?? fallback.targetAt) - clock.now();
      const due = remaining < 70_000 ? 15_000 : 180_000;
      if (backendOk && Date.now() - lastSampleAt >= due) void sample();
    }, 5000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        if (backendOk) { void sample(); void refresh(); }
        else void refresh().then((ok) => { if (!ok) void originFallback(); });
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);

    let raf = 0;
    let lastShownSecond = -1;
    const tick = () => {
      const now = clock.now();
      const remaining = (showRef.current?.targetAt ?? fallback.targetAt) - now;
      const sec = Math.floor(now / 1000);
      if (remaining < 25_000 || sec !== lastShownSecond) {
        lastShownSecond = sec;
        setNowMs(now);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    return () => {
      closed = true;
      cancelAnimationFrame(raf);
      window.clearInterval(recal);
      window.clearInterval(pingTimer);
      window.clearTimeout(retryTimer);
      window.clearTimeout(wsTimer);
      stopPolling();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
      ws?.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- phase choreography (backend phases) ---------- */
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const show = effShow;
    if (phase === 'fireworks' || phase === 'greeting') {
      if (finaleStartedRef.current) return;
      finaleStartedRef.current = true;
      const offset = Math.max(0, (nowMs - show.targetAt) / 1000);
      setShowActive(true);
      engine.startFinale(offset);
      if (offset < 2) {
        audioRef.current?.impact();
        // Greeting at T+0.8s: typewriter chars; optional speech when sound on.
        [0, 1, 2, 3].forEach((i) => {
          window.setTimeout(() => audioRef.current?.chime(i), 850 + i * 480);
        });
        if (soundOnRef.current && 'speechSynthesis' in window) {
          window.setTimeout(() => {
            try {
              const utter = new SpeechSynthesisUtterance('新年快乐');
              utter.lang = 'zh-CN';
              utter.rate = 0.92;
              window.speechSynthesis.speak(utter);
            } catch { /* chime already played as fallback */ }
          }, 900);
        }
      }
      window.setTimeout(() => setShowActive(false), Math.max(0, 40_000 - offset * 1000));
      return;
    }
    if (phase === 'afterglow') {
      engine.setAmbient('celebration');
      return;
    }
    if (phase === 'final_countdown') {
      engine.setAmbient('final-ten');
      const sec = finalSeconds;
      if (sec === 3) {
        engine.prewarm();
        document.fonts?.load('600 80px "Noto Serif SC"').catch(() => undefined);
      }
      if (sec !== lastSecondRef.current && sec >= 1 && sec <= 15) {
        lastSecondRef.current = sec;
        audioRef.current?.tick(sec === 1);
        if (!reducedMotion) engine.launchRandom(0.42 + (15 - sec) * 0.035);
      }
      return;
    }
    engine.setAmbient('sparse');
  }, [phase, effShow, nowMs, finalSeconds, reducedMotion, ready]);

  /* ---------- 3D digits text ---------- */
  const digitMain = celebration
    ? String(target.newYear)
    : `${pad(state.days)} : ${pad(state.hours)} : ${pad(state.minutes)} : ${pad(state.seconds)}`;
  useEffect(() => {
    engineRef.current?.setCountdownText(
      digitMain,
      celebration ? 'HAPPY NEW YEAR' : '天 · 时 · 分 · 秒（北京时间）',
    );
  }, [digitMain, celebration, ready, is3d]);

  /* ---------- pointer / touch / keyboard ---------- */
  const pointersRef = useRef(new Map<number, { x: number; y: number; t: number }>());
  const pressRef = useRef<{ x: number; y: number; t: number; moved: boolean; charging: boolean } | null>(null);
  const chargeRafRef = useRef(0);
  const pinchRef = useRef<number | null>(null);

  const stopChargeLoop = useCallback(() => {
    cancelAnimationFrame(chargeRafRef.current);
    setCharge(0);
  }, []);

  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('button')) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now() });
    if (pointersRef.current.size === 2) {
      const pts = [...pointersRef.current.values()];
      pinchRef.current = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      pressRef.current = null;
      stopChargeLoop();
      return;
    }
    pressRef.current = { x: nx, y: ny, t: performance.now(), moved: false, charging: false };
    setAim({ x: nx, y: ny, visible: true });
    engineRef.current?.setAim(nx, ny);
    const started = performance.now();
    const loop = () => {
      const held = performance.now() - started;
      if (held > 300 && pressRef.current) {
        pressRef.current.charging = true;
        setCharge(Math.min(1, (held - 300) / 1500));
      }
      chargeRafRef.current = requestAnimationFrame(loop);
    };
    chargeRafRef.current = requestAnimationFrame(loop);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;
    if (pointersRef.current.has(e.pointerId)) {
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now() });
    }
    if (pointersRef.current.size === 2 && pinchRef.current) {
      const pts = [...pointersRef.current.values()];
      const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      engineRef.current?.setZoom((pinchRef.current - d) * 0.02);
      pinchRef.current = d;
      return;
    }
    setAim({ x: nx, y: ny, visible: true });
    engineRef.current?.setAim(nx, ny);
    const press = pressRef.current;
    if (press && Math.hypot(nx - press.x, ny - press.y) > 0.035) press.moved = true;
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;
    const start = pointersRef.current.get(e.pointerId);
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
    const press = pressRef.current;
    pressRef.current = null;
    const heldCharge = charge;
    stopChargeLoop();
    if (!press || !start) return;
    const dt = performance.now() - start.t;
    const dyPx = e.clientY - start.y;
    if (dyPx < -70 && dt < 450) {
      engineRef.current?.launchAt(nx, Math.max(0.12, ny - 0.18), 0.45); // fast swipe up
    } else if (press.charging) {
      engineRef.current?.launchAt(nx, ny, 0.25 + heldCharge * 1.1);
    } else if (!press.moved && dt < 400) {
      engineRef.current?.burstAt(nx, ny, 0.15);
    }
  };

  const toggleSound = useCallback(async () => {
    if (!audioRef.current) audioRef.current = new FireworkAudio();
    if (soundOn) {
      audioRef.current.disable();
      setSoundOn(false);
      soundOnRef.current = false;
    } else {
      const ok = await audioRef.current.enable();
      setSoundOn(ok);
      soundOnRef.current = ok;
      if (!ok) showToast('当前浏览器无法开启声音，已保持静音');
    }
  }, [soundOn, showToast]);

  const share = useCallback(async () => {
    const url = window.location.href;
    const data = {
      title: `${target.oldYear} 跨年 · 迎新`,
      text: `距离 ${target.newYear} 年还剩一点时间，一起来迎新。`,
      url,
    };
    try {
      if (navigator.share) {
        await navigator.share(data);
        return;
      }
      throw new Error('no-share');
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      try {
        await navigator.clipboard.writeText(url);
        showToast('链接已复制，去分享给想一起跨年的人吧');
      } catch {
        showToast(url);
      }
    }
  }, [showToast, target.newYear, target.oldYear]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (e.code === 'Space') {
        e.preventDefault();
        engineRef.current?.launchRandom(0.8);
      } else if (e.key === 'm' || e.key === 'M') {
        void toggleSound();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleSound]);

  const srCountdown = celebration
    ? `${target.newYear} 新年快乐`
    : `距离 ${target.newYear} 年 1 月 1 日零点（北京时间）还剩 ${state.days} 天 ${state.hours} 小时 ${state.minutes} 分 ${state.seconds} 秒`;
  const revealInstant = nowMs > effShow.greetingRevealAt + 3000;

  return (
    <main
      className="stage"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onWheel={(e) => engineRef.current?.setZoom(e.deltaY * 0.006)}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div ref={canvasHostRef} className="canvas-host" />

      <div className={`loader ${ready ? 'loader--done' : ''}`} aria-hidden={ready}>
        <div className="loader-mark">{target.oldYear} · 迎新</div>
        <div className="loader-line"><span /></div>
      </div>

      <header className="topbar">
        <div className="brand">
          {target.oldYear} NEW YEAR&apos;S EVE · {target.oldYear} 跨年
        </div>
        <nav className={`controls ${showActive ? 'controls--dim' : ''}`} aria-label="页面控制">
          <button type="button" onClick={() => void toggleSound()} aria-pressed={soundOn} aria-label={soundOn ? '关闭声音' : '开启声音'}>
            {soundOn ? '声音 开' : '声音 关'}
          </button>
          <button type="button" onClick={() => void share()} aria-label="分享这个页面">
            分享
          </button>
        </nav>
      </header>

      <section className="hero" aria-label="跨年倒计时">
        {phase === 'greeting' || phase === 'afterglow' ? (
          <>
            <h1 className="title title--celebration" aria-label={`${target.newYear} 新年快乐`}>
              {'新年快乐'.split('').map((ch, i) => (
                <span
                  key={i}
                  className={`reveal-char ${revealInstant ? 'reveal-char--instant' : ''}`}
                  style={{ animationDelay: `${i * 0.48}s` }}
                  aria-hidden="true"
                >
                  {ch}
                </span>
              ))}
              {!revealInstant && <span className="type-cursor" aria-hidden="true" />}
            </h1>
            <p className={`subtitle subtitle--finale ${revealInstant ? 'subtitle--instant' : ''}`}>
              {target.newYear} · HAPPY NEW YEAR
            </p>
          </>
        ) : phase === 'fireworks' ? null : (
          <>
            <h1 className="title">迎新</h1>
            <p className="subtitle">THE LAST NIGHT OF {target.oldYear}</p>
            <p className="count-prefix">距离 {target.newYear} 年还剩</p>
          </>
        )}
        {!is3d && !celebration && (
          <div className="dom-digits" aria-hidden="true">
            {pad(state.days)} : {pad(state.hours)} : {pad(state.minutes)} : {pad(state.seconds)}
            <span>天 · 时 · 分 · 秒（北京时间）</span>
          </div>
        )}
        <p className="sr-only" role="timer" aria-label={srCountdown}>{srCountdown}</p>
      </section>

      {phase === 'final_countdown' && (
        <div className="final-ten" aria-hidden="true" key={finalSeconds}>
          {finalSeconds}
        </div>
      )}

      <div
        className={`reticle ${aim.visible ? 'reticle--visible' : ''}`}
        style={{
          left: `${aim.x * 100}%`,
          top: `${aim.y * 100}%`,
          background: `conic-gradient(rgba(214,179,106,0.9) ${charge * 360}deg, rgba(245,235,221,0.14) 0deg)`,
        }}
        aria-hidden="true"
      >
        <span />
      </div>

      <footer className="footer">
        <p className={`hint ${showActive ? 'hint--dim' : ''}`}>
          {showActive ? '新年快乐' : '点击或轻触夜空放烟花 · 按住蓄力，松开绽放更大的礼花'}
        </p>
        <p className="fineprint">
          北京时间 · Asia/Shanghai · {conn === 'connected' ? '已与服务器同步' : conn === 'origin' ? '已与站点服务器校时' : conn === 'device' ? '设备时间 · 后台重试同步' : '同步中'}
          {onlineCount > 0 && <> · 此刻 {onlineCount} 人与你一起跨年</>}
          <span aria-hidden="true"> · </span>
          光敏提示：烟花含闪烁光效，如感不适请减少动态效果或离开页面
        </p>
      </footer>

      {toast && <div className="toast" role="status">{toast}</div>}
    </main>
  );
}
