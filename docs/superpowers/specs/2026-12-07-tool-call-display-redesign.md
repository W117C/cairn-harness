# 工具调用展示重设计（2026-12-07 业主指定 · 待确认）

> 状态：**设计稿，未动代码**。业主确认后才实施。
> 目标：把工具调用的展示改成接近 Claude 桌面端的形态——一行摘要、点击展开、输入/输出分区、输出可截断可展开、连续调用合并成一组、去厚重边框与大色块、状态用小圆点，失败才用醒目红色，全部沿用 `tokens.css` 既有变量。

---

## 1. 现状（实测，不是印象）

渲染面分两处，都在 `apps/desktop/src/renderer/`：

| 位置 | 职责 |
|---|---|
| `components/Stream.tsx` → `ToolRow` / `ToolCluster` | 结构：单行头 + 展开体 + 簇标题 |
| `styles.css`（`.tool-head` / `.tool-body` / `.kv` / `.tool-cmd`） | 单行与展开体的底色、边框、代码块 |
| `components/stream-process.css`（`.toolcluster …`） | 簇标题、簇体、失败摘要 |

实测到的六处与目标相悖：

1. **展开体是张卡**：`border: 1px solid var(--hairline)` + `background: hsl(var(--bg-100))` + `padding: 10px` + `border-radius`。画布本来就是 `bg-100`，这张卡等于在一张纸上再糊一张纸。
2. **代码块底重**：`.kv pre` 用 `bg-300`，在 `bg-100` 卡上是第三层底；`.tool-cmd` 又自带 `1px` 边框 + `bg-100`。一次展开里有三层底、两道框。
3. **输出是内滚动**：`max-height: 240px; overflow: auto`。它把页面撑到 240px 高，同时给读者一个需要二次滚动的小窗——两件事都做了，都没做好。
4. **输入/输出没有分区**：`原始参数（JSON）` / `返回内容` 两个小标挂在 `.kv` 里，靠 margin 区分；命令又另起一排在最上面。命令、参数、输出三块内容没有统一的结构。
5. **失败是琥珀不是红**：`.glyph.failed` 与 `.tool-group-failure` 都是 `hsl(var(--color-risk))`（琥珀 = warning 档），不是红色。
6. **状态与工具身份混在一枚图标里**：`ToolGlyph` 画的是**状态**（勾/叹号/加载格），**工具类型**（终端/文件/网页）在这条行上完全没有体现。

已经做对、这一轮要保住的：

- 已有簇机制：连续 tool 行自动收进一个 `.toolcluster`（`Stream.tsx` 的 `renderRows` / `flush`）。
- 已有 `TOOL_VERBS` 中文动词层（`derived/tool-verbs.ts`）：**不暴露实现名**，`run_shell` 显示成「运行」。
- 已有真实耗时（`formatDuration`）与运行中实时秒表（`LiveToolDuration`）。
- 已有短纯文本 vs 代码块的分档（`derived/tool-output.ts` 的 `isPlainShortOutput`）。
- 已有官方 DOM 契约：`data-cds="TurnStatus"` / `data-cds="TurnStatusStep"`（`components/conversation/OfficialTurnStatus.tsx`），改结构时不能破。

---

## 2. 目标形态

### 2.1 折叠态（默认）

```
▸ ⌨  运行 pnpm vitest run --reporter=dot                    ●  2.4s
   ⛁  读取 tests/profile.test.ts                              ○  120ms
   ✎  写入 docs/test-notes.md                                 ●  38ms
```

| 位 | 内容 | 令牌 |
|---|---|---|
| 箭头 | 展开/收起，`ChevronRight` 10px，旋转 90° | `--text-400` |
| 图标 | **工具类型**（终端/文件/网页/搜索/时钟…）14px | `--text-400` |
| 名字 | 中文动作词（运行 / 读取 / 写入）+ 关键参数摘要 | `--text-000` / `--text-200` |
| 状态 | 6px 圆点 | 见 §4 |
| 耗时 | `2.4s`，tabular-nums | `--text-400` |

**实现名不出现**——这是既有口径（`ApprovalCard` / `DESIGN.md` 都在守），「工具名」= 中文动词。

**成功不留痕**：静息即成功，状态位是一枚灰点，不写「成功」两个字。失败/运行中才给文字（见 §4）。

### 2.2 展开态（点某一行）

```
    ▾ ⌨  运行 pnpm vitest run --reporter=dot              ●  2.4s

      输入
        $ pnpm vitest run --reporter=dot
        ▸ 查看原始参数

      输出
        ┌──────────────────────────────────┐
        │ 42 passed (2.1s)                  │  ← mono，淡底
        └──────────────────────────────────┘
        展开全部
```

- **分区**：输入 / 输出两块，小标 `--fs-caption-2xs` + `--text-400` + uppercase（沿用既有 `.kv .k` 写法）。这两块是**结构分区**不是重复解释，所以保留。
- **无卡**：展开体没有边框、没有底色、没有圆角框，只有留白分隔（`--turn-gap` 档）。
- **代码块**：mono（`--mono` / `--fs-code`），淡底 `--evidence-surface`，无边框。
- **命令**：单独一行 `$ cmd`，mono，无底无框（它已经在「输入」里，不再另起一排卡）。
- **原始参数**：默认收起（沿用现有 `<details>`），标题「查看原始参数」。

### 2.3 截断与「展开全部」

| 位置 | 判据 | 行为 |
|---|---|---|
| 输出 | 行数 > 12 | 只渲染前 12 行 + 底部「展开全部」按钮；点击后渲染全文 |
| 原始参数 JSON | 行数 > 12 | 同上 |

**取消内滚动**（去掉 `max-height: 240px; overflow: auto`）。行数截断 + 显式按钮，比内滚动小窗更符合「不要把页面撑得很长」——页面高度由用户点不点决定，不由容器高度决定。

「展开全部」按钮：ghost 文字按钮，`--fs-caption-sm` / `--text-400`，hover `--text-000`。

### 2.4 合并成组

```
▸ ⚙  调用了 7 个工具 · 1 次失败                          3.1s
```

- 标题：`调用了 N 个工具`（业主原话）；有失败时追加 ` · M 次失败`（既有格式保留）。
- 组体展开 = 列出 §2.1 的各行；每行再各自可展开。
- 组体左侧缩进保留（`--hairline` 竖线），但竖线不再承担边框职责。

---

## 3. 去掉的厚度（逐项对照）

| 现状 | 改成 | 理由 |
|---|---|---|
| `.tool-body` 1px 边框 + bg-100 底 | 无边框、无底 | 画布已是 bg-100，卡是多余的纸 |
| `.kv pre` bg-300 | `--evidence-surface`（bg-200） | 降到证据块那一档，与门卡/文件回执同族 |
| `.tool-cmd` 1px 边框 + bg-100 | 无边框无底，mono 文本行 | 命令已是「输入」区的一块 |
| `.tool-body` padding 10px | `--pad-sm` 档留白 | 靠留白分区，不靠框 |
| 状态字形 20px 图标格 | 6px 圆点 | 一行里不需要一个 20px 的格 |

**保留**：mono 代码块底色（没底 mono 会和正文糊在一起）、簇体左侧竖线（层级线索）、`.tool-output-plain` 的「短纯文本穿正文外衣」规则。

---

## 4. 状态与颜色

### 4.1 状态位

| 状态 | 圆点 | 附带文字 | 令牌 |
|---|---|---|---|
| 成功 | 实心 6px 灰点 | — | `--text-400` |
| 运行中 | 6px 呼吸点（CairnLoader 同款语言） | 「运行中」淡标签 | 点 `--color-run` / 字 `--color-run-ink` |
| 失败 | 实心 6px 红点 | 「失败」淡红标签 | 点 `--color-danger-ink` / 标签底 `--semantic-danger-surface` |
| 未收到结果 / 状态未知 | 空心 6px 灰点 | 「未收到结果」淡标签 | `--text-400` |

运行中圆点用呼吸（`--t-breathe`）而不是旋转——思考行已经是这个语言，两套加载语言会让人以为是两种状态。

### 4.2 失败用红（**决策点 D1**）

现状失败是**琥珀** `--color-risk`。业主要「失败才用醒目的红色」。

- **方案 A（推荐）**：失败改真红 `--color-danger-ink`（亮色 `red-450` 系、暗色自动翻到亮红档）。需更新两条判卷：`tests/tool-rows.test.tsx`（`.glyph.failed` 颜色 + 「不得含 danger」）与 `tests/design-minimal.test.tsx`（`.tool-group-failure` 颜色，注释写「必须仍危险色」）。
- **方案 B（保守）**：保留琥珀，只把状态表达从「图标 + 文字」换成「圆点 + 淡标签」。零判卷冲突，但与业主原话不符。

其余语义色不动：成功不绿（灰点足矣）、运行中琥珀是既有 `--color-run` 档。

### 4.3 令牌清单（全部现成，**不新增颜色令牌、不写死颜色**）

```
状态点成功   hsl(var(--text-400))
状态点运行   hsl(var(--color-run))
状态点失败   hsl(var(--color-danger-ink))
失败标签底   hsl(var(--semantic-danger-surface))
运行中标签字 hsl(var(--color-run-ink))
代码块底     hsl(var(--evidence-surface))
分区小标     hsl(var(--text-400))
输出正文     hsl(var(--text-200))
辅助/耗时    hsl(var(--text-400))
主文字       hsl(var(--text-000))
```

---

## 5. 决策点（需业主拍板）

| # | 决策 | 推荐 | 影响 |
|---|---|---|---|
| **D1** | 失败用红还是留琥珀 | **红**（`--color-danger-ink`） | 改 2 条判卷断言 |
| **D2** | 耗时留在摘要右边（现状）还是推到行末 | **推到行末**（Claude 是左内容右时长；现状贴摘要右侧是「防表格行」的旧裁决） | `.tsum` 的 `flex: 0 1 auto` 判卷要改；行宽不再随摘要长度跳变 |
| **D3** | 截断行数 | **12 行** | 阈值可调 |
| **D4** | 是否顺手统一 `ApprovalCard` 的工具图标 | **统一**（下沉到 `derived/tool-icons.tsx`） | 两处工具图标现在是两份真相 |

D2 说明：`.tsum` 现状 `flex: 0 1 auto` + 耗时紧跟摘要，是 2026-10-20「一行一步，不要像表格行」的裁决。推到行末是 Claude 的形态，代价是长摘要时耗时不再紧随其后。两者不能同时满足。

---

## 6. 改动清单

**派生层**
- 新增 `derived/tool-icons.tsx`：工具 → lucide 图标映射（终端 / 文件 / 网页 / 搜索 / 时钟 / 列表 / 记忆 / 问号…）。
- 扩展 `derived/tool-output.ts`：加「按行数切分 + 是否超限」（纯函数，判卷可钉）。

**组件层**（`components/Stream.tsx`）
- `ToolRow`：头里换成「类型图标 + 动作词 + 摘要 + 状态点 + 耗时」；展开体重排成「输入 / 输出」两块；输出按行截断 + 「展开全部」。
- `ToolCluster`：组标题文案改「调用了 N 个工具」；状态点按组内最坏状态取值。
- `OfficialTurnStatus` 不动（官方 DOM 契约：`TurnStatusStep > div:first-child` 的首层 div 形状保持）。

**样式层**
- `styles.css`：`.tool-body` 去框去底；`.kv pre` 底改 `--evidence-surface`、去 `max-height/overflow`；新增 `.tool-block`（输入/输出分区）、`.tool-code`、`.tool-more`（展开全部）、`.tool-dot`（状态点）。
- `components/stream-process.css`：`.toolcluster` 簇标题与簇体跟上新形态。

**词表**（`strings.ts`）
- 新增：`toolGroup.callCount`（"{n} 个工具"）、`toolBlock.input` / `toolBlock.output`、`toolBlock.showAll` / `collapseAll`、`toolGroup.statusRunning` / `statusFailed` / `statusNoResult`。
- 沿用 `STR.toolGroup.*` 既有失败文案。

**判卷**
- `tests/tool-rows.test.tsx`：更新 `.glyph.failed` 颜色断言（若 D1 选 A）；`.tool-head` inline-flex / 不通栏 / 悬停淡底三条**保持**。
- `tests/design-minimal.test.tsx`：更新 `.tool-group-failure` 颜色断言（若 D1 选 A）。
- `tests/stream-process.test.tsx`：簇体 grid-rows 过渡、`tool-group-failure` clamp、`glyph` 背景透明等断言**保持**。
- `tests/conversation-rail.test.tsx`：`.toolcluster` 的 `margin: var(--turn-gap) 0 0 0`、不含 `--rail-gutter` **保持**。
- 新增断言（不删旧）：展开体无边框无底、输出 >12 行才出「展开全部」、状态点四态取值、簇标题文案。

---

## 7. 验收

1. `pnpm --dir apps/desktop verify` 全绿（DESIGN.md §8.2：动渲染结构必须跑全量套件）。
2. 无头 Chrome + CDP 截图取证（项目既有法，见 `DESIGN.md` 与记忆里的 CDP 流程）：亮/暗 × 宽窄两档，覆盖「折叠态 / 展开态 / 长输出 / 失败 / 运行中 / 簇」。
3. 人工核对四条：
   - 折叠态一行不超过 32px 高，不撑页面。
   - 展开态没有边框、没有大色块，代码块是唯一有底的面。
   - 长输出默认只 12 行，页面不被撑高；点「展开全部」才变长。
   - 失败是红点 + 红标签，成功无文字标签。

## 8. 明确不做

- 不改工具动词表语义、不改数据模型、不改事件投影。
- 不做逐行入场动画、不引入新依赖。
- 不动审批卡（`ApprovalCard`）除 D4 外的任何行为。
- 不顺手重构过程带折叠（`ProcessFold`）与思考行——它们是另一种层级，本次不动。
