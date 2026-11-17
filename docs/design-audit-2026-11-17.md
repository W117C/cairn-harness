# 桌面端设计全面体检与 v4 收敛（2026-11-17）

状态：**已实施，判卷绿；真机观感待业主验收**。本轮只改桌面端设计层与对应判卷，
未动核心行为契约。

## 0. 一句话结论

问题不是「某一处不好看」，而是**三层设计系统同时生效后失去了单一刻度**：
Cairn 自有 tokens → DSH 皮肤（`dsh-claude-style.css`）→ 官方 CDS adapter
（`cds-adapter.css`）三层依次覆盖，最终形成了 17 种字号、7 种内容列宽、4 套页头、
4 档浮层圆角、3 套 elevation、2 套 toast。界面里还有一批「说的和事实不符」的缺陷：
首屏假空态、写了类名却没有样式的错误提示、引用了从未定义变量的团队/壁纸窗格、
被挤成竖排的检查器页签、2.27:1 的代码块头、全应用 3.5:1 的次级文字。

本轮按**官方 Claude Design System 的六档字号（12/13/14/15/16/22）**做单一刻度，
把宽度、圆角、阴影、对比度、靶面各自收敛到一张表；结构性缺陷逐条修掉。
改后量化读数：字号 17 → 12 档、33 个面 **0 条对比度失败**、内容列宽 7 → 4 档、
检查器页签 28×47 → 40×26 / 52×26、首页输入卡从 y=260 落回 y=332。

## 1. 方法与证据边界

- **量化探针**：新增 `apps/desktop/scripts/design-probe.cjs`（真 Electron + 画廊桩，
  离屏 1440×900），逐面读 computed style：字号/字重/行高/颜色/对比度/圆角/阴影/
  背景/边框/内距/控件靶面/横向溢出/裁切/重复文案/强调色落点。
  产物 `apps/desktop/outputs/design-probe-2026-11-17/summary.json` + 33 张 PNG（未入库）。
- **三份只读代码审计**：设置 17 分区、会话与外壳、目的地页/窗格/浮层。
  每条结论带 `file:line`；「刻意 / 漏掉」以注释、判卷名与 git 历史为依据。
- **截图基线**：`apps/desktop/outputs/design-audit-2026-11-17-before/` 42 张（改前）。
- **边界（诚实登记）**：当前模型不能读图，视觉判断全部来自几何/字号/对比度读数；
  最终「好不好看」仍需业主看真机。截图是版式证据，不代替交互与字体渲染验收。

## 2. 基线问题总表

### P0（正在生效的破面）

| # | 问题 | 证据 | 刻意/漏掉 |
|---|---|---|---|
| 1 | **全应用次级文字 3.5:1**。`--text-400` 被 CDS adapter 接到官方 `--text-muted`（neutral-400 #898781），暖底上只有 3.4–3.5；时间戳、耗时、过程细项、空态说明全落在这一档。`tokens.test` 只读 `tokens.css`，adapter 层不在被测文本里 ⇒ 判卷假绿。 | `cds-adapter.css:55`；`vendor/cds-official/tokens.css:646`；probe 改前 02/03/04 各 9–13 条、插件 4–8 条、窄窗 9 条 | **漏掉**（且被测试掩盖） |
| 2 | **亮色代码块头 2.27:1**。`.md-code-head .lang` 与 `.md-copy` 用 `--gray-300`（深色码面档），2026-11-06「统一证据面」把底色改回浅色时只修了 `pre`，没修头部两枚灰。 | `styles.css:2771/2776`；probe 02/03/04/32/33 全部命中 | **漏掉**（半修） |
| 3 | **检查器页签竖排**。`.isp-tab` 没有 `white-space: nowrap` / `flex: none`，被同排两枚 24px 图标钮挤到 28px，CJK 标题折成两行。 | probe 改前 `改动` 28×47、`时间线` 28×67；`styles.css:2911-2912` | **漏掉**（无注释、无判卷） |
| 4 | **插件「已安装 / 可更新」用空态冒充加载态**。`installedStatus` 初始 `loading`，但没有 loading 分支，首屏直接写「还没有插件」。 | `PluginInstalled.tsx:124`；`plugins-marketplace.ts:196` | **漏掉**（发现视图有骨架屏作对照） |
| 5 | **团队页没有页骨架**。17 个分区里唯一没有 `SettingsPage`/`.ss-page` 的页：没有 h1、内容吃满 `.sp-body` 宽度、行控件被拉到窗口右缘。 | `SettingsPanel.tsx:760`；`TeamSection.tsx:166` | **漏掉**（无注释、无判卷） |
| 6 | **`.ss-note` 类不存在**。关于页运行诊断失败时渲染 `class="ss-note err"`，全仓 CSS 零命中 ⇒ 错误提示是无色无框的裸 div。 | `AboutSection.tsx:374` | **漏掉**（`sp-note` 笔误） |
| 7 | **团队窗格与壁纸选择器引用从未定义的 token**：`--foreground` / `--muted-foreground` / `--primary` / `--destructive` / `--card` / `--border` / `--radius` / `--danger-000`。计算值阶段失效回落 inherit ⇒「你 vs agent」的颜色区分实际不存在，壁纸目录没有边框/底色。 | `panes/team-pane.css:20,79-86,99-106`；`wallpaper.css:207-217` | **漏掉**（文件头还写着「零字面色值」） |
| 8 | **语义色直接当正文**：`--color-risk` / `--color-wait` 在 bg-300 上 4.31 / 4.35:1；同族已有 `*-ink` 档却只有 4 处在用。 | `styles.css:338,843,1803,2053,2736,2738,3870,3877` 等 | **漏掉**（ink 范式未推广） |
| 9 | **首屏构图「上挤下空」**：`.empty-tail` 是唯一可伸缩子项（flex 2.5）⇒ 全部自由空间被底带吃掉，输入卡被顶到 y=260（900 高窗口），下方连续空带约 300px。注释写的是「顶层空档 s、底带 2.5s」，但顶层没有占位。 | probe 改前 `01-home`；`styles.css:1059-1065` | **刻意意图 + 漏掉实现** |

### P1（同一语义的第二份实现）

| # | 问题 | 证据 | 刻意/漏掉 |
|---|---|---|---|
| 10 | **页标题三档**：目的地 24 / 设置 26 / `.ss-title` 基础 28。 | `styles.css:4010`、`settings-refinement.css:21`、`styles.css:2230` | 26 被 `settings-ui` 判卷钉住 ⇒ **刻意保留的错误**；本轮统一到 22 |
| 11 | **内容列宽七档**：640 / 800 / 860 / 880 / 960 / 1040 / 1080；同一 `SkillsPane` 在目的地 960、在设置里 640。 | `styles.css:2583,2585,4276,4278`；`settings-refinement.css:16`；`plugins.css:8` | 设置三档有注释（刻意）；1080/880 无出处（漏掉） |
| 12 | **四套页头**：`SettingsPage` / 演进页手抄 `ss-head` / 用量页 `ud-header` / 团队页无。吸顶、标题字号、内容列宽各走各的。 | `settings-ui.tsx:6`；`EvolvePanel.tsx:119`；`UsageSection.tsx:102`；`SettingsPanel.tsx:760` | 演进页手抄有注释（刻意但脆）；用量/团队**漏掉** |
| 13 | **MCP/Hooks 双层标题**：页 h1「MCP 服务器」+ 列表 h2「服务器清单」，后者还接管焦点。 | `integration-ui.tsx:94`；`SettingsPanel.tsx:740` | **漏掉**（段标题判据只扫 `SettingsSection`） |
| 14 | **行高四档**：`.ss-row` 56 / `.sp-page .ss-row` 52 / `.integrations-item` 58 / `.kx-row` 44。 | 见各文件 | 部分是密度档，部分是历史漂移 |
| 15 | **开关三形态**：`Switch` 30×18 / 联网原生 checkbox 16×16 / 命令面板 `.cp-switch` 28×16；同页状态字还有「开启/关闭」「允许/关闭」「已开启/已关闭」三种。 | `styles.css:2204`；`network-settings.css:8`；`styles.css:2685` | Network 两处是**漏改**（壁纸轮换同一缺陷已修并留注释） |
| 16 | **按钮高度四档**：`mini-btn` 26 / 卡内 36 / primary 32 / integrations 32。 | `styles.css:229,2649,4294`；`integrations.css:33` | 36 被钉住（刻意）；32 是覆盖回归（漏掉） |
| 17 | **浮层两档圆角、十一档宽度、十四个 z-index**：菜单 10 / 模型菜单 14 / 确认框 14 / 抽屉 10；宽度 176–880；z 40–2000 手写。 | `styles.css:1765`；`model-menu.css:11`；`styles.css:3620,3350` | 「所有 popover 统一直径」注释与 `mp-pop` 覆盖直接矛盾 ⇒ **漏掉** |
| 18 | **elevation 三套**：tokens `0 8px 24px` / DSH 皮肤 `0 4px 18px` / 输入卡 `0 4px 12px`；另有 3 处裸 `box-shadow` + sonner 库自绘。 | `dsh-claude-style.css:39`；`styles.css:1032`；`plugins.css:556`；`styles.css:4072` | **漏掉**（判卷只钉 `--shadow-pop` 的值，不约束裸值） |
| 19 | **两套 toast**：sonner（右下）+ `.view-toast`（底中黑胶囊，反色不随主题）。 | `ToastHost.tsx:12`；`styles.css:556` | **漏掉**（无使用裁决） |
| 20 | **五页五套空态**：`EmptyState` / `.plugin-state-block` / `.at-hero` / `.ap-empty` / `.ud-empty`。同页还能同时出现两种（数据 0 vs 筛选无命中）。 | `MemoryPane.tsx:73/119`；`SkillsPane.tsx:69/92`；`WorktreesPane.tsx:41` | 半刻意（数据 0 有判卷），筛选无命中无规范 |
| 21 | **设置三态黑名单**：加载提示写死六个 id，新增分区必然掉队；about 读盘中与读失败长同一个样子。 | `SettingsPanel.tsx:647` | **漏掉** |
| 22 | **44 处裸 px 字号**：6.5/7.5/8/9/9.5/10/11/11.5/24/26/28。 | 改前 `styles.css`、`usage-dashboard.css`、`team-pane.css` 等 | 部分是密度必需（角标），多数是**漏掉** |
| 23 | **圆角孤档**：4px（suggest-kbd / md-icode / cp-foot kbd）不在 6/7/8/10/12/14 刻度里。 | `styles.css:1566,2773,3585` | **漏掉** |
| 24 | **暗色字重轴只覆盖 5/66 个文本节点**：37 个节点仍是默认 400。 | probe 29-dark-session 改前 `WEIGHTS {360:5,400:37,…}` | **刻意登记过的迁移债** |
| 25 | **小靶面 15 类**：开关 30×18、热力格 12×12、徽标删除 16×16、窗格关闭 18×18、行操作 22、树图标 20、`.cp-switch` 28×16 等。`interactive-targets` 判卷只覆盖会话页 6 个面。 | 见审计附录 | **漏掉**（判据自称全覆盖） |

### P2（打磨）

- 约 30 行死 CSS：上一代 `.ap-head` 页头系统、上一代行式记忆列表（`styles.css:3236-3261`）。
- 悬空 token：`--fs-body`（`styles.css:3316`）从未定义 ⇒ 字号静默失效。
- 同文件双声明：`.at-hero-card` min-height 380 → 220；`.ss-head` margin 28 → 14；`.sp-body > .ss-page` 860 → 800。
- 首屏唯一的两句解释性文字（`.empty-sub`、`.empty-context-label`）是全屏最淡的字。
- z-index 无刻度（40/45/90/110/115/116/120/130/140/2000）。
- 记忆页 25 张描边卡 + 11px 组头：Mem0/Letta 语言（`MemoryPane.tsx:1-2` 明写），**刻意**；但与同仓 `ap-item` 34px 行式并存，规范未裁决。
- 团队页「成员名单 + 还没有成员 + 空名单」一句话说三遍；Provider「当前是谁」同屏三处；演进页冻结效果两段各说一遍。

## 3. 刻意 vs 漏掉：判定依据

**刻意（有注释或判卷钉住，本轮尊重或显式改判）**

| 结论 | 依据 |
|---|---|
| 设置标题 26px、内容列 880、卡透明、行 52px | `settings-refinement.css:14-20`；`tests/settings-ui.test.tsx:160-211` |
| 卡内按钮 36px、主键不另涂品牌色 | `tests/settings-ui.test.tsx:294-305`（「不动 36px 这一档」） |
| MCP/Hooks 空态带下一步说明 | `McpSection.tsx:319`、`HooksSection.tsx:272`（第 1169 页判卷钉） |
| 记忆页卡片网格 | `MemoryPane.tsx:1-2`（Mem0/Letta 语言） |
| 门卡三卡同骨架、证据块共享表面 | `tokens.css:445-454`、`styles.css:1376-1377` |
| 首页 hero 22px（本轮改为 28，属**显式改判**） | `styles.css:1066-1072`（2026-11-01「让布局说话」）；见 §4 裁决 |
| 侧栏缺省 256 / 顶栏 38 | `state/chrome.ts:26-35`、`styles.css:93`（本轮把 38 收进令牌，256 的注释同步改正） |
| 暗色字重轴 | `tokens.css:706-717`（登记在册的迁移债） |
| 窗格关闭/弹出 18–20px | 历史密度裁决；本轮按「可见按钮 ≥24」硬线抬到 24 |

**漏掉（无注释、无判卷，或注释与现实相反）**

`text-400` 3.5:1、代码头 2.27:1、检查器竖排、插件假空态、团队页无骨架、`.ss-note`、
未定义 token、risk/wait 无 ink、首屏底带吃满、MCP/Hooks 双层标题、Network 原生
checkbox、primary 32px 覆盖、浮层圆角/elevation 分叉、两套 toast、热力格/徽标靶面、
`--fs-body` 悬空、44 处裸字号。

## 4. v4 收敛（本轮实施）

### 4.1 单一字号刻度（官方 CDS 六档 + 两个显示档）

| 档 | 值 | 用途 |
|---|---|---|
| micro | 10 | kbd、角标、热力格图例 |
| caption-xs | 11 | 时间戳、耗时、元信息 |
| caption-sm | 12 | 说明、分组标题、表格头 |
| body-sm | 13 | 侧栏行、列表行、设置控件 |
| body-md | 14 | 设置行标签、UI 正文 |
| body-lg | 15 | 会话正文的辅助档 |
| prose | 16/24 | 会话正文（官方 `--font-size-prose`） |
| title | 22 | **所有页标题唯一档** |
| hero | 28 | 仅首页问候 |

改后全站实际字号：10/11/12/13/14/15/16/18/20/22/28（18 是 markdown h1、20 是用量页
两个大数、28 是 hero）。改前是 17 档（6.5/9/9.5/11.5/24/26/28 全部退场）。

### 4.2 宽度单源

| 令牌 | 值 | 用途 |
|---|---|---|
| `--w-page` | 960 | 五个目的地页、`.ap-body` |
| `--w-page-wide` | 1040 | 插件市场（网格需要） |
| `--w-settings` | 720 | 设置单组分区的正文列 |
| `--w-settings-table` | 960 | 设置表格档（用量） |
| `--w-settings-compact` | 640 | 少内容紧凑档 |
| `--reading` | 736（46rem） | 会话阅读列（原 52rem 在 1440 窗下从未生效） |

### 4.3 圆角 / 阴影 / 文字

- 圆角：6 / 8 / 10 / 12 / 14（composer 与用户气泡）/ pill。菜单、浮层、设置卡、
  抽屉统一 12；`7px` 孤档并入 8。
- 阴影：删除 DSH 皮肤的 `--shadow-pop` 覆盖，浮层只留 tokens 的
  `0 8px 24px + 0 2px 6px` 一套；`.find-bar` 的裸值改读令牌。
- 文字：`--text-400` 接 AA 修正档（亮 #66655C / 暗 #A8A69E），不再用官方
  neutral-400（3.4:1）；代码块头两枚灰改用 `--text-400`，2.27 → 5.3:1。
- 风险/等待色当正文的 15 处改走 `*-ink`（4.31 → 6.7 / 4.35 → 6.2）。

### 4.4 结构与控件

- 团队页套 `SettingsPage`；演进页/用量页改用同一页头（用量页吸顶）。
- MCP/Hooks 的列表 h2 改 `sr-only`（保留焦点落点，不重复可见标题）。
- 联网两个原生 checkbox 换 `Switch`；壁纸轮换补 on/off 文案。
- 插件已安装/可更新补骨架屏，不再用空态冒充加载。
- 检查器页签 `flex: none; white-space: nowrap`。
- 开关 36×24（热区 `::after` 28px）；关闭/删除类按钮 16–20 → 24；
  热力格 12 → 14 + `::after` 24×24 命中区；折叠 summary 补 24 高。
- 首页补顶层弹性占位（与底带 1:2.5），输入卡 y=260 → 332。
- 团队窗格/壁纸选择器的未定义 token 全部接回真实语义令牌。
- 标题栏 38px 收进 `--h-titlebar`（9 处字面量 → 1 个令牌）。

### 4.5 判卷同步（显式改判，逐条有理由）

`settings-ui`（26→22 / 880→720 / 52→48）、`tokens`（圆角 8/10/12、阅读列 46rem）、
`menu-unify` 与 `popover-radius`（10→12）、`interactive-targets`（11px→caption-xs）、
`delivery-summary`（13px→body-sm）、`composer-usage-ring`（7.5px→micro）、
`quick-starts-ui`（hero 22→28）、`browser-maximize` / `sidebar-highlight`（38px→令牌）、
`cds-parity`（允许 `--text-muted-aa` 本地 AA 别名）。

## 5. 改后读数

| 指标 | 改前 | 改后 |
|---|---|---|
| 全站字号档数 | 17 | 12（含 1 个 em 单位与 2 个显示档） |
| 33 面对比度失败总数 | 约 100 条（会话 9–13/面、插件 4–8/面、窄窗 9） | **0** |
| 内容列宽档数 | 7（640/800/860/880/960/1040/1080） | 4（640/720/960/1040） |
| 页标题字号 | 24 / 26 / 28 | 22（统一） |
| 检查器页签 | 28×47 / 28×67（竖排） | 40×26 / 52×26 |
| 设置行高 | 56 / 52 / 58 / 44 | 48（设置）/ 44（快捷键） |
| 开关 | 30×18 | 36×24（命中区 28） |
| 首页输入卡 y（900 高） | 260 | 332 |
| 全量桌面判卷 | — | **426 文件 / 2778 条全绿** |
| typecheck | — | 0 |
| 四份真机证据 | — | 重跑并重签（cds 0 error / ime 6/6 / overlay 5/5 / queue 6/6） |

复跑方式：

```bash
cd apps/desktop
env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron scripts/design-probe.cjs
env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron scripts/design-audit.cjs
```

## 6. 未做 / 留待业主裁决

1. **记忆页 25 张卡片 vs 行式列表**：卡片是 2026-11-05 的刻意选择（Mem0/Letta 语言），
   但与同仓 34px 行式列表并存。改成行式更接近 Claude/Codex 的克制，属产品裁决。
2. **两套 toast**：sonner（右下）与 `.view-toast`（底中）仍并存；统一需要决定保留哪一套。
3. **插件详情抽屉 vs 目的地抽屉**：一个是贴边 fixed 440，一个是同格第三列 340；
   同一交互概念两种壳，重构成本高于本轮。
4. **五个目的地页的空态**：仍是五套实现；本轮只修了「假空态」，未做统一组件。
5. **首页 hero 28**：推翻了 2026-11-01「22px 让布局说话」的裁决。若业主认为仍偏大，
   只需改 `--fs-hero` 一处。
6. **热力格视觉 14px**：命中区已 24×24（`::after`），但可见格子仍是 14px；
   若要求可见面积也 ≥24，会把 30 天的日历放大到 850px 宽，需业主点头。
7. **暗色字重轴**：只覆盖 5/66 个文本节点，属登记在册的迁移债，本轮未批量替换。

## 7. v4.1 业主裁决落地（2026-11-17 晚）

业主逐条选择：**1B · 2A · 3B · 4A · 5A · 6A · 7A**。

| # | 裁决 | 落地 |
|---|---|---|
| 1 | 记忆页改行式 | `.memory-grid`/`.memory-card` 退场，改 `.memory-row`（48px 行高、单行正文预览、右侧元信息）；25 条卡片 → 一屏可扫 15+ 行；层别徽标保留 |
| 2 | toast 统一到底部居中深色胶囊 | sonner 改 `position="bottom-center"` + 深色胶囊变量；`.view-toast` 自绘 DOM 退场，视图切换提示走同一入口（1600ms） |
| 3 | 所有详情改滑出抽屉 | 目的地 `.ap-drawer` 从「第三列」改固定覆盖层：440px、标题栏下沿、左线+投影，与插件 `.plugin-sheet` 同几何；列表宽度不再被挤窄 |
| 4 | 空态收成两套 | 普通空态统一 `EmptyState`（记忆无命中、技能无命中、工作树、插件已安装、插件发现、用量）；自动化保留首次引导大卡；`design-minimal` 说明帽 35→36（用量空态「为什么没有数据」是布局说不清的一句） |
| 5 | hero 28 | 保持 |
| 6 | 热力格 14 + 24 命中区 | 保持 |
| 7 | 暗色字重轴 | 留待下一批排版扫 |

改后读数：35 个面 **0 条对比度失败**；记忆页卡片数 25→1；插件详情抽屉 `x=1000 w=440 h=862`，记忆详情同几何（此前记忆是页内 340px 第三列）；桌面 426 文件 / 2778 条全绿。
