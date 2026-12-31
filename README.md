# 2026 跨年 · 与光同新

沉浸式 3D 跨年倒计时：真实前端 + 真实后端 + 实时同步。北京时间
**2027-01-01 00:00:00（Asia/Shanghai）** 零点，全端同步进入 38 秒导演编排
烟花秀，T+0.8 秒逐字显现「新年快乐」。

- 前端（GitHub Pages）：https://globalvertical.github.io/new-year-2026/
- 仓库：https://github.com/globalvertical/new-year-2026
- 后端（Cloudflare Worker + Durable Object）：**待部署**，由 CI 在
  Cloudflare Secrets 配置后自动部署，URL 形如
  `https://new-year-2026-backend.<子域>.workers.dev`，部署后以 CI 输出为准。
  在后端部署完成前，生产前端不会用占位地址冒充完成（CI 会明确失败）。

## 架构

```
浏览器 ──HTTPS/WSS──> Cloudflare Worker + Durable Object (backend/)
  │                     服务器时钟为唯一权威：状态机、阶段广播、在线人数
  └──GitHub Pages 静态前端（Vite + React + TS + Three.js）
                        3D 烟花 / 手势 / Web Audio 合成声音
```

后端状态机（`backend/src/show-state.ts`，0 人在线也照常演进，连接即得当前状态）：

| 阶段 | 时间 | 表现 |
| --- | --- | --- |
| `waiting` | < 23:59:45 | 正常倒计时 + 克制氛围烟花 |
| `final_countdown` | 23:59:45 ≤ t < T0 | 15→1 秒级大字，每秒小烟花/光脉冲 |
| `fireworks` | T0 ≤ t < T0+0.8s | 开场齐射满屏绽放（含水面倒影） |
| `greeting` | T0+0.8s ≤ t < T0+38s | 逐字「新年快乐」+ 30–40s 编排大秀 |
| `afterglow` | 大秀结束 | 保留四字 + 稀疏烟花 + 交互恢复 |

零点后 24 小时内打开直接进入庆祝/大秀进度（不重头播放）；超过 24 小时后端
自动顺延到下一年 1 月 1 日 00:00（北京时间）并回到 `waiting`。前端不自行
计算或覆盖零点。

### 接口契约

| 接口 | 说明 |
| --- | --- |
| `GET /api/health` | `{ ok, serverNow, targetAt, phase }` |
| `GET /api/time` | 最小响应 `{ serverNow }`，`no-store`，供 RTT 校时采样 |
| `GET /api/show/state` | `{ serverNow, targetAt, finalCountdownSeconds, phase, phaseStartedAt, nextPhaseAt, greetingRevealAt, finaleEndAt, cueSheetVersion, onlineCount }` |
| `WS /ws` | 连接立即 `sync` 快照；阶段切换 `phase_changed` 广播；`presence` 匿名在线人数；`ping`→`pong` 心跳（客户端 16s） |

CORS / WS Origin 仅允许 `https://globalvertical.github.io` 与本地开发域名；
接口与连接限流；不信任客户端时间/阶段；测试时钟注入
（`x-test-now` 头）仅在非生产环境或携带 `TEST_CLOCK_KEY` 密钥时生效，
生产无公开改时接口。

### 前端同步

启动先向后端取状态并用 `/api/time` 多次采样（最小 RTT 估偏移），之后以
`performance.now()` 单调推进校准后的服务器时间，每帧与 `targetAt` 比较判定
零点（不只靠 `setTimeout`）。连接时、最后 1 分钟每 15 秒、页面恢复可见、
网络恢复、WS 重连后复校。WS 不可用时降级为每秒轮询 `/api/show/state` 并
持续重连。首次连接失败显示「正在连接北京时间服务/自动重试」，**绝不静默
退回本地时钟决定零点**。演出中途打开/重连会接入当前阶段进度。

> 说明：早期方案曾用外部时间接口校时，现已移除——后端服务器时钟是唯一
> 权威，避免多源不一致。

## 功能

- **3D 烟花**（Three.js 原生粒子，对象池 + BufferGeometry + Shader 合批）：
  14 种弹型（牡丹、花芯牡丹、菊花、垂柳、棕榈、倾斜圆环、十字裂变、锦冠、
  频闪噼啪、多段二次爆裂、双层芯、金色瀑布、地面喷花、彗星、扇形齐射），
  真实物理（升空尾焰、重力/阻力/风/湍流、白热→金属盐色→橙红余烬、末期
  闪烁复燃），速度拉伸尾迹，起爆光照亮烟尘，波纹扰动水面倒影，克制
  Bloom + ACES 色调 + 胶片颗粒 + 暗角。High/Medium/Low 自适应画质
  （活跃粒子约 42k/16k/5.5k），WebGL 不可用或上下文丢失时降级 2D Canvas
  密集烟花 + DOM 倒计时。
- **终章编排**（`src/three/show.ts` 时间轴数据 + 单测）：桌面 7 炮位 +
  2 前景低位、竖屏 7 炮位，远/中/近三层景深；0–2.5s 开场齐射、2.5–10s
  成对弹型、10–18s 垂柳锦冠幕帘 + 金色瀑布、18–26s 加速加密、26–33s
  全炮位终极齐射、33–40s 余韵。T-3 预热 Shader/纹理/粒子池。
- **手势**（MediaPipe Hand Landmarker，本地识别）：点击「手势」先看说明卡，
  再由用户开启摄像头（绝不自动申请）。掌心跟随准星、握拳 0.3s 蓄力至
  1.8s、张掌释放、快速挥手发射、离画取消；镜像小窗可隐藏；关闭/隐藏页面
  立即停轨道。画面只在本机处理，不上传、不录制。
- **声音**（默认静音，用户手势后开启）：Web Audio 实时合成升空啸音、不同
  距离低频爆炸、噼啪尾音、空间回声、最后 15 秒 tick、逐字清亮音与可选
  `speechSynthesis` 语音祝福（失败以钟声兜底），压缩限幅防爆音。无音频素材。
- **跨平台**：iOS Safari 16.4+ / Android Chrome 110+ / 桌面主流浏览器；
  `100dvh/svh` + 安全区、44px 触控、无横滚、`prefers-reduced-motion`、
  光敏提示、键盘（空格/G/M）、读屏文本倒计时、匿名在线人数
  「此刻 N 人与你一起跨年」。

## 操作方式

| 输入 | 操作 |
| --- | --- |
| 鼠标 | 移动视差/瞄准；单击绽放；按住蓄力松开大礼花；拖拽微移镜头；滚轮推拉 |
| 触摸 | 轻触绽放；按住蓄力；快速上滑发射；双指捏合调整景深 |
| 手势 | 掌心移动瞄准；握拳蓄力；张掌释放；快速挥手发射 |
| 键盘 | 空格随机发射；G 手势说明；M 静音开关；Tab 操作全部按钮 |

## 本地运行

```bash
# 后端（终端 1）
npm ci --prefix backend
npm run dev --prefix backend        # http://localhost:8787

# 前端（终端 2）
npm ci
npm run dev                          # http://localhost:5173
                                     # dev 默认后端 http://localhost:8787
```

生产构建（必须注入真实后端地址）：

```bash
VITE_BACKEND_URL=https://new-year-2026-backend.<子域>.workers.dev npm run build
npm run preview
npm test                             # 前端 + 后端全部单测
```

### 环境变量

| 变量 | 位置 | 说明 |
| --- | --- | --- |
| `VITE_BACKEND_URL` | 前端构建 | 后端 HTTPS 地址（CI 自动注入部署输出）；本地 dev 缺省 `http://localhost:8787` |
| `SHOW_TARGET_AT` | 后端 vars | 默认 `2027-01-01T00:00:00+08:00` |
| `FINAL_COUNTDOWN_SECONDS` | 后端 vars | 默认 `15` |
| `GREETING_DELAY_MS` | 后端 vars | 默认 `800` |
| `FINALE_DURATION_MS` | 后端 vars | 默认 `38000` |
| `CUE_SHEET_VERSION` | 后端 vars | 编排版本标识 |
| `ALLOWED_ORIGINS` | 后端 vars | CORS/WS Origin 白名单 |
| `ENVIRONMENT` | 后端 vars | `production` 时禁用测试时钟注入 |

**修改倒计时目标**：改后端 `backend/wrangler.toml` 的 `SHOW_TARGET_AT`
（或 Cloudflare 控制台 vars），重新部署后端即可；前端无需改动。

### Secrets 清单（绝不入库/入 bundle）

| Secret | 用途 | 设置位置 |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | CI 部署 Worker | GitHub 仓库 Secrets |
| `CLOUDFLARE_ACCOUNT_ID` | CI 部署 Worker | GitHub 仓库 Secrets |
| `TEST_CLOCK_KEY`（可选） | 受保护测试时钟 | `wrangler secret put` |

创建步骤（用户本人操作，密钥不经过聊天）：Cloudflare 控制台 → My Profile →
API Tokens → Create Token → 使用 **Edit Cloudflare Workers** 模板 → 复制
Token；在 GitHub 仓库 Settings → Secrets and variables → Actions 中新增
`CLOUDFLARE_API_TOKEN` 与 `CLOUDFLARE_ACCOUNT_ID`（Account ID 见
Cloudflare 控制台右侧栏）。配置后推送 `main`，CI 依次：测试 → wrangler
部署后端（workers.dev + DO migrations）→ 解析后端 URL → 健康检查
`/api/health` 与 `/api/show/state` → 以该 URL 构建前端 → 部署 Pages。
Secrets 缺失时 backend job 明确失败并提示，**不会假绿，也不会用占位 URL
构建生产前端**。

> 当前阻塞：Cloudflare 连接器 OAuth 未授予 workers-scripts.edit 权限，
> 无法直接部署；生产部署走上述 GitHub Secrets 路径，待用户填入 Secrets 后
> 由 CI 完成。在此之前后端仅本地验证，未声称已上线。

## 资产 vendoring（为什么二进制不入库）

仓库通过仅支持 UTF-8 文本的快照通道推送，二进制文件（WASM、模型、WOFF2、
PNG）会被整批拒绝。因此这些资产**不提交到仓库**，而是在构建时由
`scripts/vendor-assets.mjs`（`prebuild`/`predev` 自动运行）生成到 `public/`
（已 gitignore），运行时只从本站子路径加载，绝不依赖 CDN：

- MediaPipe WASM：从锁定版本 npm 依赖 `@mediapipe/tasks-vision@1.5.0` 复制；
- `hand_landmarker.task`：从 MediaPipe 官方模型存储下载，SHA-256 固定校验
  `fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1`；
- Noto Serif SC 子集 WOFF2：从锁定 `@fontsource/noto-serif-sc@6.0.1` 按源码
  实际用到的字符提取 unicode-range 切片，生成 `fonts.css`；
- `og.png` / `apple-touch-icon.png`：纯 JS 程序化绘制 + PNG 编码生成
  （OG 约 99KB < 300KB）；`favicon.svg` 为文本直接入库。

全部入库文件为 UTF-8 文本（含 `package-lock.json`），总量 < 12 MiB。

## 许可

- Noto Serif SC：SIL Open Font License 1.1（见 `licenses/NotoSerifSC-OFL.txt`）；
- MediaPipe Tasks Vision 与 hand_landmarker 模型：Apache License 2.0
  （见 `licenses/MediaPipe-Apache-2.0.txt`）；
- Three.js / React / Vite 等：各自 MIT 许可；
- 其余视觉（星空、城市、水面、OG 图）均为程序化生成，无第三方素材。

## 隐私

无跟踪脚本、广告或第三方统计。手势画面只在本机浏览器处理，不上传、不
录制。后端仅统计匿名在线人数（连接数），不存个人信息、无聊天功能。
前端只向自有后端请求时间/状态并保持 WebSocket；本地仅保存音量/画质等
偏好（如有）。

## 测试与已知限制

已验证（本地/模拟环境，如实记录，非真机）：

- 单元测试：后端状态机（T-15/T-14/T-1/T0/T+0.8/T+3/T+40、24h 顺延）、
  CORS/Origin/限流/测试时钟守卫、前端阶段推导与校时采样、终章时间轴
  波次与炮位、手势纯函数（合成关键点）、倒计时四状态与时区不变性；
- 后端本地真实运行：`wrangler dev`（miniflare）启动，`/api/health`、
  `/api/time`、`/api/show/state`、测试时钟各阶段、坏 Origin 403 均实测；
  双客户端 WebSocket sync/presence/ping 实测，在线人数增减正确，
  本地双客户端偏移估计差约 1ms（本地模拟，非生产实测）；
- 前端构建 + 子路径静态冒烟：首页与 JS/CSS/字体/模型/WASM/OG 均 200；
  headless Chromium（SwiftShader 软件渲染）截图检查 390×844、844×390、
  1440×900、1920×1080 布局与终章模拟（本地后端把目标设为近未来）；
- 首屏 JS gzip 约 230KB（不含懒加载手势包约 51KB gzip）。

未验证 / 限制：

- **无真机实测**：iPhone/Android 真机帧率、摄像头手势、iOS Safari 行为
  均未在真实设备验证；手势仅以合成关键点单测 + 无摄像头降级路径验证；
- 生产后端尚未部署（见上方阻塞），生产同步误差、workers.dev 健康检查
  待 Secrets 配置后由 CI 验证；
- SwiftShader 截图不能代表真实 GPU 帧率；3 分钟连续燃放的内存/帧率仅在
  模拟环境观察，未做真机长测；
- 语音祝福依赖设备 `speechSynthesis` 中文语音可用性，失败时以钟声兜底。
