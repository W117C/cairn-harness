# Claude Desktop 6.28899.6 全表面一比一设计规格

- 状态：方向已批准，待业主审阅本规格
- 日期：2026-11-24
- 对象：`apps/desktop/` 的 Electron 主窗口、renderer、设置与二级页面外壳
- 参考基线：本机 Claude Desktop `6.28899.6`，macOS，Code 模式
- 上游依据：`docs/adr/0019-claude-desktop-1to1-design.md`、`apps/desktop/src/renderer/vendor/cds-official/UPSTREAM.json`

## 1. 目标与裁决

### 1.1 目标

除品牌标识和不可合法分发的专有字体/图标资产外，Cairn 桌面主窗口的可视结构、信息架构、组件形态、几何、颜色、交互、状态与响应式行为与 Claude Desktop 6.28899.6 一比一对齐。

“一比一”的验收单位是**完整用户表面**，不是单个页面看起来相似，也不是组件账数字。

### 1.2 已批准的产品裁决

1. Cairn 独有能力不删除、不缩范围，但统一收进二级页面。
2. Claude 官方有、Cairn 尚未实现的主界面入口按“补齐真实能力”处理，不放空壳、不伪造成功状态。
3. 主界面默认中文，同时提供英文切换；两套语言都按同一官方结构验收。
4. 品牌标识替换为 Cairn 自有标识；Claude/Anthropic 名称、logo、吉祥物不作为 Cairn 品牌使用。
5. 主界面不再使用 Cairn 私有壁纸、玻璃、额外导航和装饰性 hero 作为设计事实源。

### 1.3 明确例外

- Anthropic Sans / Serif 与 Anthropicons 字体资产没有分发许可，不打包进 Cairn。默认使用 macOS 系统字体与现有 OFL/Lucide 图标；字体度量、字重映射、图标尺寸/命中区/Stroke 对齐官方。若业主后续提供合法授权资产，再替换资产层并重签截图证据。
- 动态会话内容、模型名、项目名、分支名、用量数字不要求字面相同；验收使用固定夹具。
- 后端 agent 的推理内容、工具结果与模型行为不属于本规格；但官方入口要求的读取、导入、切换与持久化能力必须真实可用。

## 2. 参考事实源

### 2.1 版本与采集

- App：`/Applications/Claude.app`
- Bundle ID：`com.anthropic.claudefordesktop`
- 版本：`6.28899.6`
- 模式：Code
- 已核对的官方表面：新会话主窗口、侧栏、会话正文、右侧 Environment/Context、Composer、模型菜单、权限菜单、添加菜单、会话行菜单、Settings 的 General 与 Claude Code 页。
- 官方首屏与全套表面截图由 P0 封存到 `apps/desktop/outputs/claude-parity-reference-2026-11-24/`；旧 6.6395.1 截图只作为历史证据，不作为当前验收基线。

### 2.2 实施时必须生成的参考清单

实施第一批生成 `reference-manifest.json`，记录：

- 参考 app 版本、bundle ID、asar SHA256、渲染 CSS SHA256；
- 每个表面的窗口尺寸、主题、语言、模式与夹具状态；
- 关键元素 bounding box、computed font/line-height/color/background/border/radius/shadow；
- 官方组件 `data-cds` 名称与 DOM 层级；
- 截图文件路径与 SHA256；
- 品牌、专有字体/图标、动态文本的掩码区域。

本规格不手抄不确定像素值；固定几何以该清单为唯一事实源。清单与官方 CSS/截图冲突时，先复采参考，不猜测。

### 2.3 官方 CSS 提取范围

现有 `components.css` 只抽取了 `[data-cds=*]` 规则，不足以覆盖官方 utility-class 中的按钮、输入、菜单、布局与状态样式。实施时必须从同一官方渲染 CSS 提取**实际表面使用的完整选择器族**，并记录来源成员与 SHA256；不得把 Cairn 自写样式冒充官方规则。

## 3. 当前差距基线

| 表面 | 当前实现 | 与官方的结构差异 |
|---|---|---|
| 窗口壳 | `TitleBar.tsx` 自定义居中标题栏 | 官方标题靠左、右侧工具组，不使用 Cairn 的居中标题带 |
| 侧栏 | `AppRail.tsx` 6 行全局导航 + 项目分组 + 筛选工具 | 官方只有 New / Search / Routines / Customize，分组操作更简洁 |
| 空屏 | `WorkbenchView.tsx` 的 hero、ProjectLauncher、QuickStarts、最近会话 | 官方没有问候、快捷建议、最近会话和独立“添加项目”卡 |
| Composer | `Composer.tsx` 自有底部控件 | 缺少官方 Environment / Folder / Worktree / Model + Effort / Permissions / Usage 行 |
| 会话区 | `Stream.tsx` 与 Cairn 工具/交付组件 | 官方消息、TurnStatus、AskUserQuestion、Diff 契约未全部移植 |
| 右侧窗格 | Cairn Inspector/PaneDock 标签 | 官方为 Environment / Context / Connectors |
| 设置 | `SettingsPanel.tsx` 全屏页 + 21 个分区 | 官方为独立设置窗口 + 11 个导航项 |
| 材质 | 壁纸、玻璃、私有阴影仍可进入主界面 | 官方主界面为实色主题表面 |

仓内当前组件账仍对应旧 6.6395.1 参考：12 ported / 37 no-cairn-counterpart / 1 no-component-css，共 50 件。当前 6.28899.6 参考抽出 55 个组件；P0 封存新参考事实，P1 再迁移组件账。目标是：**官方参考流程实际出现的组件全部 ported；未在参考流程出现的组件保留明确原因，不为数字造假组件。**

## 4. 目标信息架构

### 4.1 主窗口

```text
原生窗口红绿灯
┌──────────────────────────────────────────────────────────────┐
│ Sidebar │ Session header                          Session tools│
│         ├──────────────────────────────────────────────────────┤
│         │ Transcript / Home                                  │
│         │                                           Context     │
│         ├──────────────────────────────────────────────────────┤
│         │ Composer dock                                       │
└──────────────────────────────────────────────────────────────┘
```

- 侧栏默认宽度、最小宽度、拖拽范围与 hiding behavior 以参考清单为准。
- Session header 只在会话态出现；新会话态使用官方轻量标题与 Terminal / Files 工具。
- Context 窗格按官方宽度与开合动画；Cairn 额外检查器能力进入 Context 内部二级标签。
- 主窗口不保留第二条 Cairn 自定义上下文栏。

### 4.2 侧栏

官方顺序固定：

1. Mode 切换与 Hide sidebar。
2. Navigation：New、Search、Routines、Customize。
3. 项目分组：项目标题、展开/收起、Group and sort、New session in project。
4. 会话行：标题、状态、hover More options。
5. 底部账户/Provider 与 Settings。

映射规则：

- New → Cairn 新任务。
- Search → Cairn 会话搜索。
- Routines → Cairn Automation 二级页面。
- Customize → 官方设置窗口的 General / Skills / Plugins 入口。
- Skills、Memory、Team、Channels、MCP、Hooks、Worktrees、Evolve 等不再占主侧栏行；进入 Customize、Settings 或 Context 二级区域。
- 侧栏项目分组保留 Cairn 真实项目数据，不引入官方云环境假数据。

### 4.3 Mode 切换

官方 Mode 控件必须真实可用：

- Claude 模式：对话表面，不展示 Code 专属环境/Worktree 控件；工具面使用 Cairn 的只读/对话工具配置。
- Code 模式：完整工作区、目录、Worktree、终端/文件工具与权限面。
- 切换只改变会话工具配置与表面，不复制会话、不创建假会话、不改写历史事件。
- 模式是会话级偏好，持久化到现有会话偏好层；不新增事件 kind。

## 5. 主表面规格

### 5.1 新会话空屏

固定结构：

1. 官方品牌位置放置 Cairn 标识，尺寸与占位几何按参考；不添加文字问候。
2. Recent environments 卡：
   - 最多三条真实最近项目；
   - 当前项目使用官方选中态；
   - Choose environment 行打开真实项目选择器；
   - 不在主卡显示分支，分支属于 Composer/Environment 面。
3. Next steps 卡：
   - 仅在有可导入的 Claude Code CLI 会话时显示 Import 行；
   - Auto mode 使用真实权限切换，危险档先确认；
   - 不显示 Cairn 独立“添加项目”卡，添加项目进入 Choose environment 或系统目录选择。
4. 底部 Composer dock。

删除或移出主屏：

- `QuickStarts` 快捷建议；
- `EmptyContext` 最近会话；
- 视觉问候语；
- 独立添加项目动作卡；
- 额外装饰性说明、徽章和状态行。

Cairn 的快捷建议能力保留，改放在会话发送后的官方建议区域或二级 Customize 页面，不占据新会话主屏。

### 5.2 Composer

使用官方组件族：

- `ChatComposerDock`
- `ChatComposerEditor`
- `ChatComposerChin`
- `ChatComposerNotices`
- `ChatComposerQueuedMessages`
- `ModelSelector`
- `ModelSelectorEffort`

固定底部行顺序：

1. Add
2. Environment
3. Folder
4. Worktree
5. Model + Effort
6. Permissions
7. Usage
8. Send / Stop

规则：

- 空会话 placeholder 使用官方语义；中文默认“描述任务或提问”，英文使用官方原文。
- 会话中 placeholder 使用官方命令语义；中文“输入 / 调用命令”，英文“Type / for commands”。
- Cairn 自有“引导 / 方案”等权限文案并入官方 Permissions 菜单，不新增底部芯片。
- 用量环进入官方 Usage 控件，不另挂发送按钮左侧的 Cairn 私有环。
- 队列、错误、notice 使用官方 dock 间距与互斥浮层槽。
- 附件、@、slash、IME、Enter 排队、⌘Enter 打断、停止等既有行为不回归。

### 5.3 会话正文

- 用户消息使用 `UserMessage` 气泡几何。
- 助手消息使用 `AssistantMessage` / `Prose`，右侧留白读取官方变量。
- 消息操作使用 `MessageActions` 的 reveal 时序，不加位移动效。
- 工具执行使用 `TurnStatus` / `TurnStatusStep`；Cairn 工具簇重排为官方步骤行，展开内容保留 Cairn 真实结果。
- 审批与澄清使用 `AskUserQuestion` / `Banner` / `Panel` 词汇，不另造 Cairn 大卡。
- 代码、表格、图片、附件、Diff 使用官方组件契约；Cairn 领域数据保持不变。
- 交付摘要、变更卡、时间线等 Cairn 增强能力进入 Context 二级区域，不与官方正文争夺主列。

### 5.4 右侧 Context 窗格

官方主分区：

1. Environment：This computer、项目目录、Worktree。
2. Context：Cairn 的 Changes / Files / Timeline / Plan / Usage 等作为二级标签。
3. Connectors：MCP、Channels、插件连接状态。

规则：

- 窗格标题、分组、空态、加载/错误态使用官方 Panel/Surface/Banner。
- Cairn 独有窗格不新增主分区名；统一放在 Context 下。
- 独立窗格窗口保留功能，但外壳、标题栏、背景、关闭行为按官方工具窗口形制。

## 6. 菜单、弹层与对话框

统一使用官方 Popover / Menu / Dialog / Surface 几何：

- 模型菜单：Model - this session、模型描述、Effort。
- 权限菜单：Auto / Manual / Accept edits / Plan / Bypass permissions，描述与危险确认一致。
- 添加菜单：Add files or photos、Add folder、Slash commands、Connectors、Plugins；Cairn 不支持的 GitHub issue 行不伪造。
- 会话行菜单：Open in、Pin、Mark as unread、Rename、Fork、Move to section、Move under、Archive、Delete；Cairn 额外工作树操作进入二级子菜单。
- 所有浮层共享单一开合槽，外点/Esc 关闭，焦点归还真实 opener。
- 破坏性动作使用官方确认对话框，不将删除/绕过权限做成无确认切换。

## 7. 设置窗口

### 7.1 外壳

- 使用独立设置窗口，不是覆盖在主工作区上的全屏 Cairn 设置页。
- 左侧固定导航 + 搜索；右侧滚动内容；关闭按钮返回原窗口并恢复焦点。
- 窗口尺寸、圆角、阴影、背景与分割线按参考清单。

### 7.2 官方导航

```text
Preferences
  General
  Privacy
  Usage
  Claude Code
  Cowork
  Import & export
This computer
  System
  Developer
Customize
  Skills
  Connectors
  Plugins
```

### 7.3 Cairn 分区重映射

| Cairn 现有分区 | 官方归属 |
|---|---|
| General / Personalization | General |
| Permissions / Advanced 隐私项 | Privacy |
| Usage | Usage |
| Provider / Subagents / Shortcuts / Worktrees | Claude Code |
| Team / Channels | Cowork |
| Migration / About 备份导入导出 | Import & export |
| About / Evolve | System |
| MCP / Hooks / Advanced / Evolve 开发者项 | Developer |
| Skills | Skills |
| MCP / Channels 连接项 | Connectors |
| Plugins | Plugins |
| Automation / Memory | Customize 下的 Cairn 二级入口，不新增官方顶级导航 |

所有现有设置项必须仍可达；搜索同时覆盖官方导航名、Cairn 原名与同义词。

## 8. 二级页面

Cairn 独有能力使用官方 Page / Panel / Card / Button / Banner / Table 词汇组合，不创造新的主导航。

- Routines → Automation 页面。
- Customize → Skills / Plugins / Memory / Team / Channels。
- Context → Files / Changes / Timeline / Plan / Usage / Terminal / Browser。
- Settings Developer → MCP / Hooks / Evolve / Worktrees。
- 二级页面外壳与官方设置/工具窗口一致；内容可以是 Cairn 领域数据，但控件、间距、状态、空态、错误态必须使用同一官方词汇。

## 9. 主题、材质、字体与动效

- 亮/暗主题使用官方 tokens；`data-theme` 与官方 `data-mode` 语义通过适配层对齐。
- 主界面退休 wallpaper、vibrancy、玻璃和 Cairn 私有阴影；如保留代码用于二级页面，不得泄漏到官方主表面。
- 颜色使用官方 token；组件不得直写灰色阶或私有品牌色。
- UI 字体默认系统栈；字重、字号、行高、字距按官方 computed 值映射。英文与中文都验证，不靠截图猜测。
- 图标使用 Lucide 现有依赖，尺寸、Stroke、命中区与官方一致；品牌标识使用 Cairn 自有资产。
- 动效使用官方 duration/easing/reveal；`prefers-reduced-motion` 与应用内开关同时生效。
- 高对比、forced-colors、reduced-transparency 按官方降级，不引入新材质后失配。

## 10. 组件移植账

### 10.1 已 ported，继续保留

Card、CardLink、UserMessage、AssistantMessage、MessageActions、MessageAttachments、MessageAttachmentsImage、SkeletonGroup、Skeleton、Prose、Toolbar、ChatComposerQueuedMessages。

### 10.2 本批次必须移植

ChatComposerDock、ChatComposerChin、ChatComposerEditor、ChatComposerNotices、ModelSelector、ModelSelectorEffort、TurnStatus、TurnStatusStep、AskUserQuestion、Banner、Panel、Surface、Page、Accordion、AccordionHeader、Aside、Button、ButtonGroup、SplitDropdownButton、DataTable、Table、DiffIndicator、FileDiff、MessageAttachmentsFile、MessageAttachmentsQuote、Spinner、SegmentedControl、Shortcut、CoachMark。

### 10.3 按真实表面出现移植

MessageAttachmentsVideo：Cairn 支持视频渲染时必须移植；不支持时不显示假控件。

ShimmerText：若官方参考流程出现扫光文本，按官方实现；不得与 Cairn 逐词到达叠加。需要同步更新 ADR 0009 的相关视觉裁决。

### 10.4 不伪造组件

Icon（专有 Anthropicons 字体）、ChartContainer、CellChartContainer、PointChartContainer、CommentCard、PreviewCard、Pulse 在参考流程未出现或没有合法/真实对应物时，保留明确原因；不得为了“50/50”制造空组件。

## 11. 功能接线要求

### 11.1 CLI 会话导入

- 只读扫描本机 Claude Code CLI 会话存储，不读取密钥、不执行会话内容。
- 用户选择后导入为 Cairn 会话，保留来源标识与原始标题/时间；不伪装成 Claude 官方云会话。
- 导入过程有进度、成功、部分失败、重复导入幂等与错误回执。
- 存储格式、IPC 与主进程安全边界在实施计划中定义；不新增事件 kind。

### 11.2 Routines / Customize / Connectors

- Routines 接 Cairn 现有 Automation，不新增空页面。
- Customize 打开官方设置窗口的 General / Skills / Plugins。
- Connectors 汇总 Cairn 现有 MCP、Channels 与插件连接，不伪造已连接状态。

### 11.3 既有行为保持

项目切换、工作区隔离、会话恢复、队列、附件、权限确认、模型切换、思考档、用量、审批、Diff、终端、浏览器、团队与编排能力不得因视觉重建丢失。

## 12. 响应式与无障碍

- 验收尺寸至少：1440×900、1100×700、880×700；侧栏开/关、Context 开/关、短窗、长标题、长分支均覆盖。
- 880px 以下按官方折叠/遮罩行为，不出现 Cairn 自定义第二套断点。
- 所有交互使用原生 button/input 或正确 ARIA；Tab 顺序与官方一致。
- 菜单声明 `aria-haspopup`、`aria-expanded`、`aria-controls`；当前项使用 `aria-current`；危险切换使用 `aria-pressed` 与确认。
- 焦点环、Esc、外点关闭、浮层互斥、滚动锁定、读屏名称均纳入真机断言。
- 中文与英文界面都检查文本截断、宽度、IME 与 Tab 建议。

## 13. 验证与验收

### 13.1 截图矩阵

每个表面在以下维度采集 Cairn 与官方参考：

- 主题：亮 / 暗；
- 语言：中 / 英；
- 尺寸：1440×900 / 1100×700 / 880×700；
- 状态：默认、hover、菜单开、加载、空、错误、运行中、审批、长内容。

最低表面集合：主窗口、侧栏、新会话、会话正文、Composer、模型菜单、权限菜单、添加菜单、会话行菜单、Context、Settings General、Settings Claude Code、各二级页面外壳。

### 13.2 判定规则

- 固定几何：官方与 Cairn 的 bounding box 差值必须为 0；允许的差异仅在 manifest 中逐项登记。
- 颜色/背景/边框/圆角/阴影：读取 computed style，与官方 token 解析值精确匹配。
- 字体/图标：度量与布局精确匹配；专有资产区域使用掩码并单列说明。
- 截图 diff：每个未掩码区域必须分类为已修复、品牌、专有资产或动态内容；不允许“未解释差异”。
- 交互：真实 Electron 鼠标/键盘路径全覆盖；禁止只靠 SSR 或源码正则宣称通过。
- 组件账：参考流程出现的官方组件全部 ported；未出现组件有证据与原因。
- 回归：桌面全套、core capped、根 typecheck、boundary、renderer-layer、docs-check 全绿；未运行项明确标为未验证。

### 13.3 证据

- `reference-manifest.json` 与官方截图哈希；
- Cairn 截图与 diff 报告；
- Electron smoke 的结构化 checks；
- CDS computed-style 证据；
- 组件账与上游漂移检查；
- 每批 rendererDigest 与 buildFresh 重签记录。

## 14. 迁移与退役

- `TitleBar.tsx` 的居中标题带退役；官方 session header 接管。
- `AppRail.tsx` 的额外 Skills/Memory 行从主侧栏移除；Routines/Customize 保留官方映射。
- `QuickStarts` 与 `EmptyContext` 从新会话主屏移除；能力迁移到官方建议区或 Customize。
- `ProjectLauncher.tsx` 重构为 Recent environments + Next steps 两张官方卡；删除分支行与独立添加项目卡。
- `Composer.tsx` 重建官方 Dock/Chin DOM；既有行为通过适配 props 保留。
- `SettingsPanel.tsx` 改为官方设置窗口；现有 21 分区保留为内容路由，不再作为顶级导航。
- wallpaper/glass/私有阴影从官方主表面退役；代码是否保留由后续批次按使用面决定，不提前删除未审资产。

## 15. 风险与约束

- 专有字体/图标无法合法分发，像素级资产只能对齐几何与度量，除非业主提供授权资产。
- CLI 导入涉及本机文件读取与持久化，必须先补安全边界和红测，再允许入口亮起。
- 设置与侧栏重映射可能影响命令面板、快捷键与既有 smoke；所有旧断言必须迁移到新真值，不得弱化。
- renderer 文件行数上限仍有效；新壳必须拆分，不得把 `WorkbenchView.tsx` 或 `Composer.tsx` 堆过上限。
- 不新增事件 kind；确需 IPC 扩展时走现有协议升级、主进程校验与桌面 boundary 检查。

## 16. 完成定义

本规格完成当且仅当：

1. 官方主表面在矩阵中全部有 Cairn 对应实现；
2. 所有官方入口真实可用，Cairn 独有能力可在二级页面到达；
3. 组件账、几何、computed style、截图 diff、交互与无障碍均有机器证据；
4. 中英文、亮暗主题、三档窗口尺寸全部通过；
5. 既有桌面/core 行为无回归；
6. 所有未验证、未运行或资产例外均明确记录，不以 skipped 冒充 pass。
