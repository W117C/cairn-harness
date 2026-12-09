# Codex 风格前端调研与打磨批次（2026-12-08）

> 范围：桌面端 `apps/desktop/` 渲染层。**未提交**（无业主 commit 授权）。
> 证据口径：调研结论来自外部仓库/文档；实现证据来自工作树 + 真机截图 + 判卷。

## 1. 调研结论（外部）

### 1.1 Codex 官方前端到底长什么样

| 事实 | 出处 | 对我们的意义 |
|---|---|---|
| `openai/codex` 仓库里**没有 Web UI**，前端只有 `codex-rs/tui`（ratatui）、`app-server` 线协议、SDK | 仓库本体 | 「复刻 Codex 前端源码」这条路不存在，只能取它的**设计语言** |
| TUI 语义色只有 4 个（cyan 交互 / green 成功 / red 错误 / magenta 品牌），明令禁 blue 与 yellow | `codex-rs/tui/styles.md` | 我们 ADR 0020 的「冷中性 + 单色高对比」方向与之一致 |
| Codex Desktop（Electron）语义 token：`--color-surface*`、`--color-text*`、`--thread-content`（对话列最大宽度）、`--app-shell-panel-background`、`--composer-layout-surface-*` | 第三方 CDP 适配器清单（`u2bo/OpenChatGPTSkin`） | 我们已有 680 阅读列 + 单行四页签，形态接近；**非官方文档，版本会漂** |
| OpenAI 文档站氛围配方：`radial-gradient(circle at 10% 0%, #4d91ff1f, transparent 38%), radial-gradient(circle at 92% 100%, #8b5cf61a, transparent 34%)` | `learn.chatgpt.com` CSS | 本轮氛围层直接照抄这个配方（换成我们的 HSL 令牌） |
| 动效只集中在三处：tooltip scale-in、accordion `grid-template-rows`、状态标题 shimmer；其余零动画 | 同上（全量扫描） | **克制是 Codex 感的核心**——粒子只放空态首页，进会话即淡出 |
| 空态是品牌图形不是插画；静态态 `opacity 0.18`、`400ms` 淡入 | `codex-rs/tui/src/empty_state_animation/` | 我们的空态保持「标 + 一句话 + 输入框」，不加卡片 |
| Reduced motion 是显式分支（读不到偏好时保持 Animated） | `codex-rs/tui/src/system_motion.rs` | 我们已有 `appMotionReduced()` 双路事实，画布按它停成静帧 |

### 1.2 可借鉴的同类仓库

| 仓库 | 可借鉴点 |
|---|---|
| `openai/codex`（`codex-rs/tui`） | 语义色纪律、品牌空态、600+ 快照锁 UI |
| `u2bo/OpenChatGPTSkin` | 唯一公开的 Codex Desktop 语义 token ↔ 选择器映射 |
| `yynxxxxx/Codex-X`（Tauri + React） | 形态最接近我们的 Codex 桌面壳 |
| `anomalyco/opencode` | shimmer 用 **mask 扫光** + `mix-blend-mode: screen`，微交互弹簧过冲 |
| `BloopAI/vibe-kanban` / `cline` / `continue` / `zed` | 三栏 + 右栏默认收起、任务级列表密度 |

### 1.3 粒子/开屏的工程规律（本轮直接采用）

1. DPR 封顶 2 + `setTransform`；resize **重设缓冲区**而不是只改 style。
2. 暂停三件套缺一不可：`visibilitychange`、IntersectionObserver、非激活态；恢复时 `elapsed` 累加而不是拿绝对时钟（否则回来会跳变）。
3. 循环内零分配：状态放定长 `Float32Array`，颜色预渲染成精灵。
4. **尺寸变化要盯元素自身（ResizeObserver）**——只听 `window.resize` 时，侧栏收放/面板拖宽会拿旧缓冲区被拉伸（本轮真机截图抓到微粒被压成椭圆）。
5. reveal 不能靠 class 触发的 transition 门控可见性（后台标签页/headless 会暂停 transition ⇒ 内容永久空白）。

### 1.4 两条本轮被真机抓到的硬事实

- **CSP 是 `script-src 'self'`**：index.html 里的内联开屏脚本被直接拦掉（控制台 `Executing inline script violates … script-src 'self'`），画布一句都不跑。⇒ 开屏粒子必须走独立 module script。
- **画布挂载那一刻 `data-theme` 可能还没落到根上**：读 `--ambient-ink` 得到空串 ⇒ `hsl( / 0.1)` 抛错 ⇒ 整屏被错误边界接走。⇒ 氛围令牌必须在 `:root` 有一份缺省，且画布读空时保留上一批精灵。

## 2. 本轮批次

### 批次 1 —— 开屏与入场编排（已落地）

- `index.html`：启动屏加向心粒子场画布、字标/提示错峰入场、整屏 `.42s` 淡出 + 标记微放大交接；
  **既有判卷锚点全部保留**（`boot-placeholder.test.ts` 4/4 绿）。
- `boot-field.ts`（新）：独立 module script（绕开 CSP），减弱动效只画静帧，壳挂载 600ms 后收工。
- `state/app-entrance.ts` + `entrance.css`（新）：壳入场一次——顶栏落下 → 侧栏滑入 → 主区淡入；
  900ms 后摘根属性，之后挂载的元素不再重播。**主区只淡入不位移**（位移会改 `getBoundingClientRect`）。
- 判卷：`tests/app-entrance.test.ts`（6 例）。

### 批次 2 —— 氛围层（已落地）

- `state/ambient.ts`：窗口级偏好（关/微/活，缺省「微」），落 localStorage + 根属性 `data-ambient`，同窗口事件通知。
- `components/AmbientField.tsx` + `ambient-field.css`：角落双辉光（零 JS）+ 柔光微粒画布；
  **只在空态首页出现**，进会话淡出并停循环；中心渐隐遮罩保证输入区与问候语干净。
- 头像菜单「外观」加三档切换（`AccountMenu.tsx`），不新增 IPC。
- 判卷：`tests/ambient-field.test.ts`（13 例）。

### 批次 3 —— 浮层焦点环（已落地，真机取证）

- 现象：打开任何菜单/浮层，整块浮层外框多出一圈 1px+2px 的黑边。
- 取证：`document.activeElement` 就是浮层容器（`.pop-rd`，`role=menu`），computed `outline: solid 1px` / `outline-offset: 2px`
  ——全局 `:focus-visible` 环画到了**容器**上（容器不是可聚焦目标）。
- 修法：`styles.css` 在全局环之后加 `[role="menu"|"dialog"|"listbox"|"tooltip"]:focus-visible { outline: none !important }`；
  条目与控件仍各自走全局环。复测 computed `outline-style: none`。
- 判卷：`tests/focus-ring.test.ts` 新增 1 例（不删旧例，expect 数只增）。

### 后续批次（待排）

- 批次 5：把 `cds-parity` / `cds-components` 两条**基线既有失败**（证据过期）按 ADR 0020 重新定位——它们钉的是已被取代的 Claude 1:1 颜色档位。

## 4. 复核面（本轮实际跑过的）

| 面 | 结论 |
|---|---|
| 宽度 1440 / 1280 / 1100 × 高度 900 / 800 / 760 | 首页、对话、右栏、插件面板、设置各面均无溢出或挤压；1100 + 右栏时主列约 495px，仍可读 |
| 暗色主题（走真实「外观 → 暗」入口） | 首页 / 会话 / 右栏三面签收；开屏底色实测 `rgb(13,13,15)`，粒子与字标在暗底上正常 |
| 画布比例 | 初始 / 侧栏收起 / 窗口 1100×760 三档，CSS 盒与缓冲区尺寸与长宽比逐档相等 |
| 氛围层行为 | 空态在跑 → 开会话停跑 → 减弱动效静帧（三档全部实测） |

> 取证陷阱记录：Playwright 默认把 `prefers-color-scheme` 钉成 `light`，
> 会让「开屏跟随应用主题」看起来像坏了（实测白底）。必须先 `emulateMedia({ colorScheme: null })`
> 再判读——否则会把 harness 假象当成产品缺陷。

## 3. 本轮真机抓到并修掉的缺陷（全部有取证）

| # | 现象 | 根因 | 证据 |
|---|---|---|---|
| 1 | 开屏粒子一句都没跑 | CSP `script-src 'self'` 拦掉 index.html 内联脚本 | 控制台 `Executing inline script violates …` |
| 2 | 整屏落进错误边界 | 挂载时 `data-theme` 未落根 ⇒ `--ambient-ink` 空串 ⇒ `hsl( / 0.1)` 抛错 | 控制台 SyntaxError + 错误边界截图 |
| 3 | 微粒被压成椭圆 | 只听 `window.resize`；侧栏/面板变化不触发它 ⇒ 旧缓冲区被拉伸 | 截图局部放大对比 |
| 4 | 微粒读作「灰尘」 | 第一版用默认黑 + 硬边圆；后改精灵柔光 + 蓝紫双色 + 中心渐隐 | 三轮截图迭代 |
| 5 | 菜单外框一圈黑边 | 全局焦点环画到了浮层容器上 | computed outline 探针 |
| 6 | 判卷新增失败 1 条 | 氛围层判卷有单文件否定断言未登记 | `negative-assertion-surface` 棘轮；已按规则登记 |
