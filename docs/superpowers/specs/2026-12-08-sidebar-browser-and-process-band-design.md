# 侧栏浏览器与过程带重设计（2026-12-08）

> 状态：**设计稿，未动代码**。业主确认后才实施；批准 spec ≠ 批准提交。
> 范围：三批——A 侧栏浏览器面板（bug + 占比）、B 对话过程带整体重做、C 模型·思考档浮层。

## 0. 与既有设计稿的关系

- **取代** `docs/superpowers/specs/2026-12-07-tool-call-display-redesign.md` 的两处：
  1. §2.4「组标题 = 调用了 N 个工具 · M 次失败」——业主 2026-12-08 截图给的目标形态是**动作类型聚合的动词短语串**（「编辑了文件 读取文件 运行了命令」），不是计数。
  2. §8「不顺手重构过程带折叠与思考行」——业主本轮明确要「整个过程带」。
- **沿用**该稿仍成立的部分：§3 去厚度（展开体无边框无底）、§4 状态点四态、§2.3 行数截断 + 显式展开、官方 DOM 契约（`data-cds="TurnStatus"` / `TurnStatusStep` 形状不动）。
- 该稿 D1–D4 至今**未裁决**（代码里搜不到 `调用了` / `toolBlock` / `toolGroup.callCount`，DESIGN.md 与 PROGRESS.md 均无裁决记录），本稿在 §3.7 给出取值。

---

## 1. 已复现的事实

### 1.1 「浏览器放大后缩小不了」——根因已钉死

真实 Electron 探针（窗口 = 视口 = 1280×860，已加载页面，原生 WebContentsView 在场）：

| 状态 | `.pane-workbench` 计算值 | 还原钮 x |
|---|---|---|
| 放大前 | `position: relative; width: 367.85px` | 1213（窗口内） |
| 放大后 | `position: fixed; left: 260px; right: 0px; **width: 1280px**` | **1430（窗口外）** |

放大层比窗口宽 260px：`left: 260px` + `width: 1280px` 把 `right: 0` 挤掉（over-constrained，LTR 下 right 被忽略），右缘落在 x=1540。还原钮与 ⋮ 菜单在窗口外，`document.elementFromPoint` 返回 `null`——**鼠标点不到**。焦点在网页原生视图时 Esc 收不到按键（`PaneDock.tsx:884` 注释已自述），于是无路可退。

真凶：`components/context/context.css:33` 的 `.context-embedded-dock > .pane-workbench { width: 100% }`，与放大规则 `styles.css:4620` 的 `.pane-workbench[data-maximized="true"]` **同特异性 (0,2,0)**；context.css 由 `ContextPane.tsx` 懒加载注入，晚于 `styles.css`，故胜出。

判卷 `tests/browser-maximize.test.ts` 只钉 `position: fixed` / `left` / `right` / `z-index` 字面量，**没有一条钉「右缘不许超出视口」**，所以这个洞一直在。

### 1.2 右栏几何：官方比我们现在还窄

`outputs/claude-parity-reference-2026-11-29/official-geometry.json`：视口 1005 宽时，右侧 context 栏 **240px（23.9%）**。我们现在是 `minSize=340 / maxSize=460`（`WorkbenchView.tsx:1002`），1280 窗口下占 26.6%–36%。

⇒ **「严格按官方右栏比例」会让浏览器比现在更小**，与「浏览器显示太小」直接矛盾。业主 2026-12-08 裁定：官方 240 是**上下文栏**的官方几何，浏览器属工件面、官方无固定宽度证据，**不冒充 1:1**；改比例制（§2.3）。

左栏（会话列表）现状 `SIDEBAR_MIN/MAX/DEFAULT = 240/368/260`（`state/chrome.ts:36-38`），默认 260 = 官方真值，**本轮不动**。

### 1.3 过程带现状

- 已有簇机制：连续 tool 行收进 `.toolcluster`（`Stream.tsx` 的 `renderRows` / `flush`），`ToolCluster` 在 `Stream.tsx:315`。
- 摘要行文案是「N 次工具调用 · M 次失败」；展开体里每条调用是一整行 `ToolRow`（含命令 / 原始参数 / 输出）。
- **没有**：左竖轨、子项紧凑行、「再显示 N 个」、hover 预览卡。
- `+N −M` 行数不在事件面，要走 `changeDiff` 懒加载（`change-diff-state.ts:26`）。
- 动词词表已有：`derived/tool-verbs.ts`。

### 1.4 模型·思考档现状

`components/thinking-levels.ts` 六档（off/low/medium/high/xhigh/max），文案「关/低/中/强/超高/**最强**」（`strings.ts:611-617`）。UI 是 `mp-effort-seg` **分段控件**，无滑块。截图里的「Max + 滑块 + 型号行」**不是现有界面**，业主裁定按**目标形态**做。

---

## 2. 批次 A：侧栏浏览器面板

### 2.1 放大层几何（修 bug）

- `.pane-workbench[data-maximized="true"]` 显式声明 `width: auto; max-width: none;`，使 `left` + `right` 重新决定宽度。
- 新增判卷（`tests/browser-maximize.test.ts`，**不删旧断言**）：
  - 放大态计算宽度 = 视口宽 − `--pane-max-left`（读运行中的 computed，不是 CSS 文本）；
  - 还原钮 `getBoundingClientRect().right <= window.innerWidth`。
- **两处都造红**：把 `width: 100%` 那条放回去、或删掉 `width: auto`，判卷立刻红。

### 2.2 Esc 转发（退路加固）

- 主进程 `browser-host.ts`：每个 view 的 `webContents` 挂 `before-input-event`，**仅在放大态期间**把 `Escape` 推给所属窗口的渲染层（新增 channel，域归属按 `channels.ts` 既有口径）。
- 渲染层收到后走既有让路规则（模态面 / 仍开着的浮层 / 焦点所在自持控件优先），没人接才还原。
- **已知代价**：放大态下网页自己的 Esc 行为会被抢（网页内浮层关不掉）。业主 2026-12-08 已知悉并接受——放大态「回不去」是更严重的问题。

### 2.3 右栏宽度改比例制

```
ratio ∈ [0.24, 0.50]          // 落盘键 cairn.inspector.ratio
default  = 0.24               // 官方右栏比例
px(ratio, W) = clamp(round(W * ratio), 340, round(W * 0.5))
```

- 拖拽域 = `[340, round(W * 0.5)]`，随窗口宽实时重算（窗口 resize 时按当前 ratio 重新落位，不夹回旧像素）。
- **窄窗边界**：`round(W * 0.5) < 340` 时 clamp 上下界会反转 ⇒ 该宽度下**检查器不展开**（沿用既有让位与 `styles.css:4928` 的窄窗隐藏），不出现负宽。
- **默认值的实际后果（须知悉）**：`default = 0.24` 在 `W < 1417` 时被 340 下限吃掉 ⇒ 1280 窗口的默认宽度**仍是 340px，与现状相同**。「太小」在默认态下不变小、也不变大，只有「拖到一半」与「放大铺满」两条路能变大。若要默认就更大，需把 default ratio 抬高（见 §7 待确认点 5）。
- 旧键 `cairn.inspector.width`（像素）做一次性迁移：`ratio = clamp(oldPx / W, 0.24, 0.50)`，迁移后删旧键。
- 窄窗让位沿用既有 `INSPECTOR_SIDEBAR_COLLAPSE_BELOW = 764`（先收左栏再展开检查器）与 `INSPECTOR_AUTO_OPEN_MIN = 1600`。
- 放大钮保留，语义改为「铺满工作区」（§2.1 修好之后它才是安全可逆的）。
- 判卷：钉公式、夹取域、迁移规则；`tests/interaction-deadends.test.ts:141-153` 钉的是**左栏** 240/368/260，**不动**。

### 2.4 批次 A 不做

- 不动左栏宽度；不改原生视图遮挡机制（`native-view-occlusion.ts`）；不动浏览器站点授权闸。

---

## 3. 批次 B：对话过程带（整体）

### 3.1 摘要行

- 文案 = **动作类型聚合的动词短语串**，按簇内首次出现序去重，最多 3 类，超出补「等 N 类」。
- 类别映射（纯函数，落 `derived/`，可判卷）：

| 类别 | 工具 | 短语 |
|---|---|---|
| 编辑 | `edit_file` / `write_file` / `apply_patch` | 编辑了文件 |
| 读取 | `read_file` / `read_doc` / `read_image` | 读取了文件 |
| 命令 | `run_shell` | 运行了命令 |
| 搜索 | `grep` / `glob` / `tool_search` / `web_search` / `search_history` | 搜索了内容 |
| 网页 | `browser_*` / `web_fetch` / `web_doc` | 查看了网页 |
| 子助手 | `spawn_agent` / `send_agent` / `wait_for_agents` / `cancel_agents` | 派出了子助手 |
| 其它 | 未归类 | 回落 `toolVerb(tool)` |

- 短语之间**连写无分隔**（按截图）。见 §7 待确认点 1。
- 图标：取簇内**首类**的代表图标（编辑=铅笔、读取=书、命令=终端、搜索=放大镜、网页=地球、子助手=用户组）。
- 右侧 chevron 展开；失败/运行中仍走既有状态点与失败一句人话（§3.7 D1/D2）。

### 3.2 子项行（展开体）

每条调用一行紧凑子项，点击才展开原始输入/输出（沿用旧稿 §2.2 的「输入 / 输出」分区与去厚度）：

| 类型 | 行文案 | 右侧 |
|---|---|---|
| 编辑 | `已编辑 {basename}`（文件名可点开） | `+N −M` |
| 读取 | `已读取 {basename}` | — |
| 搜索 | `已在 {范围} 中搜索"{词}"` | — |
| 命令（成功） | `{命令原文}`，mono，超长截断 | — |
| 命令（失败） | `命令执行失败 ({命令原文})` | 失败色 |
| 其它 | `{动词} {summary}` | — |

- **`+N −M` 未就绪时不显示数字**——不编数。数据源 `changeDiff` 懒加载，就绪后补。
- 行内一律单行截断（`text-overflow: ellipsis`），完整内容在点击展开体与 hover 卡里。

### 3.3 左竖轨

- 展开体左侧一条 1px `--hairline` 竖轨，**只在展开的工具簇内部**，类名 `.toolgroup-rail`。
- **不碰** `.reading::before/after`、**不用** `--rail-line` / `--rail-node` 令牌 ⇒ 不触 ADR 0008 判卷 ⑤。
- 新增判卷：「竖轨只许出现在展开的工具簇内」（把线画到阅读列上即红）。

### 3.4 「再显示 N 个」

- 簇内子项 > 8 条时默认只渲染前 8 条，其余收进按钮：`再显示 {n} 个文件`（按簇内主导类型换词：文件 / 命令 / 搜索 / 子项）。
- 纯函数 `deriveVisibleChildren(rows, limit)`，判卷可钉。

### 3.5 折叠行 hover 预览卡

- 折叠态 hover 300ms 出卡：标题 = 首条子项的完整文案，正文 = 前 3 条子项完整文案（行内被截断的部分）。
- **不编造摘要**——我们没有「意图」数据，卡片只展示已有内容。
- 卡片用既有 popover 词汇（`.pop-rd`），不新增浮层机制；截图里右侧的书签图标我们没有对应功能，**不做**。

### 3.6 思考行 / 状态行 / 交付卡

- **思考行**：与工具簇同一语言（图标 + 一句话 + chevron），展开体挂同一根竖轨。现状「默认折叠 / 标题『思考过程』/ 展开体次要色 + 3px 左细线」（DESIGN.md §10.17.1）**保留**，仅把 3px 细线与工具簇竖轨统一（见 §7 待确认点 2）。
- **状态行**：保持单行纯文本，不加图标（截图形态）。
- **交付卡**：**不动**（680 列契约 + 悬停预览判卷 ⑩）。

### 3.7 旧稿 D1–D4 取值

| # | 决策 | 本稿取值 |
|---|---|---|
| D1 | 失败用红还是琥珀 | **红**（`--color-danger-ink`），需改 2 条判卷断言 |
| D2 | 耗时位置 | **推到行末**（左内容右时长） |
| D3 | 截断行数 | 输出 **12 行**；子项列表 **8 条** |
| D4 | 统一工具图标 | **统一**，下沉到 `derived/tool-icons.tsx` |

### 3.8 批次 B 判卷与验证

- 必跑 `pnpm --dir apps/desktop verify`（DESIGN.md §8.2：动渲染结构必须跑桌面全量）。
- 受影响判卷：`tool-rows` / `tool-disclosure` / `tool-command-row` / `tool-cluster-stats` / `stream-process` / `process-fold` / `r1-stream-surfaces` / `tool-lifecycle` / `tool-row-summary` / `conversation-rail`。
- 判卷编辑纪律：**不删用例、每文件 `expect` 计数不降、不把严格断言改松**；任何无法证明「不是弱化」的改动要在报告里点名。
- 真机取证：折叠态 / 展开态 / 长列表 / 失败 / 运行中 / hover 卡 × 亮暗两档。

---

## 4. 批次 C：模型·思考档浮层

### 4.1 目标形态（按截图）

- 浮层卡：左 = 思考图标；中上 = **当前档位名**（强调色）；中下 = **型号 + chevron**（点开选型号）；右 = 重置钮（回该模型缺省档）。
- 下方一条**滑块**：刻度点 = 该模型声明支持的档位集合（未声明的不画点），已选段强调色，拇指可拖可键盘。
- 无障碍：`role="slider"` + 左右键 + `aria-valuetext` = 档位词；重置钮有 `aria-label`。

### 4.2 与现状的差异

- 思考档从 `mp-effort-seg` 分段控件 → 滑块；档位名与型号从「触发芯片 + 菜单」→ 同一张卡内两行。
- **只改形态，不改词**：最高档仍显示「最强」，**不改成 Max**（词表是中文，且 `strings.ts` 有死键棘轮）。见 §7 待确认点 4。

### 4.3 判卷

- 先查 `mp-effort-seg` 相关判卷（`ModelPicker` / `ModelMenu` / `probe-model-popover-computed`），按「不删用例」纪律改。
- 新增：滑块刻度 = 模型声明档位集合；未声明档位不画点；`aria-valuetext` 非空。

---

## 5. 交付顺序与验证

1. **A**（浏览器面板）→ 2. **B**（过程带）→ 3. **C**（模型浮层）。每批一个 commit，一批一个问题。
2. 每批完成前：`pnpm --dir apps/desktop verify`；A 批另跑真机探针（放大 / 还原 / Esc 转发 / 三档宽度 / 窗口 resize 后落位）。
3. 改文档后跑 `pnpm docs-check`；核心套件（`pnpm test`）本轮不涉及。
4. 报告口径：实际跑的命令、真实断言数、失败/跳过/未验证项；证据覆盖工作树还是提交要写明。

---

## 6. 明确不做

- 不改事件投影与数据模型（`src/events`），不改工具动词语义，不改词表语言。
- 不动左栏宽度（240/368/260 已是官方 260 档）；不动暗色主题；不做逐行入场动画。
- 不新增依赖。

---

## 7. 待业主确认（实施前）

1. 摘要行短语之间**连写无分隔**（按截图），还是加一个窄空格？
2. 思考行展开体的 **3px 左细线**（§10.17.1 刚落地）是否统一成工具簇那根 1px 竖轨？
3. 放大态 Esc 转发会**抢走网页自己的 Esc**（网页内浮层关不掉）——已知悉并接受？
4. 批次 C **只改形态不改词**（保持「最强」而非 Max）——接受？
5. 默认宽度：`default ratio = 0.24` 在 1280 窗口下被 340 下限吃掉，**默认态与现状一样小**。是否把 default ratio 抬到 0.32（1280 → 410px）或 0.36（1280 → 461px）？
