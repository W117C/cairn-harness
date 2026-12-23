# 变更日志 / Changelog

本文件按 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 记录，
版本号按 [语义化版本](https://semver.org/lang/zh-CN/)。

> **这个文件记什么、不记什么**
>
> 本文件只记**对外交付面变了什么**——命令、行为、边界、可见的产物。
> 内部开发过程与历史证据不随公开仓库分发。

---

## [1.0.0] - 2026-12-21

首个面向客户的桌面版本。产品主交付面是 macOS 桌面应用（中文界面）；CLI 保留为技术底座与高级入口。

### 新增

- **做完即看成品**：一轮成功结束后，可预览的页面会自动打开；空作品不弹预览失败。完成区可以查看成品、拿走作品。
- **拿走作品**：静态页在 Mac 上导出为可双击打开的 DMG；Vite 或做不成 DMG 时改 zip，并说明原因。
- **不用先选文件夹**：直接描述任务就会在 `~/CairnProjects` 新建作品。新用户默认普通模式；插件、记忆、定时任务和开发者控件收进「更多」或 Code 模式。
- **首次运行向导**：三步完成欢迎（说明数据只保存在本机）、填入 DeepSeek API key 并测试连接、选择默认权限档（默认「可改文件、命令先问」）。
- **DeepSeek 默认**：默认 provider 为 DeepSeek、默认模型 `deepseek-flash`；`deepseek-v4-pro` 可在设置中选择；演示 provider 不再出现在客户界面。
- **下载 DMG 即用**：安装包自带便携 Node、pnpm 与原生 PTY 助手，终端与项目命令不依赖本机 Node/pnpm/python3；缺少 git 时给出中文提示。
- **界面收敛**：导航保留对话/插件/记忆/自动化；隐藏 Bots 入口；应用图标随包分发。
- **模块包安装有了产线出口**：`GateRunner` 与 `EvolutionPlane.installApprovedProposal` 此前只有
  判卷在调——`evolve-promote` 把包写进 `modules/staging` 之后就永远停在那儿，桌面只能看、只能
  回滚，装不了。新增 `scripts/evolve-install.ts`：默认只注册 + 跑 manifest 声明的门 + 落账，
  **不安装**；`--approve <人>` 才进安装序。跑门命令仍取自 `scripts/gate-manifest` 与
  `package.json`（`src` 只编排跑哪几道）；自审批被拒、授权面从 `modules/grants.json` 现读、
  高危权限缺人工确认即拒装。`list` 子命令列出账上每个版本的每道门结论。
- **模块包人工回滚**：「设置 → 进化 → 模块包」此前只写「出问题可回滚到 0.1.0」，却没有任何按钮
  ——文案承诺了一个不存在的动作。现在有 previous 位的包多一枚「回滚到 x」：确认卡点名包、
  from → to 与后果，确认后才调 `Installer.rollbackInstalled` 对换指针。目标版本不在盘上、
  期间被别人装过/回滚过（`expectedPrevious` 不符）、账本读不动，三种情况都拒绝并原样给出原因。
  账面 actor 记 `desktop-human`，与观察期自动回退分开。协议 v59。
- **桌面面板包不再谎报「已生效」**：`desktop-panel` 能过安装管线、能进 `modules/installed/`，
  但桌面渲染层没有任何消费方——账本会写「已生效」而屏幕毫无变化。装载面现在如实拒绝，
  原因逐字点名「还没有加载它的入口」；「设置 → 进化 → 模块包」把它显示成「已装 · 不会生效」
  并给出原因，不再是绿标。`content-pack` 与 `tool` 不受影响。
- **首页阅读列对齐**：1133px 主区下，容器查询只把正文/门卡/输入区收到 46rem，空态仍按 52rem 排
  ⇒ 首页问候与项目按钮比输入卡左移 48px（右侧同样多 48px）。改成在容器查询里直接收
  `--reading` 变量，四处一起收，不会再漏第五处。
- **对话里的展开状态不再被收口清掉**：一轮的最终答复落地后，过程带会把思考与工具折成一行；
  此前工具簇与单次调用的展开状态各自存在组件里，折叠/再展开会卸载重挂 ⇒ 用户展开的调用自己
  收回去（源码注释却写着「不随收口重置」）。现在两处状态都由 `Stream` 按稳定序号持有，
  收口、流式追加、过程带开合都不再重置。
- **检查器「显式关闭 → 重新打开」后点不动**：`revealInspector()` 只调 imperative `expand()`，
  而该调用不保证触发 `Panel.onResize` ⇒ 面板已展开到 420px、React 仍以为收起，`inert` 留在
  可见面板上（看得见、点不动、读屏不念）。展开分支现在自己落状态，与收起分支对称。
- **渲染层门禁补两刀（I5/I6）**：`pnpm renderer-layer-check` 此前只查 `node:`/`electron` 说明符，
  且 import 提取是**逐行正则**——本仓 16 个渲染层文件的多行 `import { … } from` 全被漏掉，
  这两条纪律对它们等于没长牙。现改用 TypeScript 解析器（多行、`export … from`、动态 import、
  类型位置全覆盖），并新增 I6：渲染层可达代码（含传递引入的 `src/`）不许摸 `Buffer` /
  `__dirname` / `__filename` / `process.env|platform|cwd|…` / `require("…")`。
  对应两起真实事故：`patch-parse` 的 `Buffer` 让补丁卡在非 ASCII 文件名上整张崩、
  `kernel-profile` 拖入 `node:timers/promises` 让设置页打不开——两者单测都是绿的。
- **子代理工具面落流**：`agent_spawned` 现在记下这个 worker 真正交给模型的工具名（排序）与规格字符数。
  此前只有 `mode`（read/write）与角色，回答不了「这个子代理当时能做什么」——角色白名单、
  派发限制、影响面开关都会改工具面。桌面「任务」窗格可展开查看；旧日志缺席即「没记」，
  不补一个空面。只记工具标识符，不记任何正文。
- **模块包只读管理面**：进化页新增「模块包」区，按账本列出每个包的已生效/可回滚/待生效版本、
  声明权限、每道验证门的通过/失败/待验证结果，以及 tool 包是否满足 `shell.exec` 执行权限。
  未安装、空账本、账本读不动三态分开显示；坏账本直接点明原因，不再与「没有模块包」同形。
  此面不改账本、不安装或回滚包，实际装载仍以每轮运行时面为准。
- **内核档位（运行起点选版）**：`lean` / `standard` / `deep` 三档只覆盖一组有界参数
  （步数帽、思考档、返修开关、压缩触发线），loop 语义/事件模型/权限层不动。选档是纯函数：
  显式 `--profile` > 质量档（deep）> 任务形状判据（只读短问答 lean、长文/多阶段动词 deep、其余 standard）。
  `standard` 与产品缺省逐项相同（压缩线直接引用 `DEFAULT_COMPACTION_CONFIG.ratio`）⇒ 不选档 = 零行为变化；
  档位只能把返修加上，不能摘掉用户显式打开的开关。
  档位 id 与参数进运行时面指纹，回放时逐项点名漂移。新增 `tests/kernel-profile.test.ts`。
- **修复：运行时面与真实行为的分叉（2026-12-17 收口）**。此前面里记的是「档位表想开什么」，
  而不是「这一轮实际跑了什么」，四处已对齐：`deep` 的验证返修在 `autoVerify` 闸未开时不再写 `true`；
  `standard` 的压缩线不再写一个装配处从未采用的 0.9；质量模式的**真实工具面**（8 把）与
  分阶段思考档（`staged`）如实进面；`quality` 本身也进配置面。`cairn --replay` 重算当前面时
  认 `--profile/--quality`，不再把用户这次的选择误报成漂移。
- **修复：`--profile` 被当成工作区**。取值型旗标表漏了它，`cairn --profile deep 任务`
  会在当前目录建出一个 `deep/.agent/…` 并丢掉任务文本。已登记并有 CLI 判卷钉住。
- **修复：安全模式 `gate` 重启后失效**。工具闸此前只读 `process.env.M1E_SAFE_MODE`，而它仅在
  「改设置那一刻」被转发 ⇒ 重启后设置里的 `gate` 不再强制审批写工具。现在工具闸、编排器、
  安全报告三处共用 `resolveSafeMode()`（显式 env 优先、缺省读设置页）。
- **修复：插件装载失败被记成「没有插件」**。运行时面新增 `pluginState`（`ok` / `broken`）：
  装载抛错后本轮零插件降级，清单是空数组，此前与「本来就没有插件」同形，审计会把一次失败
  读成正常配置。现在印章、`cairn --replay` 的人读报告与检查器「内核」页都能看见
  「装载失败（零插件降级）」；旧日志没记这一位时显示「未记录」，不冒充正常。
  `runtime-face-check` 新增 RF11（往返、拒读非法值、状态漂移、一侧缺席不报）。
- **修复：模块包账本读不动被记成「没有模块包」**。运行时面新增 `bundleState`（`ok` / `broken`）：
  账本读不动时本轮跳过装载，此前直接省略模块包面，与「这个版本没记」同形。现在记
  `bundleState: "broken"` 且**不写清单**（写空数组会把「不知道有几个包」说成「一个包都没有」），
  写入与读取两侧都拒这种半残形状。盘上有、但被权限拒载或装载失败的包进 `bundleSkipped`
  （`bundle.<id>@<version>:refused|failed`，不带可能含绝对路径的失败原因）——「装了却没生效」
  从此在 `cairn --replay` 与检查器里都点名。`runtime-face-check` 新增 RF12。
- **补记两项会改行为的配置进运行时面**：`planRequired`（未批准方案即禁写，是写入门）与
  用户全局指令。指令**只记 sha256 前 16 位与字符数**，正文不进日志（它每轮进系统提示词，
  「换了一份」必须可审计，但私有文本不该被复制进每份会话）。回放侧同口径对照。
- **修复：MCP 连不上时插件面仍显示正常**。插件装载成功 ≠ 能力面完整：server 连不上时
  那一批工具根本不在模型面里，而插件清单与装载状态都是绿的。运行时面新增 `mcpFailed`
  （`plugin/server`，**只记名字**——错误文本常带 URL/header/密钥片段），失败与恢复都在
  回放漂移里逐条点名，检查器可展开查看。`runtime-face-check` 新增 RF13。
- **修复：内容包注入失败在面里无痕**。content-pack（`prompt.md` / `system.md`）会拼进系统提示词；
  账本读不动、摘要不符或超帽时本轮静默少一块，此前只有一行控制台警告。运行时面新增
  `contentPackState` / `contentPacks` / `contentPacksSkipped`：账本读不动时不写清单（同模块包口径），
  注入与未注入的包都逐条点名，回放与检查器都能看见。`runtime-face-check` 新增 RF14。
- **补记技能路由面**：渐进披露的技能清单每轮按任务文本排序后进系统提示词，超预算时后面的条目
  降级成「只列名字」或整条丢掉。运行时面新增 `skillsFace`（实际字符数 + 丢/只列名条数），
  回放能回答「这轮为什么没想起那个技能」，检查器同屏可见。`runtime-face-check` 新增 RF15。
- **补记用户显式思考档**：`req.thinking`（用户直接指定）压过内核档位与模型缺省，直接改请求体；
  此前面里只记档位表的 `kernelThinking`，回放会把「用户关了思考」读成「这一轮是 high」。
  运行时面新增 `thinkingExplicit`（只有用户真的说了才写；模型缺省不算），档位表那格保持原值，
  两格各说各的。检查器「内核」页仅在用户指定时多出一行「你指定的思考档」——缺席表示
  「你没说话」，不显示「未记录」。`runtime-face-check` RF8 增加往返与指纹断言。
- **补记系统附加提示面**：自进化策略/经验注记、质量档环境事实与 hooks 上下文每轮拼进系统提示词，
  此前不在运行时面里——两轮面相同、模型读到的提示词却可能多出一大段。运行时面新增
  `promptExtras`（`sha256` 前 16 位 + 字符数，**只记指纹与字数，不记正文**：可能是私有笔记或
  上一轮复盘）；同字数换了内容也会点名，一侧缺席不报。检查器「内核」页新增「系统附加提示」
  一行（旧日志显示「未记录」）。`runtime-face-check` 新增 RF16。
- 检查器「内核」页文案拆到 `strings-inspector.ts`（`strings.ts` 已贴 1200 行帽，按 I4
  规矩先拆再加）。
- **内核档位落到桌面 + 选档依据可解释**：设置页新增「运行内核」分区（自动/精简/标准/深度），
  每档直接读 `KERNEL_PROFILES` 的参数（步数/思考/返修/压缩/工具面），不抄第二份数字；
  单键直写 `kernelProfile`，下一轮生效。检查器新增「内核」Tab，逐项显示这一轮实际按哪张面跑。
  自动档同时记录**选档依据**（`explicit` / `quality` / `auto:long-task` …）进运行时面印章：
  它不参与指纹、不产生漂移，只让 `cairn --replay` 与界面都能回答「为什么自动选了这一档」；
  旧日志没有该字段时显示「未记录」，不折成缺省。
- **修复：`deep` 档的思考档此前从未到达请求体**。装配条件写的是「只有 `thinking` 缺席才用档位」，
  而生产入口总会把「用户值 ?? 模型缺省」填进 `thinking` ⇒ 条件恒假，日志里记着
  `kernelThinking=high` 而请求体一个 `reasoning_effort` 都没有。现在用一枚显式标记区分
  「用户说过」与「我们替它填了缺省」：用户显式档 > 质量档策略 > 内核档位 > 模型缺省。
  档位给的档还会按模型能力**只降不升**地夹取（模型只收 low/medium 时不会因为档位写 high 而报错）；
  一档都不支持就不指定，保持模型缺省。`tests/kernel-thinking-wiring.test.ts` 用假 fetch 截请求体判字节。
- **投影热路径快 2 个数量级（同一负载、逐字节等价）**：`createContextProjector` 的 `finalize()` 由
  「每步深拷贝整份消息树 + 三道全量收束扫描」改为「数组浅拷贝 + 边 push 边判干净，脏了才走全量收束」。
  主循环（`loop.ts`）与会话 provider（`session-provider.ts`）改为跨步/跨轮复用折叠器；
  `replayIncremental` 的新数组经 `syncAppendOnly()` 并进稳定数组，前缀按对象身份校验。
  实测（`scripts/perf-baseline.ts`，N 跑取中位）：1602 事件 / 400 步 131.5ms → 0.7ms（**192×**）；
  6402 事件 / 1600 步 2055.9ms → 4.2ms（**492×**）；16002 / 4000 步与 32002 / 8000 步同口径实测
  851× / 657×（同一探针在优化前是 2.2× / 2.1×）。峰值堆（`outputs/perf/mem.ts`）2000 步 3.9MB → ~0MB、
  8000 步 15.4MB → ~0MB。**口径**：这是「每步把事件流折叠成模型消息」这一组件的基准，不是端到端
  任务耗时（后者由模型延迟主导）。最终投影与 `projectContext` 逐字节相同；并行调用/乱序结果/重复结果/
  无主回执/夹心正文/尾部未答调用六种形状有逐字节差分判卷（`tests/projection-invariant.test.ts`）。
- **性能基线尺**：`node --import tsx scripts/perf-baseline.ts`（N≥5 取中位，量 replay、增量重放冷热、
  projectContext、增量投影、listSessions），输出含「增量=全量逐字节」自检。
- **运行时面指纹（动态加载的可重放底座）**：每次 run 在模型请求发出前记录「这一轮按哪张面跑」——
  工具面、插件面（内容指纹）、影响行为的配置键、应用版本与事件协议版本，压成稳定指纹。
  写两处：**事件流**（`session_meta_update.runtimeFace`，紧跟 `user_message` 之后，随日志重放/分叉/压缩）
  与 sidecar `.agent/runtime-faces/<sessionId>.json`（派生视图）。provider/model 记**实际拨号**值
  （CLI 旗标、环境变量、自进化便宜档偏置都会改实际选择）。指纹不含绝对路径、毫秒时间戳与进程 id。
- **回放审计**：`cairn --replay <id>` 末尾打「运行时面对照」——应用版本、事件协议版本、当前配置面
  逐键点名（如 `mode=default→read-only`）；**未记录 / 读不动（带行号）/ 与当前一致或漂移**三态分得开，
  没漂移也出声。刻意**不重算工具面**：回放时没有当时的插件运行时 / CLI 的 `omitTools` / Bot 白名单，
  重算必然不同，那是回放器的局限而不是用户换了工具（口径见 `src/agent/runtime-face-report.ts`）。
  新增 `runtime-face-check` 门（RF1–RF9）。
- **配置热加载**：`SettingsStore.subscribe()` 在每次真正落盘后通知 `{before, after, changed}`（写路径通知，
  不用 `fs.watch`）；没改变值的写（layout 每帧重写同一份）不触发通知。生效边界是下一个 run 起点，
  在途 run 行为不变。桌面端 v58 把它接到推送 `onSettingsChanged`（只带 changed 键名、不带值）：
  主窗改主题后弹出窗即时跟随（此前弹出窗只读一次挂载时的值）。
- **模块包工具可执行**：SEMA 账本里已激活的 `tool` 包现在真的能进模型面并被调用——在独立子进程 +
  macOS Seatbelt 沙箱里执行，必须声明 `shell.exec` 才可跑，网络缺省断网（`net.fetch` 才放行）；
  stdin/stdout 各一行 JSON（`{tool,args,workspace}` → `{ok,output}`）。协议违约、超时、非零退出如实报；
  拒载项逐条点名；模型可见名为 `bundle_<id>`，与内建工具、MCP scoped 名一眼可分。
- **执行与交付验收分离**：桌面任务窗格把子任务的执行终态（执行完成/执行失败）与交付验收
  （交付通过/交付未通过/交付过期/交付未验证）分开显示；`agent_result` 携带 `acceptance` 字段，
  写型子代理只有在未改动文件或验证证据为 `verified` 时才通过，`failed`/`stale`/`absent` 均不算
  交付成功；`spawn_agent`/`wait_for_agents` 的 `ok` 与 join 行 `evidence` 同样按交付验收而非仅按
  执行终态返回。写侧依赖链沿完整祖先检查交付验收，pipeline 的 gate `verdict` 失败或缺失会否决
  整链交付；只读 worker 与只读依赖保持原语义。
- **有限步数收尾**：步数预算进入末段时给出候选交付与收尾提示；触顶摘要列出已修改路径、交付文件
  状态、最近 `run_shell` 退出码/超时与验证证据是否过期，并明确普通命令成功不等于测试通过。
- **记忆治理**：`remember` 新增 `op: "override"`（整体取代旧规则：项目 `.agent/` 下的
  `ARCHITECTURE.md`、`preferences.md` 原子覆写，`DECISIONS.md` 追加 override 记录并标记被取代
  条目）；记忆主题记录 `tier`/`status`/`source`/`confirmedAt`/`supersedes` 元数据，桌面记忆面板
  展示层级、状态与来源并支持暂停/恢复/撤销，非活跃主题不再注入索引、RECALL 与教训。
- **记忆注入与会话约束**：项目 `.agent/preferences.md` 以 `[PREFERENCES]` 段注入模型上下文（暂停/
  撤销/被取代行被过滤）；`remember` 新增 `lifetime: persistent|session`，会话级约束在上下文压缩后
  仍于当前会话生效且不写长期存储；项目 LESSONS 在强相关命中时优先注入，反馈类项目教训不再进入
  RECALL。
- **内置 Office 插件**：随应用分发 `office-xlsx`、`office-docx`、`office-pptx` 三个内置 stdio MCP
  插件，提供表格、文档、演示文稿的检查、生成、校验与公式重算；默认拒绝覆盖已有文件（需显式
  `overwrite: true`），沿用按需懒激活；打包载荷包含 `plugins/` 与对应运行时依赖。
- **四级网络与外发权限**：设置页提供四级出站策略——Tier 1 可信搜索（绑定 `provider|endpoint`，
  端点变化需重新确认，搜索查询做外发检查）、Tier 2 公开只读抓取（`web_fetch`）、Tier 3 会话级
  浏览器按域名授权（无人值守/定时任务拒绝）、Tier 4 不可逆外发（发布、上传、创建 PR/Issue/Release
  等每次调用都需确认，审批卡展示收件人、载荷摘要与目标，覆盖 curl/wget 外发及
  gh/npm/pnpm/yarn/bun/cargo/twine 发布上传等常见形态）。旧 `webAutoApprove` 仅映射到 Tier 2，
  不再外溢到其他层级；设置读取失败时按最严策略拒绝。
- **插件目录与安装预览**：远程插件市场不可用或未配置时回退到随包内置的精选目录并显示兼容级别，
  此时精选条目仅可浏览（界面明确提示不可直接安装，需配置已验证的远程市场或通过「导入」从 GitHub /
  本地目录安装）；第三方插件安装评审提供兼容分级（直接可用 / 需配置外部服务 /
  需要适配）与安装前预览（版本、许可证、读写范围、新增权限、外部配置与不支持特性）。GitHub 导入
  接受 `owner/repo`、`github.com` 链接与 `/tree/<ref>`，拒绝 SSH、明文 HTTP、内嵌凭据、私网地址
  与非 443 端口。
- **插件能力细粒度开关**：已安装插件可分别禁用/启用 MCP 与 Hooks，并撤销或恢复单项已授予权限；
  禁用项在运行时实际剥离并给出告警，开关状态随安装记录持久化并在升级时保留。
- **无项目临时工作区**：未选择项目时也可直接创建会话并使用文件、终端、改动等窗格；应用自动分配
  用户数据目录下隔离的 `temp-workspaces/<id>`（含 `.agent/` 与 `.agent/temp-workspace.json`
  标记），同窗口内复用，选择项目后可无缝切换。
- **检查器任务/证据页签与 Office 交付物预览**：右侧检查器新增「任务」「证据」页签，汇总待办、
  子任务列表、交付产物、验证回执与子任务验收；`.xlsx`/`.docx`/`.pptx` 交付物可内联查看元信息并
  在 Finder 中显示或用默认应用打开；文件窗格顶部同步显示 Office 交付物预览条与快捷入口。
- **Bot / Team 定向派发**：CLI 新增 `--bot <id>`、`--team <id>`（互斥）与 `--request-id <key>`；
  消息以已登记 Bot/Team 的 `@BotName`/`@TeamName` 开头时定向派发（handle 大小写不敏感，Team 由
  `leadBotId` 执行）。同一 `requestId` 并发或在日志中已完成时幂等去重、不重复执行；暂停态拒绝会
  写入审计事件但不构成新任务轮次。
- **Bot / Team 本机注册表**：桌面端与 CLI 共用 `bots.json`（默认位于应用数据目录或
  `~/.config/cairn`），原子写入，handle 与 Team 名称在 Bot/Team 间唯一；注册表损坏时 fail-closed
  拒绝使用。派发前校验暂停态、`allowedProjects`/`allowedTools` 白名单与模型锁，撤销立即生效；
  支持 Bot/Team 预算与持久化花费账，以及 Bot 独立记忆根。Team 引用的 Bot 必须存在，担任 Team
  负责人的 Bot 不可删除，删除 Bot 会从成员列表移除；桌面侧栏新增「Bots & Teams」区块，可暂停/
  恢复并点击范围标签撤销项目或工具权限。
- **版本化技能毕业与回滚**：毕业技能落到版本化技能库（`skills/<id>/v<semver>/SKILL.md` 与
  `index.json`），可承接技能合成与高频工作流候选；首次版本 1.0.0，后续未指定版本自动升 minor，
  默认停用需显式启用。启用新版本保留上一版并支持一步回滚（无上一版则回滚为停用）；同内容重复
  毕业跳过，索引损坏时 fail-closed。桌面技能中心展示「毕业技能（默认停用）」并提供
  启用/停用/回滚。
- **读取与工具检索增强**：`read_file` 新增 `focus_line` 与 `focus_symbol` 聚焦读取，批量 `paths`
  对完全相同的路径去重；`read_doc` 新增 `sheet`/`offset`/`limit`/`column` 分页续读、多工作表与
  `[read_doc:status]` 状态行，xlsx 公式原文与缓存状态可见，超限时明确报错而非静默丢列截字；
  `tool_search` 扫描完整目录、完整名精确匹配优先并裁剪查找副本（激活后的执行 schema 保持完整）。
- **打包与更新**：macOS 打包默认保持 ad-hoc、未公证，可通过 `CAIRN_SIGN_IDENTITY` 与
  `CAIRN_NOTARY_KEYCHAIN_PROFILE`/`CAIRN_APPLE_ID` 启用 Developer ID 签名与公证钩子（仅配置
  公证凭据而未配置签名身份会直接失败；Apple ID 方式需同时设置 `CAIRN_APPLE_PASSWORD` 与
  `CAIRN_APPLE_TEAM_ID`；`release.json` 与 `build-info.json` 按实际签名/公证状态记录）；
  更新清单支持可选 `sha256`，`scripts/update-manifest.ts` 新增 `--sha256` 参数，暂存前校验并在
  迁移失败时自动回滚到迁移前快照。
- **脱敏分享**：桌面端导出/导入分享包前显示范围预览，剥离 API key/密钥、本地路径与未授权会话日志；
  支持访问令牌签发、撤销与过期/范围校验（`share-grants.json` 只存哈希）。绑定授权的分享包内嵌
  `grantProof`（由令牌派生密钥的 HMAC 与内容摘要，不含明文令牌），收件机可离线校验范围、过期与
  完整性；本机存在匹配账本时仍以撤销/过期/范围为准，无证明的旧包在异地一律 fail-closed。导入后
  工作流进入毕业技能库、Bot/Team 合并进本机注册表、产物落到用户数据目录 `shared-artifacts/*.json`
  （权限 0600），会话日志仅预览不自动导入；分享包限定 `cairn-share-v1` JSON 且不超过 2 MiB，
  格式、授权或体积异常时拒绝导入。
- **仓库治理面**：贡献指南 [`CONTRIBUTING.md`](CONTRIBUTING.md)（四层文档怎么落、改了什么跑哪些门、
  提交面纪律、PR 自检清单）、行为准则 [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md)、
  安全策略 [`SECURITY.md`](SECURITY.md)（私密报告通道、支持范围表、响应口径）、
  支持说明 [`SUPPORT.md`](SUPPORT.md)（按问题类型选渠道）。
- **GitHub 协作面**：Issue 表单（Bug / Feature 两个结构化模板 + 指向私密漏洞通道的 contact link）、
  PR 模板（自检清单与贡献指南 §8 同一套判据）、[CODEOWNERS](.github/CODEOWNERS)、
  [Dependabot](.github/dependabot.yml)（npm 与 GitHub Actions，分组升级减少锁文件碎片 PR）。
- **静态安全分析**：[CodeQL 工作流](.github/workflows/codeql.yml) 覆盖 `src/`、`apps/desktop/src/`、
  `bin/`、`scripts/`（取料面与夹具不进分析面）。**告警不自动阻断合并**——
  本仓的沙箱与 fail-closed 路径天生长成「看起来危险」的样子。
- **工程规范文件**：`.editorconfig`（跨编辑器统一换行与缩进）、
  `.gitattributes`（统一 LF；二进制与取料面单独标注）。

### 变更

- **桌面端界面重塑**：
  - 首页 hero 居中、放大到 32px（`--fs-hero`）；项目选择 chip 从问候语下方移到输入卡下方，
    与 `--reading` 同轨（对照 Claude 桌面端）；
  - 对话运行时去掉顶部流光，去掉输入区 / 工具栏 / 工作状态条的等待秒数——运行态只留停止键和阶段 / 步数；
  - 上下文面板重做：大号占比 + 已用 / 窗口、整窗进度条（有色段只占已用）、六桶图例（token + 百分比）、
    剩余空间、本会话统计与底部压缩入口；有运行时面时再显示自动压缩阈值（`kernelCompactionRatio` ×
    （窗口 − 输出预留），与 core `shouldCompact` 同式）与「距自动压缩还有」；
  - 主侧栏瘦身：去掉品牌行与 Bots & Teams 区块；Bot 独立成页（左轨目的地，含 Team 与派发记录）；
    分享入口收进账户菜单；
  - 设置页：页头加发丝分隔线、导航选中态加 2px 竖标；联网搜索「出站权限分级」中文化，
    四条说明从左栏控件列改回左列（并修掉 `StatusDot` 被 `width:100%` 拉成一条渐变横条的样式事故）；
  - 插件市场：发现页改为两列卡片墙（精选 shelf 独占一行），已安装页同样卡片化；
    修掉一条 `:has()` 选择器会把任意单卡 shelf 导致整个发现页栅格全压成单列的老问题。
- **委派与派工纪律**：写型子代理须声明至少两个相互独立的改动目标或在 `context` 中说明独立工作流，
  否则拒绝无依据拆分委派；配置会话成本上限时默认保留 15% 用于最终验收收尾（可用
  `reserveAcceptanceUsd` 或 `reserveAcceptanceRatio` 调整）。相同条件的在途只读任务不再重复
  派发，并提示改用 `wait_for_agents`。
- **经验激活**：在对照实验 `riskDiff > 0` 之外，还要求因果 95% 置信区间存在、有限且下界严格
  大于 0；缺失、非有限、下界不大于 0 时以「统计证据不足」拒绝激活。
- **系统提示词**：主提示词改为面向软件工程、调研与办公的通用任务策略（仅在歧义实质影响结果时
  提问、按可用工具执行验证、仅在复杂度与并行收益成立时委派）；只读档同步精简。
- **编排调度**：同一优先级下按更早 `deadline_ms`、更长未完成依赖链排序；仅在槽位或预算不足时
  优先低预算预留任务，否则保持 `task_id` 顺序。
- **偏好导入导出**：偏好设置不再包含 `telemetry` 项；导入旧版备份时忽略该字段，其余合法偏好
  照常导入。
- **Bot 派发事件溯源**：`user_message.origin` 增加 `bot_dispatch` 来源，`agent_spawned`/
  `agent_result` 增加可选 `requestId`/`botId`/`teamId`；`replay()` 仍逐字原样返回，旧日志缺字段
  保持兼容。
- 持久工具授权按本机工作区保存，验证配置变更后需要重新批准。升级后可在审批提示中重新保存常用授权。
- **许可**：改为 **AGPL-3.0-only**（open-core；商业授权见 [`LICENSING.md`](LICENSING.md)）。
- **仓库面**：公开树移除内部证据、台账与历史研究材料；公开 CI 改为 `pnpm verify`（31 道产品契约门）。
- **首次启动**：桌面空屏恢复 `firstRunSub` 说明，首次打开能看到产品用途。
- **CI 最小权限**：`verify` 工作流由默认写权限收紧为 `contents: read`。
- **CI 并发组**：`verify` 按 `workflow + ref` 分组，同一 ref 上**被取代**的旧趟被取消，
  最新那趟仍跑完并给出读数。连续推送时不再叠出多趟并行——省的是计费分钟，判读口径不变。
- **默认分支更名**：`zcode` → `main`（`zcode` 作为默认分支名非常规，且落后活跃线）。

### 修复

- **CDS 实测探针坏了却一直没声响**：`apps/desktop/scripts/cds-values-probe.cjs` 缺了 `geom` 助手、
  还多了一个 `};`，从公开树首版起一跑就 `Script failed to execute`——依赖它的 14 条
  「真机 getComputedStyle」判卷因取料文件不存在而静默跳过。补回几何读数并修语法；重跑探针后
  46 条 CDS 判卷全过。新增 `script-syntax.test.ts` 把 84 个 `scripts/*.cjs` 逐一解析。
- **长会话流式卡顿**：400 轮夹具（约 5.7 万 DOM 节点）里每帧样式重算约 150ms，帧 p95
  254ms。两处 `:has()` 判据换成等价属性（`data-picking`），屏幕外的助手行、过程带与用户
  气泡用 `content-visibility: auto` 移出重算面（用户行本体不裁——时间戳浮层挂在行框外）。
  同一夹具 p95 103ms，滚动/跳轮/查找/全选行为不变。
- **首页首发等待反馈**：`Stream` 是懒加载分包，首次发送时 Suspense 兜底是 null ⇒ 按回车后
  屏幕约 300ms 什么也没有，等待 Logo 才出现。Suspense 现在在 `pendingSession` 时渲染同一行
  等待占位（与 `Stream` 首事件前的等待行共用一个组件），首页首发即刻有反馈。
- **插件收藏的选中态丢失强调色**：列表与详情两处收藏钮的 `plugin-favorite` 类在改版时被漏掉，
  而 `plugins.css` 的 `[aria-pressed="true"]` 规则还留着 ⇒ 点了收藏星标只是填色、不变品牌色。
  两个按钮都补回该类。
- **失败工具重放**：同一失败工具提交被 provider 以相同 `requestId` 原样重放且本轮无新提交时，
  复用旧失败回执并发出 `error` 事件终止，不再重复执行或耗到步数上限。
- **工具与验证结果校验**：插件/MCP 返回的非布尔 `ok`（如字符串 `"false"`）按失败处理并保留原始
  回执；`verify` 钩子聚合 `ok=true` 但任一命令结果失败时按失败处理并保留失败命令，不再误报绿。
- **上下文投影**：`tool_call` 与 `tool_result` 按出现次序配对，避免工具执行期间的插入正文隔断
  紧邻关系，或跨回合复用同一 id 时旧结果冒充新调用。
- **DeepSeek 原生请求**：思考档位改由顶层 `reasoning_effort` 传递（`thinking.type` 仅作开关），
  工具调用回放同源 `reasoning_content`，缺失同源思考内容时在发送前报错。
- **Provider 重试**：解析流式错误里的完整错误 JSON，识别显式不可重试标记（如
  `retry_policy=false`、`retryable=false`、`should_retry=false`、`invalid_parameter_value`）后
  直接失败并展示可读错误体，不再盲目重试。
- **焦点恢复**：按 Esc 关闭检查器或窗格后，焦点回到打开它的触发入口（不可用时回退到改动入口或
  输入框）；有弹层或审批框打开时不会误关底层检查器。
- **进化反思**：反思轮改用与主轮、沉淀轮相同的系统前缀（含演进注记与质量笔记），不再与主轮分叉
  前缀缓存。

> ⚠️ 本节只记**对外可见**的变化。门禁读数、判卷条数、当前进度一律不进本文件。

---

## 0.2.0 — 2026-10-30

桌面端进入开发者预览形态（仍为 ad-hoc、未公证；受众边界见 ADR 0004）。

### 新增

- Electron + React 桌面壳：项目与会话、模型/权限档、插件/记忆/自动化、设置页与命令面板。
- 数据可携带：偏好导出/导入/恢复默认、诊断包、许可证导入、记忆导出、用量 CSV。
- 发布与支持：版本/构建来源（build-info）、启动更新提醒、DMG（含 Applications 快捷方式）、
  打包态冒烟、`--doctor` 诊断。
- 安全与诚实：演示 provider 显式标识「演示模式」，未配置更新源/插件目录/许可证显示显式状态。
- 打包可核对：版本化的运行依赖锁、`release.json`、`SHA256SUMS`，依赖声明漂移会拒绝打包。

### 不在本版

- 不在本版：Apple 公证、自动下载/安装更新、英文界面（Developer ID 签名同暂缓）。

---

## [0.1.0] - 2026-10-06

首个内测版（B1：自用/内测开发者先行；受众与范围裁决见
[`docs/adr/0002-v1-audience-b1-internal-beta.md`](docs/adr/0002-v1-audience-b1-internal-beta.md)）。

### 新增

- CLI 交付面：`cairn <任务>` 目标轮、`--goal` 目标模式、四档 `--mode`、`--replay`/`--fork`/`--compact`、
  `--serve`（调度器常驻）、`--provider demo`（零凭据预录剧本）
- 本版新增：`--version`、`--doctor`（环境自检：Node/凭据在位/沙箱/工作区可写，不回显密钥值）、
  `scripts/install.sh`

### 不在本版交付面

- 0.1.0 时不在交付面：桌面端（`apps/`，ADR 0001/0002 裁决；桌面端见 0.2.0）
- npm 发布（B2 门，见 [`docs/b2-checklist.md`](docs/b2-checklist.md)）

<!--
  链接区：Keep a Changelog 的惯例。增版本时同步加一行 [x.y.z] 链接。
  首版没有 compare 基准（仓库创建时的提交即 0.1.0 的落点）。
-->
[未发布]: https://github.com/W117C/cairn-harness/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/W117C/cairn-harness/releases/tag/v1.0.0
[0.1.0]: https://github.com/W117C/cairn-harness/releases/tag/v0.1.0
