# 截图 seed fixture

稳定、离线、可重复的测试数据。**不碰你的真实数据。**

## 怎么跑

```bash
cd apps/desktop
pnpm dev                                    # 另开一个终端，保持 vite 在跑
node scripts/snapshot.mjs --dev --seed --out screenshots/baseline-seed
```

`--seed` 与 `--real-profile` **互斥**（脚本会直接退出）——fixture 必须落在隔离面。

## fixture 放在哪里

| 文件 | 作用 |
|---|---|
| `scripts/fixtures/seed-data.mjs` | **唯一数据真相**。改内容只改这里。 |
| `scripts/seed-fixture.mjs` | 落盘器：写文件、签市场缓存、设 mtime。 |
| `scripts/snapshot.mjs --seed` | 调用落盘器 + 冻结时钟 + 拍 seed 专属页面。 |

落盘目标（**都在系统临时目录，每次跑前清空**）：

```
$TMPDIR/cairn-seed-profile/          ← Electron userData（settings.json / 市场缓存 / 用户层记忆）
$TMPDIR/cairn-seed-workspace/        ← 独立工作区（.agent/sessions / .agent/memory）
```

目录名**固定**，不用 `mkdtemp` 随机名：工作区名会显示在标题栏 chip 上，随机名会让每次截图不同。

## 隔离的三条

1. **profile**：`--user-data-dir=$TMPDIR/cairn-seed-profile`，不碰 `~/Library/Application Support/cairn-desktop`。
2. **工作区**：`CAIRN_DESKTOP_WORKSPACE` 指向独立的临时工作区，**不指向真实项目**——否则会在别人的 `.agent/sessions` 里写文件。
3. **用户层记忆**：`M2D_MEMORY_HOME`（`store.ts:40` 优先级最高），不写 `~/.config/cairn/memory`。

## 怎么更新内容

改 `seed-data.mjs` 里对应的导出，然后：

```bash
node scripts/seed-fixture.mjs --print     # 看落盘计划，不写文件
node scripts/snapshot.mjs --dev --seed --out screenshots/新目录
```

可改的东西：`MAIN_SESSION_EVENTS`（对话事件）、`ASSISTANT_MARKDOWN`（助手回复正文）、
`TASK_SESSIONS`（侧栏任务与时间桶）、`MEMORY_PROJECT` / `MEMORY_USER`（记忆卡）、
`MARKETPLACE_CATALOG`（市场条目）、`SETTINGS_OVERRIDES`（面板开关与主题）。

## 内容清单

- **对话**：用户消息 → 读文件(成功) → 运行命令(成功) → 写文件(成功) → 运行命令(**失败**) → markdown 回复（标题/列表/代码块/表格各一处）→ 用量 → **报错条** → **待审批卡片**
- **真实进行中**：另起一场剧本 run（`10-live-running`），见下
- **记忆**：项目层 3 张 + 用户层 2 张
- **市场**：5 个条目 / 2 个货架（精选、写作与文档）
- **侧栏**：6 个任务，含一个 61 字的超长标题（测截断），分布在今天/昨天/过去 7 天/更早四个桶

## 三条硬约束（改之前必读）

### 1. 不放 `agent_spawned`
打开会话时 `applyCrashRecovery` 会给没有终态的 worker 补发 `agent_status: failed` + `agent_result`
并**追加进 JSONL**（`session-handlers.ts:409-428`）。fixture 就不再可重复。

### 2. 不放主会话终态 `agent_status(done/failed/cancelled)`
`derived/stream.ts:291` 的 `interruptTools()` 会把所有 pending 工具行改成 interrupted。

### 3. 进行中的 `tool_call` 不写 `ts`
`Stream.tsx:189` 的 `LiveToolDuration` 按 `now - ts` 跑秒表。写了 ts，每次截图数字都不一样。
缺席 ts ⇒ 不渲染耗时位。

## 可重复性怎么保证

| 漂移源 | 处理 |
|---|---|
| 相对时间标签（「4 小时前」） | `page.clock.setFixedTime(FIXED_NOW)` 冻结渲染层时钟；记忆 `modified` = now-4h、today 桶 mtime = now-2h，都是相对固定 now 的常量偏移 |
| 市场横幅时间戳 | `fetchedAt` 钉成 `FIXED_NOW - 30min` 常量，不用 `Date.now()` |
| 工作区名 / userData 路径 | 固定目录名（见上） |
| 市场缓存签名 | Ed25519 密钥从**固定 32 字节种子**派生 ⇒ 缓存字节完全一致 |
| 主题跟随系统 | `SETTINGS_OVERRIDES.theme = "light"` 钉死 |
| 悬停态 / 滚动条动画 | 沿用 `settle()`：鼠标移出视口 + 合成两帧 + 350ms |

实测（同代码连跑两次，32 张）：**7 张完全相同，13 张仅 ≤10 通道差 GPU 抖动，
12 张有 1–568 像素的抗锯齿噪声**（阶段 2 全程同样现象）。

seed 专属页面逐张：

| 页面 | 总差异像素 | 真实差异(>10) | 判定 |
|---|---|---|---|
| 06-chat-top | 0 | 0 | 完全一致 |
| 06-chat-bottom | 0 | 0 | 完全一致 |
| 07-approval-expanded | 0 | 0 | 完全一致 |
| 06-chat-mid | 28 | 0 | 仅抖动 |
| 07-approval | 28 | 0 | 仅抖动 |
| 09-right-panel | 6 | 0 | 仅抖动 |
| 08-memory | 7 | 2 | 抗锯齿 |
| 03b-plugins-market | 1090937 | 291 | 文字抗锯齿（视觉逐字核对一致）|
| 10-live-running | 4692 | 17 | 侧栏转圈动画相位（x14-24 y512-522，10×10 区域）|

**唯一已知的非确定性元素是侧栏运行指示灯的旋转相位**（17 像素）。
要消掉它需全局禁用动画，那会改变全部 32 张的观感，本轮不做。

### 一个踩过的坑：点击会话必须自验证
第一版只 `mainRow.click()`，两次跑里有一次打开了**别的会话**（列表重渲染时序），
对话页三张全部对不上。现在按 `.session[data-session-id="fixture-main"][data-active="true"]`
确认活动会话，不对就重新展开时间桶再试，最多 4 次。

## 两个已知限制（不是 fixture 能绕过的）

### 市场必显「离线缓存」横幅
`plugin-marketplace-store.ts:292` 命中缓存时 `origin="cache"`，而
`PluginDiscover.tsx:120` 判 stale 的式子是 `origin === "cache" || stale`。
**即使缓存完全新鲜，横幅照样出。** 想要真 `live` 只能起本地 HTTPS 服务
（`CAIRN_PLUGIN_MARKETPLACE_URL` 硬性要求 https，`file://` 会被拒）。
当前选择：接受横幅——它本身也是一个真实 UI 面。

> 另：`fetchedAt` 是常量，超过 24h 后 `age > maxAgeMs` 会再立一个过期旗。
> 因为 `origin=cache` 已经立了横幅，视觉差异预计为零，但**未实测跨 24h 的表现**。

### 会话级「正在运行」：用剧本通道真起一场 run

fixture 会话里那条 unmatched `tool_call` **只会显示「未收到结果」**——
`runningActive=false` 时 `interruptTools()` 把 pending 改成 interrupted。

三条伪造路径都堵死（实测）：
- `window.agent` 被 contextBridge 冻结：`Object.isFrozen === true`，
  `openSession` 描述符 `writable:false, configurable:false`；
  连 `Object.defineProperty(window,"agent",…)` 也抛 `Cannot redefine property`。
- 锁文件 `<logPath>.lock` 不参与 UI 运行态，且会 `ps` 探活，伪造 pid 会被判死。
- `session-subscription.ts:93` 注释明写「活动会话不由事件置位」。

**所以走剧本通道真起一场 run**：`M3A_MAIN_SCRIPT` 指向 `LIVE_SCRIPT`，
`provider-assembly.ts:163` 只要它非空就走 `createMockProvider`，
**与 provider 选择无关，不需要任何密钥，零网络零真实模型调用**。
剧本末尾是 `run_shell: sleep 300`，工具真的在执行 ⇒ 卡片 pending ⇒「执行中」。
截图后点停止按钮收掉这场 run。

产物：`10-live-running.png`。

## 审批卡片为什么要走 IPC 注入

`askBySid` 只由实时 IPC `agent:ask` 填（`session-subscription.ts:137`），
**JSONL 里的 `approval_requested` 不进这张卡**。
所以 `snapshot.mjs` 用 `webContents.send("agent:ask", payload)` 走应用**自己的推送通道**注入——
不改产品代码，payload 与真实 run 发的完全同型。
不带 `sessionId` ⇒ 落 `""` 键，`run-readings.ts:47` 的兜底分支照样显示；
不带 `sentAt` ⇒ 不渲染等待秒表。
