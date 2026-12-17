# ADR 0010：动态能力面与可重放底座

- 状态：**已接受**（2026-12-17）
- 决策者：仓库所有者
- 关联：`src/agent/runtime-face.ts`、`src/main/runtime-face-store.ts`、`src/main/evolution/bundle-tools.ts`、`src/main/evolution/bundle-runtime.ts`、`src/main/settings.ts`、`scripts/runtime-face-check.ts`

## 背景

「动态加载内核」这个诉求有四种读法，技术路线完全不同：

1. 用户不重启就能换模型 / 权限 / 插件；
2. 第三方能给 Cairn 写扩展；
3. 降低模型面的 token 成本；
4. 内核本身可替换。

Cairn 的卖点是「同一份 JSONL 能逐字重放、分叉、审计」。第 4 种（内核热替换）与这条卖点直接冲突：
loop 的语义一旦可变，「为什么这轮花了这么多钱、为什么停在这里」就无法归因。

## 裁决

### 1. 动态加载是给「能力」用的，不是给「内核」用的

- **可动态**：配置、工具、插件、技能、MCP server、模块包（SEMA bundle）。
- **保持静态**：loop 语义、事件模型、权限层。要换 loop 走「版本化内核 + 事件记内核版本」，不做运行时热替换。

### 2. 动态能力必须可重放：先记面，再放开

每次 run 在模型请求发出前，把「这一轮按哪张面跑」压成稳定指纹：

- 工具面（模型可见工具名 + 规格字符数）；
- 插件面（插件名 @ 内容指纹）；
- 配置面（只放影响行为的键；provider/model 记**实际拨号**的那一家/那一档，不是设置里的偏好——
  CLI 旗标、环境变量、自进化「便宜档偏置」都能把实际选择改掉，审计要的是「这一轮到底发给了谁」）；
- 应用版本 + 事件协议版本。

指纹里**不放**绝对路径、毫秒时间戳、进程 id（与 `reproducibility.ts` 同一条纪律）。
落盘**两处**：

- **事件流（权威）**：每次 run 在 `user_message` 之后追加一条 `session_meta_update.runtimeFace`，
  随日志一起重放、分叉、压缩。待它的是既有控制记录，不是新事件类型；用 `session_meta_update`
  而不是 `session_meta`，且**排在任务行之后**——任务行必须在最前（`--replay` 的 `#1 任务：…`
  与一批按首行取料的判据都吃这条口径），首行之前插控制记录会让它们一起错位。
- **sidecar（派生）**：`.agent/runtime-faces/<sessionId>.json` 只留最后一张面，供「不读整份日志
  就要最新面」的面板与诊断；两者不一致时以事件流为准。

重放时用 `diffRuntimeFaces()` 对比当前面，逐条点名漂移（工具增删改名、插件指纹变化、配置键变化、版本变化）。
**只报差异，不判好坏**：工具变多可能是用户装了插件，但审计面必须能看见「这次回放用的面与当时不同」。

### 3. 模块包（SEMA bundle）的执行边界：子进程 + 沙箱

`tool` 类包**不在宿主进程内 `import()`**。理由：进程内代码拿到的是宿主的全部权限（密钥、事件流、
文件句柄），而现有信任模型是「内容指纹 + 权限词 + 沙箱」，没有一条能约束进程内代码。

执行形状：

- 包必须声明 `shell.exec`（或 `shell.*`）才可能被执行；缺它拒载，不是默认允许；
- 在 macOS Seatbelt 沙箱里跑（与 `run_shell` 同一条 `runInSandbox` 路径）；
- 网络缺省断网，声明 `net.fetch` / `net.*` 才放行；
- 协议：stdin 一行 JSON `{tool, args, workspace}`，stdout 一行 JSON `{ok, output}`；
- 协议违约 / 超时 / 非零退出都如实报，不猜「它大概成功了」。

模型可见名是 `bundle_<id 去前缀>`，前缀让它与内建工具、MCP scoped 名一眼可分。

### 3.5 回放侧的审计：只报能确证的

`cairn --replay <id>` 在决策链末尾打一段**运行时面对照**（`src/agent/runtime-face-report.ts`）：
应用版本、事件协议版本、以及当前配置面（逐键点名 `mode=default→read-only` 这样）。
三态分得开：**未记录**（旧日志）/ **读不动**（印章形状非法，带行号）/ **与当前一致或漂移**。
没有漂移也要出声——静默等于没查。

**不重算工具面**：回放时没有当时的插件运行时、没有 CLI 的 `omitTools`、没有 Bot 白名单，
重算出来的名字清单必然与当时不同，那是**回放器的局限**而不是「用户换了工具」。
宁可少报一类，不可制造一堆假漂移把真差异埋掉。

### 4. 配置热加载：写路径通知，不做 `fs.watch`

`SettingsStore.subscribe()` 在每次真正落盘后通知 `{before, after, changed}`。
不用 `fs.watch`：跨平台语义不一致，且「文件变了」推不出「哪个键变了」。

生效边界：**下一个 run 起点**。在途 run 的行为不变——同一轮内换配置会破坏重放。

桌面端（v58）有一个真实消费者：main 订阅它并广播 `onSettingsChanged`（载荷只有 changed 键名，
不带值）。界面偏好（主题/字号）即时生效——此前弹出窗只在挂载时读一次主题，主窗改了它不跟；
行为开关仍守上一条边界（下一个 run 起点），收到通知的窗口不会拿它去重载在途 run。

## 备选与为何不选

| 方案 | 不选的理由 |
| --- | --- |
| 内核 loop 运行时热替换 | 语义不可归因；重放失去意义 |
| 模块包进程内 `import()` | 第三方代码拿到宿主全权限，现有信任模型约束不住 |
| 中途追加一条新的 `session_meta` 来记面 | 破坏「首行 = 会话身份」；会波及大量按行号/首行断言的读侧 |
| 只写 sidecar、不进事件流 | 分叉/压缩/拷走一份 JSONL 之后审计面就丢了；sidecar 会被下一次 run 覆盖，看不到「前几轮按什么面跑」 |
| `fs.watch` 做配置热加载 | 跨平台语义不一致；拿不到「哪个键变了」 |
| 全量挂所有 MCP schema | 固定成本随 server 数线性增长（ADR 0006 已裁） |

## 后果

- 新增 `runtime-face-check` 门（RF1–RF9），进 `GATES` 与 `PUBLIC_GATES`；
- 事件流每 run 多一条 `session_meta_update`（控制记录，不进消息历史、不参与投影）；sidecar 目录
  `.agent/runtime-faces/` 保留作派生视图（零 modules/、零会话 = 零行为）；
- `cairn --replay` 末尾多一段运行时面对照（只读；未记录/读不动/漂移三态分得开）；
- 模块包工具只在「账本已激活 + 权限足够」时进模型面；拒载项逐条点名；
- 配置变更对订阅者可见，但在途 run 不受影响。

## 补篇：内核档位（运行起点选版）

「动态加载内核」的第五种读法——**让 loop 自己按任务换一套参数**——与第 1 条裁决（loop 语义保持静态）
并不冲突，只要换的是**参数**而不是**语义**，且换的结果可归因。落地形状：

- `src/agent/kernel-profile.ts` 定义三档 `lean` / `standard` / `deep`，每档只覆盖一组**有界**参数：
  步数帽、思考档、两个返修开关、压缩触发线。loop 的事件模型、权限层、终止语义一个字不动。
- 选档是**纯函数**：显式 `--profile` > 质量档（固定 deep）> 任务形状判据（只读短问答 ⇒ lean；
  长文/多阶段动词 ⇒ deep；其余 ⇒ standard）。同一句话重放必选到同一档。
- `standard` 与产品缺省逐项相同（50 步、两个返修都关、压缩线直接引用 `DEFAULT_COMPACTION_CONFIG.ratio`、不覆盖思考档）
  ⇒ **不选档 = 零行为变化**。档位只能把返修**加上**，不能把用户显式打开的开关摘掉。
- 档位 id 与参数一起进运行时面指纹（`kernelProfileFace()`）⇒ 回放时 `diffRuntimeFaces()` 会逐项点名
  「当时是 deep、步数 120，现在是 standard、步数 50」，而不是只报一句「配置面变了」。
- 返修开关（`kernelAutoVerifyRepair` / `kernelDeliveryRepair`）、压缩触发线（`kernelCompactionRatio`）与
  质量模式（`quality`）记的是**实际生效值**，不是档位表原文：
  `effectiveRepairFlags()` 在装配处把档位、CLI 旗标、质量模式、用户设置合成一次，loop 与运行时面
  吃同一份。deep 档在 `autoVerify` 闸未开时，面里写 `kernelAutoVerifyRepair: false`——
  档位只能加返修，不能凭档位偷开「真跑 lint/test」那道花钱闸。
  压缩线同理：质量档 0.7 或自进化「提前压缩」压过档位表时，面记实际那一档。
- 生效边界与配置热加载相同：**下一个 run 起点**。在途 run 不换档。

### 补篇二：选档依据（自动档必须能解释自己）

档位记进面只回答了「用了哪一档」，没回答「为什么是这一档」。自动档一旦选错（例如把一次
重构误判成普通改代码），用户与回放都看不出判据命中了哪一条，只能猜。因此：

- `selectKernelProfileDecision()` 与选档**同一次计算**产出依据：`explicit` / `quality` /
  `auto:read-only-question` / `auto:long-task` / `auto:deep-hint` / `auto:default`。
  它是纯函数的副产物，不是事后推断——同一输入必得同一依据。
- 依据以 `runtimeFace.kernelReason` 落进同一条印章（**不塞进 `settings`**：那不是配置值，
  塞进去会让配置面指纹随解释变化，把「换了预算」和「换了理由」混成一件事）。
- 依据**不参与任何指纹、不产生漂移**：它是解释，不是身份。旧日志没有这个字段 ⇒ 读侧给 null，
  不折成 `auto:default`（「没记」≠「按缺省选的」）。
- 读侧三处共用同一个 id 表：`cairn --replay` 打一行「内核档位：deep（步数上限 120）· 依据：…」；
  桌面检查器「内核」页把 id 翻成人话；界面不显示 `auto:deep-hint` 这类内部串。

### 补篇三：档位的思考档优先级（一个实测缺陷的修法）

`deep` 档声明「思考高」，但装配点的条件是「只有 `thinking` 缺席才用档位」。生产入口总会把
「用户值 ?? 模型缺省」填进 `thinking`，于是条件恒假——**日志记着 high，请求体里没有
`reasoning_effort`**。审计面与真实行为分叉，正是 ADR 0010 要防的那类失真。

修法不引入新配置键，只把「谁说的」这件事显式化：

1. 生产入口把 `req.thinking !== undefined`（用户真的给了）记成 `thinkingExplicit`；
2. 装配点按 `thinkingExplicit` 判优先级：**用户显式档 > 质量档策略 > 内核档位 > 模型缺省**；
3. 档位给的档先按 `capabilityForModel().thinking.values` **只降不升**地夹取；
   模型一档都不支持 ⇒ 不指定（保持模型缺省），而不是让适配器抛错打挂整场 run。

用户显式 `off` 也算「说过」：档位不得把用户关掉的思考重新打开。

为什么不做「模型自己改 loop」：那等于把 harness 的失败模式（步数烧穿、无限返修、工具面臃肿）
交给被约束方自己裁。档位保留人的最终裁量权，模型只能在档位给定的预算内工作。

### 补篇四：模块包面（SEMA bundle 的可回放绑定）

模块包（可执行 `tool` 包）最初只以工具名（`bundle_<id>`）进 `toolNames`：包内容变了、但工具名没变时，
运行时面指纹不变——审计看不出「同一个 `bundle_x` 其实换了实现」。

补上的形状：

- 每次 run 起点，从「已激活且真正进了模型面」的 tool 包装载结果取 `{ name: "bundle.<id>", fingerprint }`；
  指纹是安装目录的内容快照（与插件同一把 `pluginFingerprintEx`）；快照不完整（bounded/读不到）记 `null`
  ⇒ 归一成 `unrecorded`，不冒充完整绑定；
- 以**可选字段** `bundles` + `bundleFace` 进同一枚印章（`session_meta_update.runtimeFace`）：
  **缺席 = 这个版本没记**（旧日志），不折成空数组；新日志记空数组（本轮没有模块包）；
- `diffRuntimeFaces()` 为模块包单列一面（`bundle`）：新增/移除/内容指纹变化逐条点名；一侧缺席不报；
- 拒载（缺 `shell.exec`）与装载失败逐条点名到控制台；不进模型面的包（拒载/被档位摘掉）不进 `bundles` 面。
