import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { countdownState, shanghaiYear } from './lib/time';
import {
  ServerClock, backendBaseUrl, fetchShowState, phaseAt, wsUrl,
  type ShowState, type WsMessage,
} from './lib/backend';
import { GestureMachine, type Landmark } from './lib/gesture';
import { FireworkAudio } from './lib/audio';
import { createEngine, type EngineHandle } from './three/engine';

const pad = (n: number) => String(n).padStart(2, '0');
const BASE = import.meta.env.BASE_URL || './';

type GestureStatus = 'off' | 'card' | 'loading' | 'on' | 'error';

export default function App() {
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<EngineHandle | null>(null);
  const audioRef = useRef<FireworkAudio | null>(null);
  const clockRef = useRef<ServerClock | null>(null);
  const [show, setShow] = useState<ShowState | null>(null);
  const showRef = useRef<ShowState | null>(null);
  const [onlineCount, setOnlineCount] = useState(0);
  const [conn, setConn] = useState<'connecting' | 'connected' | 'error'>('connecting');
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
  const [gestureStatus, setGestureStatus] = useState<GestureStatus>('off');
  const [gestureMsg, setGestureMsg] = useState('');
  const [previewHidden, setPreviewHidden] = useState(false);
  const [gestureCharge, setGestureCharge] = useState<number | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const gestureCleanupRef = useRef<(() => void) | null>(null);
  const reducedMotion = useMemo(
    () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
    [],
  );

  // Target/phase authority: the backend. Nothing here computes midnight.
  const [nowMs, setNowMs] = useState(0);
  const targetMs = show?.targetAt ?? 0;
  const newYear = show ? shanghaiYear(targetMs) : 2027;
  const target = { targetMs, newYear, oldYear: newYear - 1 };
  const state = countdownState(nowMs || targetMs, targetMs || nowMs);
  const phase = show ? phaseAt(nowMs || show.serverNow, show) : 'waiting';
  const connecting = !show;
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

  /* ---------- backend connection + server-clock calibration ---------- */
  useEffect(() => {
    const base = backendBaseUrl();
    const clock = new ServerClock();
    clockRef.current = clock;
    if (!base) {
      setConn('error');
      return;
    }
    let closed = false;
    let ws: WebSocket | null = null;
    let pollTimer = 0;
    let pingTimer = 0;
    let retryTimer = 0;
    let lastSampleAt = 0;
    let pingSentPerf = 0;

    const applyState = (st: ShowState) => {
      showRef.current = st;
      setShow(st);
      if (typeof st.onlineCount === 'number') setOnlineCount(st.onlineCount);
      setConn('connected');
      if (!clock.calibrated) clock.anchor(st.serverNow);
    };
    const sample = async () => {
      lastSampleAt = Date.now();
      await clock.sample(base);
    };
    const refresh = async () => {
      try {
        applyState(await fetchShowState(base));
      } catch {
        if (!showRef.current) setConn('error');
      }
    };
    const startPolling = () => {
      if (pollTimer) return;
      pollTimer = window.setInterval(() => void refresh(), 1000);
    };
    const stopPolling = () => {
      window.clearInterval(pollTimer);
      pollTimer = 0;
    };
    const connectWs = () => {
      if (closed) return;
      try {
        ws = new WebSocket(wsUrl(base));
      } catch {
        startPolling();
        retryTimer = window.setTimeout(connectWs, 4000);
        return;
      }
      ws.onopen = () => {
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
        if (closed) return;
        startPolling(); // degrade to 1s polling, keep retrying WS
        retryTimer = window.setTimeout(connectWs, 4000);
      };
      ws.onerror = () => ws?.close();
    };

    void (async () => {
      await sample();
      await refresh();
      if (!showRef.current && !closed) {
        retryTimer = window.setTimeout(() => void refresh(), 3000);
      }
      connectWs();
    })();

    // Recalibration: every 15s in the last minute, every 3min otherwise,
    // plus on visibility return / network recovery / WS reconnect (above).
    const recal = window.setInterval(() => {
      const remaining = (showRef.current?.targetAt ?? Infinity) - clock.now();
      const due = remaining < 70_000 ? 15_000 : 180_000;
      if (Date.now() - lastSampleAt >= due) void sample();
    }, 5000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void sample();
        void refresh();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);

    // Per-frame comparison against calibrated server time near T-0.
    let raf = 0;
    let lastShownSecond = -1;
    const tick = () => {
      if (clock.calibrated) {
        const now = clock.now();
        const remaining = (showRef.current?.targetAt ?? Infinity) - now;
        const sec = Math.floor(now / 1000);
        if (remaining < 25_000 || sec !== lastShownSecond) {
          lastShownSecond = sec;
          setNowMs(now);
        }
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
      stopPolling();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
      ws?.close();
    };
  }, []);

  /* ---------- phase choreography (backend phases) ---------- */
  useEffect(() => {
    const engine = engineRef.current;
    if (!show || !engine) return;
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
  }, [phase, show, nowMs, finalSeconds, reducedMotion, ready]);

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
    if ((e.target as HTMLElement).closest('button, .gesture-card, .gesture-preview')) return;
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
      title: `${target.oldYear} 跨年 · 与光同新`,
      text: `距离 ${target.newYear}，还有一点光。`,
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
      } else if (e.key === 'g' || e.key === 'G') {
        setGestureStatus((s) => (s === 'off' ? 'card' : s));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleSound]);

  /* ---------- camera gestures (lazy, local-only) ---------- */
  const stopGesture = useCallback(() => {
    gestureCleanupRef.current?.();
    gestureCleanupRef.current = null;
    setGestureStatus('off');
    setGestureCharge(null);
    setGestureMsg('');
  }, []);

  const startGesture = useCallback(async () => {
    setGestureStatus('loading');
    setGestureMsg('正在加载本地手势模型…');
    let stream: MediaStream | null = null;
    let raf = 0;
    let stopped = false;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('unsupported');
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      const video = videoRef.current;
      if (!video) throw new Error('no-video');
      video.srcObject = stream;
      video.playsInline = true;
      video.muted = true;
      await video.play();

      const vision = await import('@mediapipe/tasks-vision');
      const fileset = await vision.FilesetResolver.forVisionTasks(`${BASE}mediapipe/wasm`);
      const make = (delegate: 'GPU' | 'CPU') =>
        vision.HandLandmarker.createFromOptions(fileset, {
          baseOptions: {
            modelAssetPath: `${BASE}mediapipe/models/hand_landmarker.task`,
            delegate,
          },
          runningMode: 'VIDEO',
          numHands: 1,
          minHandDetectionConfidence: 0.55,
          minTrackingConfidence: 0.55,
        });
      let landmarker;
      try {
        landmarker = await make('GPU');
      } catch {
        landmarker = await make('CPU');
      }

      const machine = new GestureMachine();
      let lastTs = -1;
      let lastRun = 0;
      const videoWithRvfc = video as HTMLVideoElement & {
        requestVideoFrameCallback?: (cb: () => void) => number;
      };
      const step = () => {
        if (stopped) return;
        const now = performance.now();
        if (now - lastRun >= 42 && video.readyState >= 2 && now !== lastTs) {
          lastRun = now;
          lastTs = now;
          try {
            const result = landmarker.detectForVideo(video, now);
            const landmarks = (result.landmarks?.[0] ?? null) as Landmark[] | null;
            const events = machine.update(landmarks, now);
            for (const ev of events) {
              if (ev.type === 'aim') {
                setAim({ x: ev.x, y: ev.y, visible: true });
                engineRef.current?.setAim(ev.x, ev.y);
              } else if (ev.type === 'charging') {
                setGestureCharge(ev.progress);
                setCharge(ev.progress);
              } else if (ev.type === 'release-charged') {
                engineRef.current?.launchAt(ev.x, ev.y, 0.3 + ev.charge * 1.2);
                setGestureCharge(null);
                setCharge(0);
              } else if (ev.type === 'wave-launch') {
                engineRef.current?.launchAt(ev.x, ev.y, 0.35);
              } else if (ev.type === 'charge-cancelled' || ev.type === 'lost') {
                setGestureCharge(null);
                setCharge(0);
              }
            }
            setGestureMsg(landmarks ? '已识别手部 · 握拳蓄力，张掌释放' : '将手放入画面中');
          } catch {
            /* single-frame inference errors are non-fatal */
          }
        }
        if (videoWithRvfc.requestVideoFrameCallback) {
          videoWithRvfc.requestVideoFrameCallback(step);
        } else {
          raf = requestAnimationFrame(step);
        }
      };
      step();

      const onHide = () => {
        if (document.visibilityState === 'hidden') stopGesture();
      };
      document.addEventListener('visibilitychange', onHide);

      gestureCleanupRef.current = () => {
        stopped = true;
        cancelAnimationFrame(raf);
        document.removeEventListener('visibilitychange', onHide);
        try { landmarker.close(); } catch { /* noop */ }
        stream?.getTracks().forEach((track) => track.stop());
        if (videoRef.current) videoRef.current.srcObject = null;
      };
      setGestureStatus('on');
      setGestureMsg('将手放入画面中');
    } catch (err) {
      stopped = true;
      stream?.getTracks().forEach((track) => track.stop());
      const name = (err as Error).name;
      setGestureStatus('error');
      setGestureMsg(
        name === 'NotAllowedError' || name === 'SecurityError'
          ? '摄像头权限未开启。没关系，轻触或点击夜空一样可以放烟花。'
          : '手势模式暂时不可用，已为你保留鼠标与触摸操作。',
      );
    }
  }, [stopGesture]);

  useEffect(() => () => gestureCleanupRef.current?.(), []);

  const srCountdown = celebration
    ? `${target.newYear} 新年快乐`
    : connecting
      ? '正在连接北京时间服务'
      : `距离 ${target.newYear} 年 1 月 1 日零点（北京时间）还有 ${state.days} 天 ${state.hours} 小时 ${state.minutes} 分 ${state.seconds} 秒`;
  const revealInstant = !!show && nowMs > show.greetingRevealAt + 3000;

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
        <div className="loader-mark">{target.oldYear} · 与光同新</div>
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
          <button
            type="button"
            aria-pressed={gestureStatus === 'on'}
            aria-label="摄像头手势"
            onClick={() => (gestureStatus === 'on' || gestureStatus === 'loading' ? stopGesture() : setGestureStatus('card'))}
          >
            手势
          </button>
          <button type="button" onClick={() => void share()} aria-label="分享这个页面">
            分享
          </button>
        </nav>
      </header>

      <section className="hero" aria-label="跨年倒计时">
        {connecting ? (
          <>
            <h1 className="title title--aligning">
              {conn === 'error' ? '暂时连不上北京时间服务' : '正在连接北京时间服务'}
            </h1>
            <p className="subtitle">
              {conn === 'error' ? '正在自动重试，请检查网络' : 'CONNECTING TO BEIJING TIME'}
            </p>
          </>
        ) : phase === 'greeting' || phase === 'afterglow' ? (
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
            <h1 className="title">与光同新</h1>
            <p className="subtitle">THE LAST NIGHT OF {target.oldYear}</p>
            <p className="count-prefix">距离 {target.newYear}，还有</p>
          </>
        )}
        {!is3d && !celebration && !connecting && (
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
          {showActive ? '新年快乐' : '轻触夜空，点亮第一束烟花；开启手势，让烟花回应你'}
        </p>
        <p className="fineprint">
          北京时间 · Asia/Shanghai · {conn === 'connected' ? '已与服务器同步' : conn === 'connecting' ? '同步中' : '连接重试中'}
          {onlineCount > 0 && <> · 此刻 {onlineCount} 人与你一起跨年</>}
          <span aria-hidden="true"> · </span>
          光敏提示：烟花含闪烁光效，如感不适请减少动态效果或离开页面
        </p>
      </footer>

      {gestureStatus === 'card' && (
        <div className="gesture-card" role="dialog" aria-modal="false" aria-label="手势玩法说明">
          <h2>用手势点亮夜空</h2>
          <ul>
            <li>移动手掌，柔光准星会跟随你</li>
            <li>握拳保持，蓄力；张开手掌，释放大礼花</li>
            <li>未蓄力时快速挥手，发射一枚烟花</li>
          </ul>
          <p className="privacy">画面只在本机浏览器处理，不上传、不录制。</p>
          <div className="gesture-actions">
            <button type="button" className="primary" onClick={() => void startGesture()}>开启摄像头</button>
            <button type="button" onClick={() => setGestureStatus('off')}>暂不开启</button>
          </div>
        </div>
      )}

      {(gestureStatus === 'on' || gestureStatus === 'loading' || gestureStatus === 'error') && (
        <div className="gesture-preview">
          <video
            ref={videoRef}
            className={previewHidden ? 'video-hidden' : ''}
            playsInline
            muted
            autoPlay
            aria-label="摄像头手势预览（仅本机显示）"
          />
          <div className="gesture-status" role="status">
            {gestureMsg}
            {gestureCharge !== null && <> · 蓄力中 {Math.round(gestureCharge * 100)}%</>}
          </div>
          <div className="gesture-preview-actions">
            <button type="button" onClick={() => setPreviewHidden((v) => !v)}>
              {previewHidden ? '显示预览' : '隐藏预览'}
            </button>
            <button type="button" onClick={stopGesture}>关闭手势</button>
          </div>
        </div>
      )}
      {/* keep a video element mounted for the stream even before preview shows */}
      {gestureStatus !== 'on' && gestureStatus !== 'loading' && gestureStatus !== 'error' && (
        <video ref={videoRef} className="video-hidden" playsInline muted autoPlay aria-hidden="true" />
      )}

      {toast && <div className="toast" role="status">{toast}</div>}
    </main>
  );
}
