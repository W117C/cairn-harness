# Cairn 桌面端 · 设计变量现状

> **现行 Codex 工作台**见 [ADR 0020](../../docs/adr/0020-codex-workbench-design.md) 和 [骨架契约](../../docs/adr/0021-desktop-skeleton-contract.md)。亮暗主题由 `src/renderer/codex-palette.css`、`src/renderer/tokens.css` 与 `src/renderer/cairn-theme.css` 提供。构建后以 `pnpm --dir apps/desktop smoke:workbench-contract` 实测颜色与布局。下文是迁移前的词汇和样式盘点。旧版资产与读数见 [归档](../../archive/legacy-cds-claude-parity/README.md)。

> 阶段 1 产出（2026-12-04）。本文件只做**盘点**：现有 token 有哪些、分布在哪、优先级怎么叠加。
> 没有新建 token 体系，也没有大面积替换硬编码值。
> 配套的历史设计稿在 `design/`（`desktop-design-spec.md` / `desktop-ui-spec.md`），本文件只讲**代码里的现状**。

---

## 1. 结论速览

九类设计变量**全部已有**，没有缺失项：

| 类别 | 状态 | 位置 |
|---|---|---|
| 主色 | ✅ 已有 | `tokens.css` `--accent-brand`（clay #d97757） |
| 背景 | ✅ 已有 | `tokens.css` `--bg-000…--bg-500` + `--bg-elevated` |
| 卡片背景 | ✅ 已有 | `--shell-card`（`session-header.css`）/ `--surface-card`（`styles.css`）/ `--cairn-surface-card`（`cairn-theme.css`） |
| 边框 | ✅ 已有 | `tokens.css` `--hairline` / `--hairline-strong` |
| 文字 主/次/弱 | ✅ 已有 | `tokens.css` `--text-000` / `--text-200` / `--text-400` |
| 危险色 | ✅ 已有 | `tokens.css` `--color-danger` / `--color-danger-ink`（挂角色层） |
| 圆角档 | ✅ 已有 | 10 档（`--radius-xs…--radius-pill`） |
| 间距档 | ✅ 已有 | 6 档（`--space-xs…--space-xl`）+ 5 档内边距（`--pad-*`） |
| 阴影档 | ⚠️ 已有但只 2 档 | `--shadow-card` / `--shadow-pop`（+ 别名 `--shadow-gate`） |

**唯一与「3-4 档」要求有差距的是阴影**：现有 2 档（卡片 / 弹层）+ 1 个别名。
本阶段**没有**新增第 3 档，理由见 §6。

---

## 2. 变量定义在哪个文件

### 2.1 `tokens.css` —— 唯一的设计变量源（772 行）

三层结构，组件只许消费**第 ② 层语义令牌**：

```
① 命名色阶 / 角色层（role-*）
     --orange-100…700        蓝本族留档（消费已迁语义色，族值保留防断代）
     --role-accent-*         蓝（链接与信息强调）50/100/250/300/400/450/600/700/800
     --role-danger-*         红，同档
     --role-success-*        黄绿，同档
     --role-warning-*        琥珀，同档
     每个 role 另有 fill / fill-hover / on 三个语义位
   ↓ 亮暗分档由角色层承担（暗色块只重定义 role，语义名自动换档）
② 语义令牌（组件唯一消费面）
     背景  --bg-000（surface）/ --bg-100（base 画布）/ --bg-200（侧栏）
           --bg-300（well）/ --bg-400 / --bg-500 / --bg-elevated
     文字  --text-000（主）/ --text-100（强调正文）/ --text-200（次）
           --text-300 / --text-400（弱）/ --text-500
     边框  --hairline（8%）/ --hairline-strong（13%）
     主色  --accent-brand / --accent-brand-ink（前景档，过 AA）
     控件  --accent-control / --accent-control-text（焦点与选中，蓝）
     语义  --color-danger / --color-danger-ink / --color-risk / --success
     按钮  --btn-primary-bg / -bg-hover / -fg / -border
     焦点  --focus-ring-glow / --focus-ring-glow-alpha
   ↓
③ 刻度
     字号  21 档（--fs-caption-2xs … --fs-prose-2xl + --fs-code / --fs-footnote / --fs-entry-floor）
     字重  5 档（--fw-regular 400 / medium 500 / semibold 580 / bold 600 / heavy 700）
     控件高 --h-control-xs…xl（20/24/28/32/40）+ --h-btn-* + --h-switch + --h-row …
     圆角  10 档（见 §3）
     间距  6 档 + 内边距 5 档（见 §3）
     阴影  2 档（见 §3）
```

**存储纪律**：色彩一律 HSL 三元组裸值（`--bg-100: 48 33.3% 97.1%`），
消费时写 `hsl(var(--bg-100))` 或 `hsl(var(--bg-100) / α)`。色阶永不被组件直接引用。

**主题**：亮色在 `:root`，暗色在 `[data-theme="dark"]`。
**双轴缩放**：字号乘 `--rem-scale`（用户字号偏好），几何令牌乘 `--size-scale`（界面密度，5 档）。

### 2.2 其他 css 文件不定义设计变量，只做映射

| 文件 | 负责什么 |
|---|---|
| `styles.css`（4765 行） | 组件样式。例外：暗色块里定义了一个 `--surface-card`（见 §4） |
| `cairn-theme.css`（622 行） | 规范角色 → 官方 CDS 令牌的映射。**不新增颜色** |
| `cds-adapter.css`（160 行） | Cairn 三元组 ⇄ 官方 CDS 整色值的桥接（`from <整色> h s l`） |
| `cds-components.css`（231 行） | 官方 `data-cds` 规则 + Cairn 对契约变量的消费点 |
| `session-header.css` | 定义 `--shell-canvas` / `--shell-sidebar` / `--shell-card`（html 作用域） |
| `components/ui/ui.css` | 页面骨架（PageShell / Section / Card / Row）的几何 |

---

## 3. 九类变量逐项清单

### 3.1 主色

| token | 亮色 | 暗色 | 用途 |
|---|---|---|---|
| `--accent-brand` | `15 63.1% 59.6%` #d97757 | `from var(--gray-700)` #383835 | 品牌 / 主按钮（**已被主题层重定向，见下**） |
| `--accent-brand-ink` | `15 63.1% 42%` | `15 63.1% 66%` | **前景档**：小图标/小字用（亮色在 bg-100 上 5.24:1） |
| `--switch-on` | `var(--cairn-accent)` #d97757 | `var(--cairn-accent)` #d97757 | **开关「已启用」轨道色**（亮暗同值） |

> ⚠️ `--accent-brand` 在 `cairn-theme.css` 的亮暗两块**都**被重定向到中性选中色
> （亮 `--cairn-surface-selected` #ebe8e0 / 暗 gray-700 #383835）。
> 开关**不**消费它，走 `--switch-on`。详见 §「开关 vs 选中」。

### 3.2 背景（亮 / 暗）

| token | 亮色 | 暗色 | 语义 |
|---|---|---|---|
| `--bg-000` | #FFFFFF | #1F1E1D | surface（最底） |
| `--bg-100` | #FAF9F5 | #151515 | base 画布（主区） |
| `--bg-200` | #F5F4ED | #2A2A28 | 侧栏 / 卡片 |
| `--bg-300` | #F0EEE6 | #383836 | well / 用户气泡 |
| `--bg-400` | #E8E6DC | #424240 | 最强底 |
| `--bg-500` | #E8E6DC | #424240 | 同 400 |
| `--bg-elevated` | #FFFFFF | #383836 | 弹层 |

### 3.3 卡片背景

三个来源，优先级见 §4：

| token | 定义处 | 说明 |
|---|---|---|
| `--shell-card` | `session-header.css`（html 作用域） | 外壳层卡片，接 `--cairn-surface-card` |
| `--cairn-surface-card` | `cairn-theme.css` | 规范角色，映射官方 `--gray-800` |
| `--surface-card` | `styles.css:4738`（**仅暗色**） | 输入卡/浮层表面；亮色不定义，消费点回退 `--bg-000` |

### 3.4 边框

| token | 值 | 说明 |
|---|---|---|
| `--hairline` | `hsl(var(--text-000) / 8%)` | 分割线 / 卡片描边（暗色走文字主色，不写死纯白） |
| `--hairline-strong` | `hsl(var(--text-000) / 13%)` | 控件边框 |

### 3.5 文字（亮 / 暗）

| token | 亮色 | 暗色 | 语义 |
|---|---|---|---|
| `--text-000` | #141413 | #FAF9F5 | 主文字 |
| `--text-100` | #282826 | #F2F0EA | 强调正文（`<strong>`） |
| `--text-200` | #3D3D3A | #C2C0B6 | 次级 |
| `--text-300` | #3D3D3A | #C2C0B6 | 同 200 |
| `--text-400` | #66655C | #A8A69E | 弱化（≥4.5:1） |
| `--text-500` | #66655C | #A8A69E | 同 400 |

> 亮色 `--text-400` 由规范值 #73726C 压到 #66655C：原值在 bg-400 上只有 4.34:1，过不了 4.5:1 闸。

### 3.6 危险色

| token | 亮色 | 暗色 |
|---|---|---|
| `--color-danger` | `from var(--fill-danger)` | 同（角色层换档） |
| `--color-danger-ink` | `from var(--text-danger)` | 同 |
| `--fg-on-danger` | #FFFFFF（红底 4.8:1） | #262624 |
| `--color-risk` / `-ink` | `--role-warning-450` / `-400` | 同 |

另有 `--color-run`（运行态 #D97706）、`--color-wait`（等待态 #4A6FAE）。

### 3.7 圆角（10 档）

| token | 值（×`--size-scale`） | 用途 |
|---|---|---|
| `--radius-xs` | 6 | 焦点环 / 小控件 |
| `--radius-sm` | 7 | CDS radius--sm（桌面档） |
| `--radius-md` | 10 | 通用 |
| `--radius-lg` | 10 | 通用（同 md） |
| `--radius-composer` | 14 | 用户气泡 |
| `--radius-composer-card` | 12 | v3 composer |
| `--radius-pop` | 14 | 设置卡 / 大面板 |
| `--radius-pop-v3` | 10 | 菜单 / 浮层 |
| `--radius-field` | 8 | 设置页控件 |
| `--radius-pill` | 999px | 胶囊 |

### 3.8 间距（6 档 + 内边距 5 档）

| token | 值（×`--size-scale`） |
|---|---|
| `--space-xs` | 4 |
| `--space-sm` | 8 |
| `--space-md` | 12 |
| `--space-16` | 16 |
| `--space-lg` | 24 |
| `--space-xl` | 32 |

内边距：`--pad-xs` 6 / `--pad-sm` 8 / `--pad-md` 12 / `--pad-lg` 16 / `--pad-xl` 24。
另有 `--scroll-fade` 28（流底渐隐）。

### 3.9 阴影（2 档 + 1 别名）

| token | 亮色 | 暗色 |
|---|---|---|
| `--shadow-card` | `0 1px 2px rgb(0 0 0 / 0.05)` | `0 1px 2px rgb(0 0 0 / 0.06), 0 2px 8px rgb(0 0 0 / 0.24)` |
| `--shadow-pop` | `0 8px 24px rgb(0 0 0 / 0.12), 0 2px 6px rgb(0 0 0 / 0.08)` | `0 8px 24px rgb(0 0 0 / 0.32), 0 2px 6px rgb(0 0 0 / 0.2)` |
| `--shadow-gate` | `= var(--shadow-pop)` | 同 |

---

## 4. CSS 文件优先级怎么叠加

### 4.1 加载顺序（`main.tsx`，后者覆盖前者）

```
 1. tokens.css                 ← 语义层，HSL 三元组
 2. styles.css                 ← 组件样式
 3. wallpaper.css
 4. components/ui/ui.css       ← 页面骨架几何
 5. dsh-claude-style.css       ← 第三方皮肤（--dsw-* 近似调色板）
 6. components/conversation-rail.css
 7. components/session-header.css  ← 定义 --shell-*
 8. cds-adapter.css            ← 把 1/5 钉到官方 CDS 令牌（最后一道颜色映射）
 9. cds-components.css         ← 官方 data-cds 规则
10. cairn-theme.css            ← 规范角色 → 官方令牌（必须最后）
```

### 4.2 三层颜色叠加（`cairn-theme.css` 文件头记录）

```
① tokens.css           Cairn 语义层（HSL 三元组）
② dsh-claude-style.css 第三方皮肤的 --dsw-* 近似调色板
③ cds-adapter.css      把 ①② 钉到官方 CDS 令牌
      ↓
cairn-theme.css 用「规范角色名」重新声明同一批语义位，组件只引用 --cairn-*
```

**实测结论（2026-12-01，getComputedStyle 读真 renderer）**：
暗色下 `--bg-100` 解析成 `from var(--surface-1) h s l` → #151515，
即**暗色实际渲染值来自 ③，不来自 ①**。改 `tokens.css` 的暗色块**不会生效**。

**排错口径**：暗色颜色问题先查 `cds-adapter.css` 与 `cairn-theme.css`，
不要直接改 `tokens.css` 的暗色块。

### 4.3 同名变量被多次定义的地方

| 变量 | 定义处 | 生效的是 |
|---|---|---|
| `--bg-100`（暗色） | `tokens.css` / `dsh-claude-style.css` / `cds-adapter.css` | `cds-adapter.css` |
| `--hairline` | `tokens.css` / `cairn-theme.css` | `cairn-theme.css`（接 `--cairn-border-subtle`） |
| `--accent-brand`（暗色） | `tokens.css` / `cairn-theme.css` | `cairn-theme.css`（gray-700） |
| `--surface-card` | `styles.css`（仅暗色） | 亮色未定义 → 消费点 `var(--surface-card, var(--bg-000))` 回退 |

### 4.4 焦点样式：中性色 · 细 · 无发光（2026-12-04 业主选方案 A，勿回退）

```css
:focus-visible {
  outline: 1px solid hsl(var(--cairn-focus-ring) / var(--cairn-focus-ring-alpha)) !important;
  outline-offset: 2px !important;
  /* 不贡献 box-shadow：无外发光、无 inset 隔离层 */
  border-radius: var(--radius-xs);
  transition: outline-color var(--t-instant);
}
```

**三条性质**：中性色（`--cairn-focus-ring` = `--text-000`，随主题翻转）、细（1px）、无发光（无 box-shadow）。

**与既有裁定一致**（不是新口径）：
- 2026-12-01「键盘焦点环用中性色（主文字色低透明度描边），不用强调色」——本条满足
- 2026-12-03「全站 `:focus-visible` 用中性色，不得出现蓝色」——本条满足

**bug 4 的指令冲突与处置**：bug 4 原文写「统一为细的**主色** `:focus-visible`」。在 Cairn 里「主色」
指 clay 橙（`--cairn-accent`），改用它会推翻上面两条裁定，也会与 §4.5「橙色只留给
布尔开关」冲突。业主 2026-12-04 选方案 A：保持中性色，只改细、去发光。

**实测对比度**（`scripts/probe-bug4-contrast.mjs`，设置 › 权限与安全 ›「技术细节」）：

| 主题 | 环色 | 页面底 | 环 vs 背景 | 底线 3:1 |
|---|---|---|---|---|
| 亮 | `rgb(20,20,19)` alpha 100% | `rgb(250,249,245)` | **17.5** | ✓ |
| 暗 | `rgba(250,249,245)` alpha 60% | `rgb(30,30,29)` | **6.48** | ✓ |

**最终取值：1px + 100%（亮）/ 60%（暗）+ 2px offset**。1px 已达标，无需加到 1.5px。

**六类控件实测统一**（`scripts/probe-bug4-controls.mjs`，真实键盘 Tab）：按钮（`.tb-btn` / `.ui-btn`）、
输入框（`.sp-nav-search-input` / `.ui-search > input`）、开关（`.sw`）、`<summary>` 折叠条、
侧栏条目（`.sp-nav-item`）、下拉菜单项（`.menu-item`）—— 全部 `1px solid` + `offset 2px` + `box-shadow: none`。

**只在键盘聚焦时出现**：鼠标点击「技术细节」实测 `focus-visible=false`、无环；键盘 Tab 实测 `true`。

`!important` 是刻意的：大量组件用 `outline: 0` 做重置，不加这层键盘焦点会被静默抹掉。

**改动历史**：2026-10-16 曾裁「焦点环 = 强调色域」→ 2026-10-20 改成 Claude 三层 box-shadow
（inset 1px + 1px 实环 + 6px 外发光）→ 2026-12-03 改为画在 outline 上（box-shadow 会被组件
自带的 `box-shadow: none` 整条覆盖）→ **2026-12-04 只留 1px outline，无发光**。

---

## 4.5 选中态规则（2026-12-04 业主裁定，勿回退）

> **布尔启用状态 = 橙色开关（`--switch-on`）**
> **列表 / 单选 / 多选的「选中」= 深色实心（主文字色 `--text-000`）**
> **强调色橙色不再扩散到其他控件**

**背景**：`cairn-theme.css` 把 `--accent-brand` 在亮暗两块都重定向到中性选中色
（亮 #ebe8e0 / 暗 #383835），理由是「83 处选中态都用橙色会让整屏到处是橙，
强调色就不强调任何东西了」。这个理由对**列表选中**成立——但 `.sw.on` 当时没跟着改走
`--cairn-accent`，于是开关在亮色下变成浅灰轨 + 白圆点，与「关」几乎分不清。

**为什么开关例外**：

1. 语义强度不同。「列表里选中一行」是**当前项标记**——整屏会有十几个，选中态必须安静。
   「这个功能开着」是**二元启用状态**，用户要一眼看出功能是否生效，不是「哪个是当前项」。
2. 开关是布尔值的**唯一**表达（业主 2026-12-02 定：布尔值一律用开关，不用裸 checkbox）。
   唯一表达意味着它的可读性没有第二个控件可以分担。
3. 开关位置固定（行尾）、数量远少于列表项，且总是成对出现「开 / 关」文字，
   强调色不会因此“到处是橙”。

**实测数据**（`scripts/probe-switch-contrast.mjs`，2026-12-04）：

| 主题 | 开态轨道 | 关态轨道 | 关态 vs 卡片底 |
|---|---|---|---|
| 亮色 | `#d97757` | `#e7e7e7` | 1.23 |
| 暗色 | `#d97757` | `#3f3f3e` | 1.55 |

开/关两态色相完全不同（橙 vs 灰），一眼可辨。
关态 vs 卡片底低于 WCAG 1.4.11 的 3:1——但关态辨识靠的是**实心圆角条形状 + 白色圆点位置 + 右侧「关」字**，
不靠轨道对比度。改它会让关态比开态更醒目，与意图相反。

**实现**：`--switch-on: var(--cairn-accent)`，定义在 `cairn-theme.css` 的 `html[data-theme="dark"]`
与 `html[data-theme="light"]` 两块（**不能放 `tokens.css` 的 `:root`**——`--cairn-accent` 只在
这两个作用域定义，放 `:root` 解析不到）。消费点仅两处：
`styles.css` 的 `.sw.on` 与 `.cp-switch[aria-checked="true"]`。

**踩过的坑（回退前先读）**：

- `--cairn-accent` 在亮色块**已经是三元组**（`15 63.1% 59.6%`），不能再套 `from … h s l`
  （`from` 要的是整色值作起点）。套了会算出 `#000000`。深色块里 `--cairn-accent` 是
  `from var(--clay) h s l` 的产物，同样已是三元组。**两处都必须写 `var(--cairn-accent)`。**
- `styles.css` 另有一条 `[data-theme="dark"] .sw.on { background: hsl(var(--accent-brand-ink)) }`
  暗色覆写，必须一并删除，否则暗色下开关仍是中性色。
- 探针读颜色时**必须保留 alpha 并与卡片底合成**：关态轨道是 10% 透明的黑，
  直接按 RGB 算会把「10% 黑」读成「纯黑」，得出「关态比开态更醒目」的反结论。

---

## 4.6 字体栈：一处真相（2026-12-04 阶段 2 第 9 项，勿回退）

**两个 token，定义在 `tokens.css`，消费点一律 `var()`：**

| token | 值 | 用途 |
|---|---|---|
| `--font-sans` | `-apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif` | 正文 / 按钮 / 输入框 |
| `--font-serif` | `"Songti SC", "Songti SC Pro", "Noto Serif SC", "Source Han Serif SC", Georgia, "Times New Roman", serif` | 大标题（h1-h4 / 页面标题 / 首页问候语）|
| `--mono` | `ui-monospace, SFMono-Regular, Menlo, monospace`（vendor 下接 JetBrains Mono）| 代码 / 路径 / 计数 |

### 为什么不用 vendor 的字体栈

`vendor/dsh-claude-style/palette.css:77-78` 定义了两套栈，`typography.css:18/29` 把它们铺到全站：
- `--dsw-font-family` 以 `Anthropic Sans Web Text` / `Claude Style Inter`（仓库自带 webfont）优先
- `--dsh-claude-font-serif` 以 `Anthropic Serif Web Text` 优先，**末尾是 `sans-serif`**

`styles.css` 的系统栈写在 `body`（0,0,1），被 vendor 的 `body[data-dsh-claude-style]`（0,1,1）压掉。
接线点必须在 **`cairn-theme.css`（最后加载）**，用同等或更高特异性。

### 首页中英文字重不一致：根因与修法

**测量方法坐坑（重要）**：先用 canvas `measureText` 逐字符比对宽度判字体归属 —— **对 CJK 不可靠**，
全宽字符宽度都等于字号，区分不了字体；另外 Range 宽度含 `letter-spacing`，不减掉每个字都差 1px。
权威读数是 **CDP `CSS.getPlatformFontsForNode`**，它直接报渲染时真正用到的字体名与字形数。

| | 改前 | 改后 |
|---|---|---|
| 首页问候语 | `Noto Serif` 7 字形（仓库 webfont，仅拉丁）+ `Songti SC` 8 字形（系统）—— **两族混排** | **`Songti SC` 15 字形（单一族）** |
| 输入框正文 | `PingFang SC` 14 + `Inter` 4（webfont）| `PingFang SC` 14 + `.SF NS` 4（**都是系统面**）|

拉丁走 Noto Serif、中文走 Songti SC，两个家族笔画粗细不同 ⇒ 胉眼就是「Agent 比中文粗」。
现在中英文都交给 `Songti SC`（本机唯一的中文衬线），同族同字重。

**为什么不继续用仓库自带的 Noto Serif**：`NotoSerifVariable.woff2` **只含拉丁子集**，不含中文；
本机没有 `Noto Serif SC`。只要拉丁用它、中文用系统衬线，就永远是两族混排。
不下载新字体（业主 2026-12-01 裁），所以唯一能做到同族的选择是全部交给系统中文衬线。

### 消除的重复真相

改前衷线栈硬编码在**两处**：`styles.css`（页面标题）与 `home-stage.css`（首页问候语）。
`styles.css` 那条注释自己写着「换字体时改这里与 home-stage 同步」—— 那正是同一事实两处真相。
现在两处都消费 `--font-serif`，产品层已无硬编码衬线栈。

### 布局回归（字体换了，容器不应位移）

`scripts/probe-fonts-layout.mjs` 量 9 个关键容器的 rect，改前基线用 `git stash` 取：
- 8 个完全一致（composer-card / textarea / sidenav / session-header / sp-nav-search / sp-body / ui-page-head / sp-nav）
- 1 个变化：问候语自身宽 400 → 387px（Songti SC 拉丁字形比 Noto Serif 窄），**居中线不变**
  （648+400/2 = 848；655+387/2 = 848.5）—— 是文本宽度变化，不是布局位移。

## 4.7 主列安全区：680 是理想列宽，不是下限（2026-12-05 阶段 4-1，勿回退）

右面板（插件侧栏 / 检查器）把主列压到 680 以下时，内容不得铺满主列。
**面板打开时主列只是变窄，气沟不变。**

病灶：2026-12-01 对话页重做把三个横向零内边距的共边消费点改成
`width: 100%` + `max-width: 680px`，丢掉了旧公式 `min(680px, 100% - 48px)` 里的气沟预留。
主列 ≥ 680 时看不出来；一旦 < 680，`100%` 就是主列全宽 ⇒ 气沟 0。

修法：`.main` 上声明一次 `--chat-col-fit: min(var(--chat-col), calc(100% - 2 * var(--reading-pad-x)))`，
`.reading` / `.zone-composer` / `.zone-gate` / `.main-banner` 全读它。
气沟取 `--reading-pad-x`（24）而不是另定一个数：`.empty` / `.empty-below` / `.empty-context`
自带这个值的横向内边距，所以窄主列下所有块的**内容**边缘仍逐像素对齐（都是 100% - 48px）。

分层：`.reading` / `.zone-gate` 的拟合覆盖写在 `cairn-theme.css`（对话页层），
`styles.css` 基档仍读 `--col-max` —— `tests/column-single-source.test.ts` 钉的是基档那一层，
把覆盖写回基档会把列宽单源判卷弄红（实测过）。

取证：`scripts/probe-main-gutter.mjs`（首页/对话页 × 面板开关 × 4 个窗宽）。
1280 窗 + 右面板：主列 677，修前输入卡/正文/门卡气沟 **0/0**、日期右气沟 **0**；
修后全部 **24/24**。主列 ≥ 680 的 12 组读数逐字不变。

已知残留：助手行的品牌标 `.spark` 悬挂在列外 `left: -28px`（2026-12-02 业主口径），
而气沟是 24 ⇒ 窄主列下它仍有 4px 被 `.main` 的 `overflow-x: clip` 裁掉（修前是 28px，即整个不可见）。
要彻底装下得把气沟提到 ≥28，但那会让自带 24 内边距的几块与阅读列错开 4px——待业主拍板。

另一个观察（本轮未改）：`cairn-theme.css` 的 `.main { --reading-pad-x: 24px }` 载入最晚，
同特异性压过了 `styles.css` 的 `@container (max-width: 960px/920px)` 收窄 ⇒ 气沟实际恒为 24，
窄窗收气沟的断点当前是死的。实测：主列 500 时 `--reading-pad-x` 仍读到 24px。

---

---

## 5. 现状里的已知不整齐（只记录，本阶段不改）

1. **`--surface-card` 只在暗色定义**，`styles.css` 两处消费点靠 `var(--surface-card, var(--bg-000))` 回退。亮暗走不同分支。
2. **`--radius-md` 与 `--radius-lg` 同值**（都 10），`--text-300`/`--text-500` 分别与 200/400 同值，`--bg-500` 与 `--bg-400` 同值。历史遗留的占位档。
3. **阴影只有 2 档**（见 §6）。
4. **`--space-16` 命名不跟 xs/sm/md/lg/xl 序列**（是栅格补齐时按像素值起的名）。
5. **卡片背景三处定义**（`--shell-card` / `--cairn-surface-card` / `--surface-card`），语义相近但作用域不同。
6. **硬编码 box-shadow 约 20 处**（`styles.css` 内），多数是焦点光晕、拖放指示线、脉冲动画等一次性效果，不是可复用阴影档。

---

## 5.5 待查清单：选中态控件（2026-12-04，业主定：只记录，不改）

背景：bug 3 修复时扫描了 44 个 css / 3376 条规则，命中 **22 条**消费被重定向的
`--accent-brand*` 的选中态规则（`scripts/scan-binary-controls.mjs`）。
业主 2026-12-04 裁定（§4.5）：布尔开关已改 `--switch-on`（橙）；**列表/单选/多选的「选中」统一改为深色实心 `--text-000`**。
已按此落地：权限单选圆点、原生 checkbox/radio 的 `accent-color`。

### 已实测（可辨，无需处理）

| 控件 | 位置 | 选中 vs 未选（亮色实测） | 判定 |
|---|---|---|---|
| 主题分段 `.theme-opt` | 设置 › 通用 | 边框 #141413 vs #faf9f5，对比 **17.5**；字重 400→500 | 可辨 |
| 权限单选外框 `.ss-opt` | 设置 › 权限与安全 | 边框 #93928f vs #e2e1de，对比 **2.39**；背景 #f0eee6 vs #fdfcfa | 可辨（偏弱） |

### 已修：权限单选圆点 `.ss-opt.on .ss-opt-dot`（业主 2026-12-04 选方案 2）

**根因**：圆点有两条 `.ss-opt.on .ss-opt-dot` 规则。`styles.css` 后一条（实心 `--text-000` + 白勾）覆盖了前一条的
`border-color` 与 `background`，**但前一条的 `box-shadow: inset 0 0 0 3.5px hsl(var(--accent-brand))` 没人覆盖** ——
内阴影画在实心 background **上面**，把圆心染成中性灰。

| 主题 | 卡片底 | 修前圆心 | 修前对比 | 修后圆心 | 修后对比 |
|---|---|---|---|---|---|
| 亮色 | `#ffffff` | `#e9e6dd` | 1.25 | `#141413` | **18.43** |
| 暗色 | `#20201f` | `#383835` | 1.39 | `#f0efec` | **14.18** |

**修法**：删除前一条规则（整条删，不留 box-shadow）。圆点由后一条的实心 `--text-000` + 白勾独立负责。
裁图证据：`screenshots/dot-{light,dark}-{on,off}.png`，全景 `dot-{light,dark}-full.png`。

### 已修：原生 checkbox / radio 的 accent-color（业主 2026-12-04）

`styles.css` 的 `input[type="checkbox"], input[type="radio"] { accent-color }` 从 `--accent-brand`（已被重定向成中性灰）
改为 `--text-000`。实测（`scripts/probe-checkbox-accent.mjs`，亮暗各一次）：

| 主题 | accent-color | 勾选态 |
|---|---|---|
| 亮色 | `rgb(20, 20, 19)` = `#141413` | 深色实心 + 白勾，清晰 |
| 暗色 | `srgb(0.941, 0.937, 0.925)` = `#f0efec` | 浅色实心 + 深勾 |

裁图：`screenshots/cb-light.png` / `cb-dark.png`。
**测量边界**：隔离 profile 下「迁移导入」页无可导入条目，**没有真实 checkbox 实例**；上述读数来自页面内注入的
checkbox（它同样吃 `styles.css` 的全局 `accent-color` 规则）。另 3 处（按顺序执行 / 清理空任务 / 侧聊面板）
在隔离 profile 下无入口，未逐个截图。

### 未实测（业主定：暂不测量）

| 控件 | 位置 | 怀疑点 | 需要什么数据才能测 |
|---|---|---|---|
| 记忆卡 `.memory-card.on` | `MemoryPane.tsx:173`（侧栏「记忆」目的地） | `border-color: hsl(var(--accent-brand) / 45%)` + `background: hsl(var(--accent-brand) / 6%)`，两道都是低透明度中性色，选中态可能只靠描边深浅 | **隔离 profile 里 0 张卡**（记忆数据在 `.agent/memory` 与 `~/.config/cairn/memory`）。需 seed fixture 注入记忆卡，或走真实 profile |
| 模型编辑 chip `.th-edit-chip[aria-checked="true"]` | `components/model-menu.css`（模型菜单浮层） | `border-color: hsl(var(--accent-brand) / 45%)` + `background: hsl(var(--accent-brand) / 8%)`；其子元素 `.th-edit-box` 用实心 `--accent-brand` 底 + `--accent-brand-ink` 字 | 需先展开「模型与 Provider」页的模型下拉浮层，并让至少一个 chip 处于 checked。浮层可能需要真实 provider 配置 |
| 插件标签页 `.plugin-tabs button[aria-current="page"]::after` | `components/plugins/plugins.css` 与 `styles.css`（**两处都有，同名选择器**） | 两处分别用 `--accent-brand` 与 `--accent-brand-ink` 做下划线，可能互相覆盖；下划线是唯一选中线索，灰色下划线与卡片底对比存疑 | 需进入插件市场页并切换标签页。**注意两处同名规则需先确认哪处生效**（`scan-binary-controls.mjs` 报了两条） |
| 对话提问选项 `.ask-user-question-choice.on` | `components/conversation/conversation.css` | `border-color: hsl(var(--accent-brand))` + `background: hsl(var(--accent-brand) / 10%)` + `box-shadow: inset 0 0 0 1px hsl(var(--accent-brand))`，三道同色低透明度 | 需一段**含提问卡片**的对话。隔离 profile 无会话，需 seed fixture 注入对话 |

### 原生 checkbox / radio 普查（2026-12-04，只报告）

**原生 radio：产品代码未使用**（仅 `apps/desktop/tests/control-accent.test.ts` 测试夹具里出现）。

**原生 checkbox：产品代码 5 处**，全部吃 `styles.css:79` 的
`input[type="checkbox"], input[type="radio"] { accent-color: hsl(var(--accent-brand)) }` —— 即**勾选色是中性灰**：

| 位置 | 用途 |
|---|---|
| `components/settings/MigrationSection.tsx:133` | 迁移导入的条目多选 |
| `components/OrchestrationPane.tsx:204` | 「按顺序执行（后项依赖前项）」（外层 `.orch-check` 只排版，不自绘） |
| `components/EmptyTasksDialog.tsx:116` | 清理空任务对话框的条目多选 |
| `components/SidechatPane.tsx:177` | 侧聊面板的条目多选 |
| `src/main/project-templates.ts:321` | 项目模板的待办勾选（**主进程里的 HTML 模板**，不走渲染层 CSS） |

另：`components/settings/NetworkSection.tsx:161` 有一条注释说明该处**已从裸 checkbox 换成 Switch**，不是使用点。

**已处理（2026-12-04）**：前 4 处都走渲染层 `accent-color`，已从 `--accent-brand`（被重定向的中性灰）改为 `--text-000`
（主文字色），见上方「已修：原生 checkbox / radio 的 accent-color」。业主裁定：**不换成 Switch** ——
它们是多选列表，语义上不是单个布尔开关。

**待查（业主 2026-12-04 定：暂不处理）**：`src/main/project-templates.ts:321` 的 checkbox 在**主进程生成的 HTML 模板**里，
不走渲染层 CSS，勾选色是浏览器默认（未跟随 §4.5 选中态规则）。要修需在主进程那段 HTML 里内联 `accent-color`，
属主进程改动，超出阶段 2「只改 UI 和样式」的边界。位置：`src/main/project-templates.ts:321`。

## 5.6 待查清单：窄视口下侧栏标志与实际几何不一致（2026-12-06，业主定：只观察，不修、不追根因）

**复现条件**：隔离 profile + seed fixture，`page.setViewportSize({width: W})`，W ∈ {375, 560, 720}；
侧栏状态标志 `data-sidebar="expanded"`；无模态（`.sp-page` 不存在）。

**已测读数**（`probe-window-floor.mjs` / 失败当刻诊断）：

| 请求宽 | innerWidth | outerWidth | 主列宽 | 会话行 x / 宽 |
|---|---|---|---|---|
| 375 | 375 | 1200 | 375 | 6 / **11px** |
| 560 | 560 | 1200 | 560 | 6 / **11px** |
| 720 | 720 | 1200 | 720 | 6 / **11px** |
| 880 | 880 | 1200 | 620 | 6 / 248px |
| 1280 | 1280 | 1200 | 1017 | 6 / 248px |

另一次失败当刻的命中测试：行 rect = `x:-12, y:490, w:11, h:52`，`elementFromPoint` 返回 null；
`rowInert=false`（inert 只在 `inspector-col` / `context-pane` 上）。Playwright `click` 超时。

**观察而非结论**：标志写着 expanded，几何上却是 11px 宽且可能离屏。
未查清是侧栏自身的响应式断点、还是 CSS 视口与 OS 窗口不一致导致的布局错位。
**本轮不修、不追根因**（业主 2026-12-06 明确）；且这些宽度均低于窗口下限（见 §10.8），
不是真实用户场景。等业主决定要不要立项。
---

## 6. 为什么本阶段没有新增阴影档

要求是「阴影 3-4 档」，现状 2 档（卡片 / 弹层）+ 1 个别名（`--shadow-gate`）。

本阶段**没有**补第 3 档，原因：

1. **阶段 1 要求零视觉变化**。新增 token 本身不改变渲染，但「补档」要真用起来才有意义；
   一旦替换任何消费点就是视觉变化。
2. **现有 20 处硬编码 box-shadow 都不是「第三档阴影」**——它们是焦点光晕（`0 0 0 3px …`）、
   拖放指示线（`inset 0 2px 0 …`）、脉冲动画（`pulse-ring`）、底部分隔（`inset 0 -1px 0 …`），
   语义上不属于「卡片 / 弹层」这一族，硬塞进新档反而制造第四个真相。
3. **真正的需求在阶段 2**：bug 5（按钮层级统一）会需要「主按钮 / 次按钮 / 弱按钮」的表面与描边，
   那时才知道第三档该叫什么、该长什么样。现在凭空定义一个名字，是给未来自己埋一个没消费方的空转层
   ——`tokens.css` 文件头已经记录过一次这种教训（13 阶冷灰谱整块删除，因为它零消费方）。

**结论**：待阶段 2 的按钮层级落地时，按实际消费点补档，届时本文件同步更新。

---

## 7. 阶段 2 排查优先级（依据 §4）

| 症状 | 先查 |
|---|---|
| 灰色输入框背景 | `cds-adapter.css` / `cairn-theme.css` 是否覆盖了 `styles.css` 的 `background: transparent` |
| 标题悬浮 / 吸顶错位 | 滚动容器的 `padding-top` 与 `position: sticky; top: 0` 的关系（sticky 相对 padding box 定位） |
| 暗色颜色不对 | `cds-adapter.css`（暗色实际值来源），不是 `tokens.css` 暗色块 |
| 开关颜色 | `.sw.on` 在 `styles.css`，暗色另有 `[data-theme="dark"]` 覆盖 |
| 焦点框 | `styles.css:43` 全局 `:focus-visible`（带 `!important`），组件里的 `outline: 0` 会被它压过；中性色 1px + 2px offset，无发光（详见 §4.4） |

---

## 8. 验证约定（2026-12-05 立，长期有效）

### 8.0 样式必须过真实构建（2026-12-06 立）

`pnpm --dir apps/desktop verify` 现含 **②b 样式构建闸**（`npx vite build`）：
孤儿注释曾让 lightningcss 在 `cairn-theme.css` 的 `**` 处 SyntaxError、整表构建
失败，而 typecheck 与测试全绿照样放行。样式的合格判据是「构建能跑通」，
不是「文件能被读」。dist 同时被 `*-smoke.cjs` 证据探针与生产壳加载，
过期 dist 会让真机证据读数对应旧代码——证据章（rendererDigest + buildFresh）
正是为此存在：过期即红，而不是静默通过。
（dist 此前过期时长：自上一轮 build 到孤儿注释修复之间，HEAD 上的 dist 一直旧，
探针读数靠证据章拦下，没有冒充通过。）


### 8.1 量带 `transition` 的属性，必须等过渡落定再读

**`matches(":focus-within")` 立即为 true，但颜色还在过渡中——两者不同步。**
`focus()` 后立刻 `getComputedStyle` 拿到的是**起始值**，不是终值。

实测（`.composer-card`，`transition: border-color .12s`）：

| 时刻 | `border-top-color` |
|---|---|
| 聚焦前 | `color(srgb 0.0431373 … / 0.2)` |
| `focus()` 后立刻 | `oklab(0.149576 … / 0.2)` ← 起始值 |
| +60ms | `oklab(0.184182 … / 0.183291)` 过渡中 |
| +360ms | `rgba(20, 20, 19, 0.18)` 落定 |

**约定**：探针里 `focus()` / `click()` 与读 computed **必须分成两步**，中间 `waitForTimeout(400)`
（≥ 最长过渡时长的 3 倍；本项目最长 `--t-med`，`.composer-card` 是 .12s）。
截图侧 `settle()` 已等 350ms + 2×rAF，大于全部过渡时长，**已检查无需改**。

同类风险属性：`border-color` / `background-color` / `color` / `outline-color` / `box-shadow` / `opacity`。

### 8.2 改渲染结构、判卷锚或侧栏契约，必须跑桌面全量套件

**typecheck 不是结构改动的充分验证。** 判卷锚钉的是 DOM 结构、CSS 规则文本、
精确文案 —— 这些 typecheck 一个都看不见。

事故（2026-12-05 复盘）：阶段 3 / 3.5 / 3.6 只跑 typecheck 与设计令牌闸就报完成，
漏掉 **9 个判卷锚失配**。补跑才发现。

**约定**：动到下列任一项，完成报告前必须跑 `pnpm --dir apps/desktop verify`：
- 组件 JSX 结构（增删元素、改类名、改条件渲染）
- 侧栏 / 导航契约（哪个目的地挂什么）
- 判卷锚本身（`tests/**`）
- 用户可见文案（词表）

### 8.3 「既有失败」必须对真基线证明，不能拿含本轮改动的 tag 当基线

**循环论证反例**：曾用 `stage2-done` 当基线，把 9 条失败报成「既有失败面」。
但那个 tag **已经包含阶段 2 的 9 个 UI 改动** —— 它红了不能证明改动前就红。

**真基线 = `3ecc9b21`**（阶段 1 结束、阶段 2 开始前）。
用 `git worktree` 独立检出后实测，清单固化在 `tests/baseline-failures.json`。

```bash
git worktree add --detach /tmp/cairn-A 3ecc9b21
ln -s <主仓>/node_modules /tmp/cairn-A/node_modules
ln -s <主仓>/apps/desktop/node_modules /tmp/cairn-A/apps/desktop/node_modules
mkdir -p /tmp/cairn-A/.agent/memory   # 缺它 globalSetup 会抛错，且被 vite 错误打印器掩盖
cp -R <主仓>/.agent/memory/. /tmp/cairn-A/.agent/memory/
```

**比用例名，不比数量。** 数量相同也可能是「修好一条、弄坏一条」。

### 8.4 完成报告必须附三栏

`pnpm --dir apps/desktop verify` 依次跑 typecheck → 设计令牌闸 → 桌面全量，
然后输出：**新增失败 / 已修复 / 持续失败**。

- **新增失败**：我们引起的，必须逐条归因（锚过期 / 真回归 / 判卷有问题），不许当既有失败报
- **持续失败**：在真基线里就红，注明原因
- 用例总数变化必须逐条说明来源

改判卷锚的纪律：**不删用例；不把严格断言改宽松**
（禁 `toBe`→`toBeTruthy`、精确文案→包含匹配）；**每个文件的 `expect` 静态计数不减少**。
用循环写断言会让静态计数下降、掩盖覆盖面变化 —— 逐条显式写。

### 8.5 算特异性时 `:not()` / `:is()` / `:has()` 的参数要计入

```
html[data-theme="light"] input:not([type="checkbox"]):not([type="radio"]):not(.sp-nav-search-input)
     ↑元素1  ↑属性1        ↑元素2  ↑属性2              ↑属性3            ↑类1
   = (0, 4, 2)
```

三个 `:not` 各贡献 1（两个属性 + 一个类）。**不是 (0,2,1)。**
`:not()` 本身不加权，但**它的参数按各自类型计入**——这是漏算的高发点。

---

## 9. 订正记录（2026-12-05）

阶段 2 / 3 的两条结论是错的，在此订正。**旧 commit 不改写历史**，以本节为准。

### 9.1 「composer 边框改不动 / 未查明的层叠异常」——错

- **旧结论**（阶段 3A-3，commit `7738a3d1`）：试过 0,2,0 / 0,4,0 / 0,5,0 特异性、`!important`、
  重定义变量源头共五种写法，`matches()` 均为 true、规则在 CSSOM 末尾，computed 始终不变，
  判为「与 bug 2 同类的未查明层叠异常」，并记「未达成」。
- **为什么错**：探针在 `focus()` 后**立刻**读 computed，拿到的是 `transition` 的起始值（见 §8.1）。
  五种写法可能都生效了，只是每次都在过渡起点测量。
- **正确结论**：**边框一直改得动**。可逆实验：加
  `.app .main .composer-card:focus-within { border-color: hsl(var(--text-000)/55%) !important }`
  等 360ms 后读到 `rgba(20, 20, 19, 0.55)`，正是目标值。
  已于 3.6-2 正式落地，真实 dev 窗口实测对比度 **4.02**（亮色，页面底 `rgb(250,249,245)`）。

### 9.2 「`.ui-search > input` 同特异性 0,2,1，Chrome 层叠仍取全局那条」——错

- **旧结论**（阶段 2 bug 2，commit `07d0f741`）：本条与全局规则同特异性 `(0,2,1)`，
  但 Chrome 实测层叠取全局那条，属异常，故用 `!important` 钉住。
- **为什么错**：漏算 `:not()` 参数（见 §8.5）。
  全局是 **(0,4,2)**，本条 `html[data-theme="light"] .ui-search > input` 是 **(0,2,2)**。
  **全局本来就更高，这是正常层叠，没有任何异常。**
- **正确结论**：`!important` **保留**（可逆实验：去掉后等 400ms 仍是灰底 ⇒ 确实必要），
  但归因改为「全局特异性更高」。等效替代是把本条提到 (0,4,2) 以上；
  选 `!important` 是因为更短且意图明确。CSS 注释已同步订正。

### 9.3 顺带订正的方法论错误

- **「vite 提供过期 CSS」**（3A-3 中途）：依据是 `curl /src/renderer/cairn-theme.css` 不含新内容。
  实际那个 URL 返回的是 SPA fallback 的 `index.html`，**判据本身错了**，结论已撤回。
- **共同形状**：三次误判都是「测量方式错了，却把读数当成事实」。
  §8 的两条约定就是为拦这一类而立。

### 9.4 推翻 2026-12-01「环境芯片与模型并排」（2026-12-06 业主确认）

- **旧裁定**：项目（旧称「环境」）芯片从开发工具弹层提到输入框主行，**放在模型选择旁边**。
  理由当时是「项目是常用选择，藏进弹层等于降级成高级功能」。现记载于 `ComposerChin.tsx` 注释。
- **为何推翻**：那条裁定只解决了「藏得太深」，没解决「常驻控件太多」。
  项目是**建任务时选一次**的低频决定，与「每条消息都要读到的安全事实」不同类。
- **新裁定**：项目芯片 + 工作树动作**上移顶栏**常驻（不是降级隐藏），
  底栏只留「加东西 / 用哪个模型 / 让它动到什么程度 / 还剩多少上下文 / 发送」五个控件。
- **现读事实（实施前必须知道）**：顶栏已有的项目芯片是 `AppToolbar.tsx` 里的
  **只读 `<span class="tb-workspace">`**，没有弹层、不可点；输入框那个是带弹层的选择器。
  两者**不是同一个控件**，第二批要做的是「把只读 span 升级成选择器」，不是「复用」。
- **状态**：规格已确认，**代码属第二批**（本轮未改）。

### 9.5 推翻 2026-12-02「底栏放不下就排第二行」（2026-12-06 业主确认）

- **旧裁定**：`.row3 { flex-wrap: wrap }`（`styles.css`）。当时的理由是「换行比横向滚动好：
  滚动条会把「+」藏起来，用户不知道它存在」。
- **为何推翻**：换行把输入框高度变成不确定的，而且“第二行”在窄窗下会把发送键挤到另一行。
  旧裁定在「控件很多」的前提下成立；方案 B 把常驻控件收到 5 个后，前提已变。
- **新裁定**：**底栏永不换行**。空间不足时按优先级反序收：
  文字先截（模型名中间省略，阈值 18→12）→ 胶囊退成图标（名字进 tooltip）→ 仍放不下才进「…」溢流菜单。
  **权限芯片永不退成纯图标**（色点 + 2–4 字档名是安全事实）；发送、圆环、+ 永不收。
- **连带**：`cairn-theme.css` 的 `.main { --reading-pad-x: 24px }` 载入最晚，同特异性压过了
  `styles.css` 的窄窗断点 ⇒ 气沟实际恒为 24（见 §4.7 末尾那条观察）。一并修，使窄窗气沟真的收窄。
- **状态**：规格已确认，**代码属第二批**（本轮未改）。

---

## 10. 权限与输入区规格（2026-12-06 业主确认）

### 10.1 生效档只有一条规则

```
effectivePermissionMode({surface, override, defaultMode})
  = 对话表面 → 只读
    否则     → 任务覆盖 ?? 默认档
```

单一出口在 `src/permissions/effective.ts`。**发送 / 芯片显示 / 顶栏标识 / 二次确认闸全读它**。
改前这三处各算一遍，于是同一个事实在界面上有三种说法。

### 10.2 两条结构性保证（不靠调用方自觉，也不靠读时降级）

1. **默认档永不含「完全允许」**。`DEFAULT_PERMISSION_MODES = 只读 / 需要审批 / 自动模式`；
   `clampDefaultPermissionMode` 在 settings 校验处夹住。默认档是每条新任务的起点，
   也是 IM 渠道 / 团队成员这些**非输入框入口**唯一读得到的档。
2. **「完全允许」永不写 sidecar**。渲染层不发保存请求，主进程 prefs 校验也拒收。
   ⇒ 新任务不可能以它起步；**重开应用后该任务回到覆盖前的安全档**。
   自动模式等三档的覆盖照常持久化——重开**同一个**任务恢复它，那是同一任务，不是继承。

迁移不得放宽：`guided` 风险线比 auto 严（medium vs high），**不得顺手归并进 auto**。

### 10.3 芯片与弹层

- 权限芯片**底栏常驻**（不再藏在扳手弹层）。安全事实不该藏两层。
- **运行中不禁用**（推翻旧裁）：切档本来就是下一条消息起生效，禁用没有保护价值，
  反而逼出了「开启自动模式」那个重复入口——**该按钮已删**。
- **对话模式不再整个消失**：显示「只读 · 对话」带锁，点开仍见四档与任务模式分段。
- 任务模式分段**并入权限弹层顶部**：它和权限是同一个问题（这个任务能做什么）的两半。
  **前提**：表面模式只影响权限。它原本还推导顶栏工具集（`SessionHeader.codeMode`），
  已先做纯重构斩断（显式 `showCodeTools`）。**将来若要恢复那两枚图标，必须由它自己的显式控件决定。**
- 首页芯片 = 默认档编辑器；完全允许行禁用，注「只能在任务里开启」。
- 弹层底部报出默认档 + 「修改默认档…」入口。

### 10.4 快捷键

**⌘⇧A** 在 只读 → 需要审批 → 自动模式 之间循环，**永不含完全允许**（那一档只能从下拉显式选）。
进 auto 仍走同一道二次确认；命令面板「切换权限档」走同一个动作（一个键一个语义）。

**为什么不是 ⌘⇧P**：它早被「方案窗格」占着（`pane-shortcuts.ts`）。
上一版方案只查了 `app-commands.ts` 就说「未占用」——**漏查**。教训：查键位占用要查**全部**键表。

### 10.5 顶栏偏离标识

生效档 ≠ 默认档时才渲染（色点 + 档名，tooltip 报出默认是什么）。相等时不渲染——
底栏芯片已经说过当前档，顶栏再常驻一枚就是同一件事说两遍。
对话强制只读也算偏离。几何跟 `.tb-workspace` 一致，但**不跟着它在窄窗隐藏**（它是安全事实）。

### 10.6 降级与设置页

- 审批卡「连拦降级」写**本任务覆盖**，不再动全局。一条任务被连拦不该改掉所有新任务的默认档。
- 设置页标题「默认权限档」，三张可选卡 + 完全允许**说明位**（不是第四张禁用卡：
  禁用卡会让人反复去点一个永远点不亮的选项）。说明位带风险标 + 硬边界 + 「在哪开」。

### 10.7 本轮未做（第二批）

项目芯片上移顶栏（§9.4）、底栏永不换行与窄窗气沟（§9.5）、扳手移除、
「引用最近文件」为 0 时隐藏、圆环在新任务里隐藏、模型弹层与长 id 显示。

**模型显示名的现读事实**：`cn:` **不是供应商前缀**。`.agent/providers.json` 里 provider id 是 `custom`，
Cairn 拼 registryId 用 `-`（`custom-cn:hy4flash-free`）；`cn:` 是上游模型名自带的。
芯片显示原始 id 的**真正根因**是 `settings.model` 存的是 wire 名 `cn:hy4flash-free`，
与目录里的 registryId 对不上，`shortModelName` 查不到就原样吐。第二批按这个根因修，不要按「去前缀」修。

### 10.8 取证宽度口径：375/560/720 不是真实用户宽度（2026-12-06 业主裁定）

**窗口下限是 880**，两处同口径、设置里无更小的入口：
- `apps/desktop/src/main/index.ts:1877` — `new BrowserWindow({ minWidth: 880 })`
- `apps/desktop/src/main/window-state.ts:14` — `MIN_WIDTH = 880`（读回 bounds 时夹取）

**为何之前会拿到 375 的截图**：Playwright 的 `setViewportSize` 走 CDP device-metrics override，
只改 **CSS 视口**，**OS 窗口恒为 1200**（实测 outerWidth 不随请求变）。
所以 375/560/720 的截图是**真实窗口永远不会出现的布局**，拿它们当验收判据是错的。

**新验收口径**：真正要保证的是**主列宽**（窗口宽 − 侧栏 − 右侧面板）：
- **880**（最小真实窗口）+ 侧栏展开 + 右侧面板打开 ⇒ 主列最窄（实测 880 下主列 620，
  弹层夹取取到的裁剪右沿 540）——底栏不得换行
- **1280**（常见宽）同上三种状态
- 375/560 **从验收里去掉**；720 也低于 880 下限，同样不作为判据（业主原话保留 720，
  但实测它也在窗口下限之下，如实记在这里）

**连带解决取证卡点**：880 下会话行 248px、可点，`probe-perm-popover-bounds.mjs 880 1280`
两会话均能打开、弹层右溢出 −12px（正好一个气沟）。
所以**不需要 ⌘K 命令面板那条路**——窄窗打不开会话是「测了不存在的宽度」的副产品，不是产品缺陷。
侧栏几何异常本身另记 §5.6 待查清单，本轮不修。

### 10.9 第二批交付（2026-12-06）

**1）项目芯片上顶栏**。顶栏那枚原是只读 `<span class="tb-workspace">`，而选择器是内联在
Composer.tsx 里的 ~68 行 JSX——同一个「任务在哪个项目里跑」的事实，底栏能选、顶栏只能看。
现抽出 `components/ProjectPicker.tsx` 单源，两处共用：菜单内容、选中判据、名称回落、去重、排序只有一份。
**进入任务后只放顶栏**；首页没有顶栏，保留底栏。旧的「窄窗隐藏 tb-workspace」规则撤销——它现在是唯一入口。

**2）扳手移除**。工作树并入项目下拉的 footer；「+」菜单删「粘贴截图」项（⌘V 仍可用，
说明改放「+」悬停提示）；「引用最近文件」为 0 时整条隐藏。底栏剩：+ / 模型 / 项目(仅首页) / 权限 / 圆环 / 发送。
删组件时**不删用例**：composer-developer-tools 改写成「扳手不许回来 + 三样都在新位置」的反向判卷。

**3）圆环无数据隐藏**。新任务/没跑过 ⇒ 整个槽不摆（`hasUsageData` 单源；组件自己 return null 不够，
槽位 span 仍会渲染、白占一个间隙）。有数据后百分比与文字说明走 title，本来就有。

**4）模型**。三处各自 `find(registryId===value)` 收成 `resolveModelOption` 单源（先 registryId 后 label）。
存 wire 名时落空不只名字不对——**选中态、思考档、上下文窗口、勾选全丢**。映射不上显示原名 + 悬停说明。
**不剥 `cn:`**：它是上游模型名自带的，不是供应商前缀。弹层从**三面钻取**改为落地即单页：
列表（当前项打勾）+ 思考分段（关/低/中/高/超高/最强）+ 底部「管理模型」；root/effort 面保留可达。
新任务回落链：**显式默认 > 上次使用 > 未选模型**。上次使用存 localStorage 不写 settings——
使用痕迹≠用户声明的缺省，写进 settings 等于偷偷把「我上次用过」升级成「我要它当默认」。

**5）底栏永不换行**。`.row3` 从 `flex-wrap: wrap` 改 `nowrap`。收起优先级用**容器查询**（无 JS/无 ResizeObserver）：
文字先截断 → 模型收成图标（≤520px）→ 项目收成图标（≤430px）。**权限芯片/发送/圆环/「+」永不收**。
模型触发钮原本没有前置图标，补 `.mp-ico`（平时 display:none），否则收起后只剩箭头、认不出是模型。
另修：`data-composer-control="permissions"` 此前内外各一份，探针会数出两个控件、宽度统计跟着错；现只留槽位一份。

**6）窄窗气沟**。`cairn-theme.css` 比 `styles.css` 后载入（main.tsx 行 34 vs 8）且同特异性，
它里那条 24px 基准恒压过 styles.css 的 920 断点 ⇒ **断点从来没生效**。按既定口径把断点搬到 cairn-theme 层。
实测：修前 880 窗 24px，修后 880 窗 16px / 1280 窗 24px。

**7）摘 5 个死文案键**：`home.autoEnabled` / `home.enableAuto` / `home.autoModeAria` /
`composer.folderAria` / `composer.folderPickFail`，中英两份同步，locale-runtime 覆盖表里的 3 条也摘。

#### 最坏用例实测（业主指定）

右面板是**挤压式**（`position: static`），不覆盖输入框。但注意：
**880 下侧栏展开与右面板打开互斥**——展开侧栏会把检查器自动折叠（inert=true、w=0）。
所以真实最坏主列有两条路径，都落在 620 左右：

| 配置 | 主列 | 底栏 | 控件合计 | 行数 | 溢出 |
|---|---|---|---|---|---|
| 880 + 侧栏展开（面板自折） | 620 | 534 | 321 | 单行 | 无 |
| 1280 + 侧栏展开 + 面板开 | 624 | 538 | 321 | 单行 | 无 |

**压力用例**（长项目名/长模型名 40 字 + 3 个附件 chip + 最宽权限档）：两档均 scrollW==clientW、单行。
**收起真触发**：880 侧栏折叠+面板开 ⇒ 主列 540 / 底栏 454（<520 阈值）⇒ 模型名 display:none、
图标显示、芯片 226→45px；权限芯片 143px 不收。读数取 computed style，不靠阈值猜。

取料教训：`.inspector-col` **折叠时仍在 DOM 且保留布局**（chrome.ts 用 inert 而非 display:none，
为了收起动画）。「元素存在」≠「面板打开」——第一轮就是这么误报的。正确判据：`!inert && width>0`。

#### 本轮未做 / 阻塞

- `composer-rework.test.tsx` **3 条红**：它是另一会话未提交的脏文件，按约定不改。业主已知，等通知。
  （其改动行 20-21 / 64-66 / 289，与本轮要改的 55-59 / 69-71 **不重叠**）
- `src/main/tool-gates.ts:93` 超时理由第二份真相：跨模块 + 解析耦合 + 模型行为，本轮未动（见 1.5-5）。
- cds-upstream-drift 2 条：本机 Claude.app 版本漂移，环境无关方案待业主拍板。



### 10.10 验收小修（2026-12-06）

**1）项目芯片可点性与截断。** 补下拉箭头（`.pp-caret`，两变体都有）。截断由固定 18 字符
（`middleEllipsis(label, 18)`）改为容器宽度触发：`min-width:0 + text-overflow:ellipsis`，
空间够就显完整名，放不下才截，完整名始终在 `title`。

**2）权限芯片同权重。** `.ctl` 补与模型芯片同款胶囊（描边 + `--bg-000` 底）；
非默认档加淡色底，色源走 `--color-mode-*`（自动=琥珀、完全允许=红）。
**首页深色边框实测不是自动聚焦**：`probe-home-focus.mjs` 读数显示冷启动直落首页时
`activeElement=BODY`、`:focus-visible=false`；那圈环是取证脚本「开弹层 → Escape 归还焦点」留的。

**3）右面板「第 1 轮」卡片折叠**：不是本轮改动。`ChangesPane` 默认展开**最后一轮**
（`turns[turns.length-1].round`）；权限取证段前移后多跑一轮，最后一轮变第 2 轮，第 1 轮自然收起。
**真实缺口仍在**：有「未验证」文件的早轮默认折叠，警告不显眼——与本轮无关，列入 §10.11 待办。

**4）Tab 键帽**：是「按 Tab 让 Cairn 提一个下一步建议」的键提示，显式开关已在桌面端存在；
出现条件另加 `suggestReady`（由 `buildSuggestContext(streamRows) !== null` 判，与建议生成同源）。

**5）880 首页气沟 24→16**：是窄窗断点生效的预期结果（≤920px 档），`probe-chin-worst-case` 实测 880=16px、1280=24px。

### 10.11 已知未解决问题（按优先级）

1. **cds-upstream-drift（已按 C 落地，2026-12-07）**：判卷只判仓内 vendored 与
   UPSTREAM.json 记录一致，不再读本机应用；同步是手动命令 `pnpm cds:sync`（不进 verify）。
   **发布前必做**见下方醒目章节。
2. **7 条证据章过期（cds-components / cds-parity / ime-guard / overlay-mutex /
   queue-key / p1-evidence-summary / p2-evidence）**：暂不处理，**基线不封**。
   等 UI 稳定、你试用完后统一重跑并提交新读数（2026-12-07 业主裁定）。
3. **未验证警告被折叠收起**：保持现状，留作待办，试用后再决定（2026-12-07 业主裁定）。
4. **失败分类改结构化原因码**：含 `src/main/tool-gates.ts:93` 超时措辞第二份真相
   （已决定不改那处字面量，见 §10.15）；渲染层分类靠匹配该子串，改结构化原因码是一次重构。
5. **进化/用量分组、15 处死规则、英文模式插件分类标签、暗色主题**：前几轮记下的待办，本轮未动。

已关闭（2026-12-07 业主裁定）：窄窗 375/560/720 取证 —— 低于窗口下限 880，不是真实场景，
从待办删掉（原因见 §10.16）。

### 10.17 试用反馈七项（2026-12-07）

业主试用后报的 7 项，每项一个 commit（`5226dc69` / `bc499422` / `0e35238d` /
`7af9ccf1` / `8b125945` / `09069972` / `d3df2706`），先复现再修，判卷读运行中的
computed 值或生效源码，删掉修复即红。

1. **思考行**：外层折叠本来默认收着，但内层 ThinkingLive 无 view 时默认展开且与正文同色。
   改：默认折叠、标题「思考过程」、展开体次要色 + 小一号 + 左细线（3px）。
   探针实测：textColor rgb(61,61,58)（text-300）、左细线 3px solid。
   工具簇沿用已有规则（失败行自动展开一次）。
2. **模型启用弹窗**：默认一行（开关 + 名称弹性吃满不截断 + 上下文 + 带单位价格 USD/M）；
   档位与首选收进「高级」展开，默认关；不支持思考的模型连高级钮都不显示；
   说明句只在顶部出现一次；加搜索框。原生 select 的取舍已写进 ui/SelectRow 注释
   （小尺寸内嵌弹窗里原生最稳，毛病在系统弹层本身，不在我们的样式）。
3. **保存与错误**：两个按钮改名——「保存密钥到钥匙串」（行标签「保存密钥」）、
   「保存供应商到工作区」（说明写清存去哪）。没打开项目时后者置灰并说明原因
   （hasWorkspace 一路透传）。IPC 错误人话化新模块 `ipc-error.ts`：
   工作区未知 → 「还没有打开项目」+ body/next，原文进 detail 折叠；
   认不出的 → fallback 标题 + 原文进详情。本表单 refresh/save 两路 catch 改走它。
   **全仓直出清单**：`err instanceof Error ? err.message` 共 147 处——本轮只修反馈点名的
   这条表单路径；其余分两类留待后续批次：有结构化载荷的（SettingsPanel.fail /
   chrome 的 setLastError，已有 ErrorStrip 折叠面）、toast 面（短句回执，原文进 console）。
4. **文件面板**：默认隐藏以 . 开头的条目（`visibleEntries` 纯函数），树头加
   「显示隐藏文件」开关；排序仍归后端 listDir（文件夹在前、名称序）；
   没选文件时预览区不渲染、树 flex 吃满（CSS `[data-has-preview]` 门控）；
   提示文案按实际布局改「在上方树里选一个文件」。
5. **建议行**：根因在数据源——WorkbenchView 把固定三行候选接回了流尾。
   改为空数组（projection 收到空候选即不渲染），词表与渲染点保留，
   恢复只需改回数组一处。判卷改为「候选为空」契约（接回即红）。
   探针实测：PostSendSuggestions present=false。
6. **提示条与旧词**：切权限两条落盘路径统一短句「已切换到{标签}」，不带 desc；
   NoticeStrip 时长 4000 → 2000。strings 里 guidedDesc/autoDesc/confirmDesc 的
   「出卡」改「高风险操作仍会先问你」（3 处）。**残留清单**（代码注释/内部词，非用户可见）：
   `strings.ts:649/661/663` 已改；`derived/trail.ts:202`、`workbench.ts:883`、
   `ChangeSummaryCard.tsx:120` 的「出卡」是代码注释里的说法（「有交付的轮出卡」），
   不上屏，留作内部词汇。
7. **渐隐细线**：查明是两个元素——`.gen-bar`（生成中跑马灯，在 .reading 列内渲染，
   最多覆盖列宽而滚动区是整窗宽）和 `.stream-fade-top`（滚离顶部时的边缘渐隐，同理）。
   改：gen-bar 上移到滚动容器第一层（列外、宽度 = 可见宽度）；fade-top 负边距拉满到列外缘。
   出现条件不变（生成中 / 滚离顶部才显形）。

**门禁**：3411 用例 / 7 失败 = 新增 0 + 持续 7（基线既有证据代次闸）。
typecheck ✓ / design-tokens ✓ / style-build ✓ / docs-check ✓。

### 10.16 最后一轮验收后（2026-12-07）

**1）cds-upstream-drift：方案 B/C 与推荐（只出方案，未动代码，等你拍板）。**

事实（现读 `vendor/cds-official/UPSTREAM.json`）：vendored 副本就是**从你本机
`/Applications/Claude.app` 的 app.asar 里抽的**——2026-11-19 抽的，`tokens.css` 是
asar 内嵌 vanilla 样式串的逐字节原样（962 个令牌声明），`components.css` 是从渲染层
CSS 里按 `[data-cds=...]` 选择器子集转录 + 两个机械变换后生成的。**没有手写改动**：
两个文件都标注「Do not hand-edit: re-extract」。所以「vendor 里有没有本机应用的内容」
的答案是：**有，全部来自你本机的 Claude.app 7.37095.0**。

分发判断（供你定，**不是法律意见**）：令牌名与数值是公开 UI 事实，UPSTREAM.json 里
已写明理由（互操作/一致性判卷）；字体**没有**进 vendor（Anthropic Sans/Serif 是
专有 woff2，仓里只用了 OFL 自有字体——这块是干净的）；组件 CSS 是逐条转录官方规则
的子集（60 组件/141 规则/449 声明）。要对外分发，需要你判断「转录官方样式子集」
在你的分发场景下是否可接受——仓内没有授权文件可以替你回答这句。

两案的差别只在「漂移时谁响、响在哪里」：

- **B（独立命令）**：把 drift 判卷从 `pnpm verify` 必过闸拿掉，改成单独命令
  `pnpm cds:drift`  informational 输出「本机上游 X 与仓内记录 Y 不一致」，
  不阻塞。代价：漂移**没人响**了——除非你记得跑。好处：verify 与本机软件版本脱钩。
- **C（仓内参照为准）**：drift 判卷不再读本机 asar，改判「vendored 与 UPSTREAM.json
  记录一致」（其实 cds-parity 已经在判这一半）；只有你主动执行「同步上游」
  （重跑抽取脚本 `--write` 落盘 + 更新 UPSTREAM.json）时才动记录。
  代价：**再也发现不了上游变了**——但这正是你现在的状态（vendored 停在
  7.37095.0，而本机已是 18.x），且没有假红。

**推荐 C（已于 2026-12-07 落地）。** 理由：B 的「不阻塞的提醒」在单人维护里等于没有——没人跑就没人响，
和现在静默漂移一样，只是多一个命令。C 把事实摆正：参照快照就是仓内那份，
要跟上游走是主动行为（跑一次抽取、审一次 diff、提交一笔），每一步都留痕。
本机装了什么版本与验证脱钩，符合你「不要让验证依赖我机器」的要求。
C 的落地是改 `cds-upstream-drift.test.ts` 的取料（不再读本机 asar）——一笔，
还没做，等你点头。

**2）窄窗 375/560/720：关闭。** 窗口下限是 880（`window-state.ts` 的 `MIN_WIDTH=880`
与主进程 `minWidth:880` 同口径），375/560/720 不是本应用能到达的窗口尺寸，
取证没有对应物。已从 §10.11 待办删除。

**3）以后不移动已有 tag。** `ui-batch2-done` 在上一轮被我 `-f` 移到了最后一轮收尾的
HEAD——你 2026-12-07 明确以后不要再这样。需要标记新状态时**新建 tag**。

## 发布前必做（对外分发 / 开源 / 商用前必须处理）

> **vendored 内容来自你本机 Claude.app 的 app.asar（2026-11-19 抽取），不是本仓自有设计。**
> 在对外分发、开源、商用之前，这一份必须先替换或取得授权——下面是需要处理的清单，
> 以及「替换成自有设计变量」的可行性评估（2026-12-07 实测）。

### 需要处理的清单

| 资产 | 规模（实测） | 来源 | 处理 |
|---|---|---|---|
| `vendor/cds-official/tokens.css` | 962 条令牌声明、679 个唯一令牌名、35,657 B，逐字节原样 | 本机 Claude.app 7.37095.0 的 app.asar 内嵌 vanilla 样式串 | 替换为自有令牌薄，或取得授权 |
| `vendor/cds-official/components.css` | 60 组件 / 141 规则 / 449 声明的子集转录（按选择器点名 `[data-cds=...]` 抽取 + `.cds-root→body[data-dsh-claude-style]`、`var(--cds-x)→var(--x)` 两个变换） | 同上（渲染层 CSS） | 替换为自有组件样式，或取得授权 |
| 强调色 `#d97757` | vendored 里挂在 `--clay` 上；我们自己两处定义也用了它（`tokens.css` 2 处、`cairn-theme.css` 6 处） | 与 Claude 品牌橙相同 | 换一个自有强调色（含上面两处自有定义，一并改） |
| `components.json` / `component-map.json` | 抽取清单 + 映射账（Cairn 自维护部分也有） | 转录产物 | 随上面两项一起处理 |
| logo / 图标 / 字体 / 文案 | 字体已核：**未进仓**（Anthropic Sans/Serif 是专有 woff2，仓里只用 OFL 自有字体） | — | 发布前再全仓扫一遍：品牌名、图标路径、文案字符串，确认没有来自该应用的 |

### 「替换成自有设计变量」评估（只出方案，未动代码）

**依赖面其实很窄——这层映射早就设计好了。** 实测（2026-12-07）：

- 我们自己的 36 个 CSS 文件读的是 **Cairn 语义变量**（`--bg-* / --text-* / --hairline…`），
  共 **1,850 处引用、31 个文件**——这些是自有令牌，不依赖 vendored 命名。
- vendored 的 679 个令牌名里，我们实际引用到的只有 **52 个**（其余 627 个没人读）。
- 唯一的桥是 `cds-adapter.css`：它 `@import` vendored 两份文件，再用
  `from var(--surface-1) h s l` 之类把 Cairn 三元组接到官方整色上——**61 条映射**。
- 组件侧：`components.css` 的 141 条规则只有在组件根写了 `data-cds="..."` 时才命中；
  全仓 53 处打标、21 个 tsx 文件。

**所以替换路径是现成的：只换 adapter 背后的数据源，调用点一个不动。**

| 步骤 | 做什么 | 工作量 |
|---|---|---|
| 1 | 写自有令牌薄：只写被引用的 52 个令牌名（其余 vendored 名可删） | 1 个文件，~52 条声明 |
| 2 | `cds-adapter.css` 的两行 `@import` 指向新薄；61 条映射不动 | 改 2 行 |
| 3 | `components.css` 的规则逐条改写成自有样式（或删除 `data-cds` 打标 + cds-components.css 的消费契约） | 141 条规则 / 60 组件——这是大头 |
| 4 | `#d97757` 换自有强调色（vendored 1 处 + 自有 8 处） | 全仓替换 9 处 |
| 5 | 删 `vendor/cds-official/` 目录 + 抽取脚本 + `cds:*` 命令 | 1 个目录 |

**步骤 3 是全部工作量。** 它分两种走法：
- **保留组件几何**：把 141 条规则转录成自有 CSS（值可保留——数值是事实，规则的
  组织方式是自己的）。要小心 `data-cds` 打标的 53 处与 `cds-components.css` 的
  消费契约变量（`--cds-message-bubble-*` 等在官方 CSS 里只有定义、没有消费点，
  Cairn 在自己 DOM 上消费）。
- **放弃几何对齐**：删掉 `data-cds` 打标与整条组件层，组件只走自有样式。
  视觉会变（气泡几何、控件尺寸），需要重新走一轮设计验收——这不是纯替换，是改版。

**替换后证据闸怎么处理：**
- `cds-upstream-drift`：随 vendor 一起删（参照快照不存在了）。
- `cds-parity`（画出来的颜色 = 官方档位）：**失去意义，删**。它判的是「渲染值 =
  官方值」，官方参照没了就没有对手。替换后改判「渲染值 = 自有令牌薄记录值」
  （等价于 design-tokens 闸已在判的东西）。
- `cds-components`（48/48 覆盖 + 真机几何）：48 条组件账随组件层删除/改写，
  判卷改判「自有组件样式表与 component-map 记录一致」或直接删除（按上面两种走法二选一）。
- 其余 7 个碰 vendor 的判卷（design-token-cycles / theme-contrast / tokens /
  cairn-theme / cds-pinned-baseline / cds-map-integrity）：逐个改读自有薄；
  pinned-baseline 这类「钉住上游值」的判卷**删**（钉的对象不存在了）。
- 证据目录（outputs/…）：按「证据代次」机制，替换那笔提交后重跑对应探针即可，
  不必在替换前为它们操心。

**一句话：令牌层替换是便宜的（1 个文件 + 2 行 import），组件几何层替换是设计工作
（141 条规则，需要重新验收视觉）。** 建议顺序：先换令牌薄 + 强调色（低风险、
立刻去掉 962 条令牌声明的发布风险），组件层留到有专门一轮再动。

### 10.15 最后一轮收尾（2026-12-06）

**1）首页/对话模式权限弹层：** 不再挖探针，由业主手动验证（探针连续三轮拍不出，
继续挖是浪费）。

**2）workbench.ts 行数（I4 帽 1200）。** 先查死代码：未用 import 0、未消费的返回键 0、
死局部 0、已删控件残留 0 ⇒ 无可删的活代码，只能纯搬移。
项目清单簇（三份清单 + 两个拉取器 + 两个开合口）搬进 `state/use-project-lists.ts`：
1210 → 1162 行。**截图零差异是实测的**：before/after 各拍 31 张 1280×900，
每张各拍两遍取噪声底噪，容差 8 下 30/31 张「无法解释差异 = 0px」，
剩 1 张 3px 落在同一处按钮字形抗锯齿上（RGB 差 ≤10，视觉完全一致）。
判卷：读「面」的锚点不受搬家影响，位置敏感锚点零改动。

**3）代提交那 21 项在飞改动**（分三块，各带白话说明）：事件类型分类闸（685eafa5）、
13 个判卷的否定断言改读全应用面（8e7ba2a4）、outputs 证据目录不提交。
随后单独一笔迁移 composer-rework 属于我们的 6 条红（15859510）：钉的是早已改掉的
旧形制（英文档位词、两枚 cell 的二级面板、180px 硬上限、粘贴截图菜单项、disabled 空态行），
按新契约更新，强度不降；顺带摘除 attachPaste 死键（中英）。

### 10.14 验收小修第二轮（2026-12-06）

**1）模型弹层去胶囊（computed 实测纠正）。** 上一轮「整行无框」声明在 styles.css 里、
被后载入的 model-menu.css 的 `.mp-pop .menu-item{border-radius:var(--radius-sm)}` 压住
（截图仍是胶囊）。本轮规则改写进真正生效的 model-menu.css：模型行无框/半径归零、勾靠行右端；
思考强度改连通分段（gap:0、共边、仅首尾圆角）；「管理模型」去胶囊。
实测：items radius 0px、segs 首 7px/中 0px、manage 0px。判卷改读生效文件。

**2）项目下拉。** 「最近环境」→「最近项目」（中英）；可见文案里项目语义的「环境」一并改名。
残留未改：contextPane 页签「环境」是技术名、envKeyHint「环境配置的密钥」语义正确。
当前项目加右端 ✓；项目行 pill 同样是双文件层叠问题，.pp-row 在生效侧归零；
顶栏芯片名来自 fixture projects.json 的注册记录名（真实项目走 environmentLabel 回落）。

**3）顶栏偏离徽标色点。** ModeDot 尺寸只在 .ctl/.perm-item 作用域，flag 内是 0 宽空 span。
session-header.css 补 7px 圆点尺寸；颜色走 --mode-* 与底栏芯片同一支（实测同色）。

**4）启动闪「未选模型」。** catalog 导出 providerInfoLoaded；未装载完时芯片显「读取中…」
中性占位 + title 同步，不下错误结论；写盘逻辑不动。判卷覆盖装载中/完成两态。

**5）样式构建闸。** verify 新增 ②b（vite build 过 lightningcss）；DESIGN §8.0 在案。
dist 此前过期靠证据章拦截、未冒充通过；dist 被 *-smoke.cjs 与生产壳共用。

**6）补拍（1280 面板开）。** 模型/项目/项目-git/任务权限/首页权限已发。
首页那张已确认是任务态误拍（chipText 自动模式 + 本任务权限标题），
首页真态需 activeId=null 时开权限（探针已改等新首页标志位）；
对话模式弹层本轮探针仍未能激活 fixture-perm-chat，如实缺席。

### 10.13 验收小修（2026-12-06 第二轮）

**1）浮层跨带互斥。** 真机探针实测是真问题：点开顶栏项目下拉再点模型弹层，项目下拉不收；
工具菜单、权限、+ 同理（点开 A 后 B 叠放）。根因是两份开合真相——Composer 走浮层槽，
顶栏项目下拉（第二批拆到顶栏后）在 WorkbenchView 自持，工具菜单在组件内自持。
修法：`OverlayLayer` 加 `project` 并归 `toolbar` 带；顶栏两层改受控投影；跨带通知双向
（Composer 层开 → 收顶栏两层；开工具 → 信号让 Composer 让路）。探针全序六步每步恰一层。

**2）模型弹层。** 思考强度加标题行；档位短词改中文 关/低/中/高/超高/最强（英文标准名保留在词表），
分段去截断。模型项显式钉整行（无框、选中只加底色+右端勾）。外圈粗黑边框查清：是全局
`:focus-visible` 中性环，鼠标点选不触发；探针里出现是因为 click 序列带了键盘焦点归还。

**3）底栏收起分级。** 固定 520px 一刀切藏名改为「先省略号缩、最后才藏名」：
≤520px 只藏 effort 尾段，模型名 min-width:0 + 省略号保底 8ch；≤380px 才退图标态。
880+面板开普通名仍显文字。

**4）项目下拉/工作树。** 入口改名「在隔离工作树中运行」；非 git 仓库时置灰 + 说明行；
失败横幅人话化（标题/body/next，git 原文进 detail 折叠）；fixture 种当前项目 + 两个最近项目。

**5）「setSettings 无工作区时被钳回 demo」——真实用户路径同样会中招（代码可证，非测试通路）：**
`applyPatch` 对「这次 patch 没带 provider/model、但盘上有值」的键，有意把**盘上原文写回磁盘**
（注释在案），所以**磁盘值不丢**；但内存缓存与 `get()` 返回的是校验后的回退值（demo/空），
于是当次启动的首页在「已装自定义没被认出」之前会显示「未选模型」，等工作区装载完成后
要等下一次列表刷新才回正。范围：仅「自定义 provider 的用户、且启动时工作区未就绪那一拍」；
内置 provider 不受影响（清单内恒放行）。本轮**只记录不改**，列入 §10.11。


### 10.12 取证补充（面板开 · 880/1280）

`probe-batch2-popovers.mjs`：880/1280 面板开，权限弹层三态（任务/对话模式/首页）右溢出全为负
（880 任务 −126、首页 −192；1280 任务 −469、首页 −188），不被右面板裁切。
模型三态：`hy4-flash-free`（业主指定名，已注册、友好名显示）、注册表外原始名（显示原名 + 未映射标记）、
40 字长名（菜单里截断）。产物在 `screenshots/batch2-popovers/`。坑位记在探针注释里。
