# 内核模块审计（2026-11-30）

## 本轮新发现：`plugins-check` 的 C3 契约漂移 + 门耗时

### 现象

`pnpm plugins-check` 红：**41 ✅ / 1 ❌ / 1 未证**，C3 报
「超时 hook 非阻塞（loop 继续，工具照常走注册表查表）」。

### 根因（已取证）

- 2026-11-27 `acf840b4 fix(tools): close git force and hook fail-open gaps` 把 PreToolUse 的
  **所有策略故障**（超时 / 非零退出 / 拒跑）改成 fail-closed：`src/agent/plugins/hooks.ts`
  的 `policyFailure` 在 PreToolUse 上置 `blocked=true`。
- 同笔提交更新了 `tests/plugins-hooks.test.ts`（`超时 blocked=true`）与
  `tests/plugins-hook-handlers.test.ts`（`超时 fail-closed`），但**漏了门脚本**
  `scripts/plugins-check.ts` 的 C3 仍断言旧契约「超时后继续跑到 unknown tool」。
- 文件头也还写着「其他非阻塞错误」——与实现相反。

### 修法

- C3 改钉新安全契约：`[hook blocked]` + 理由含「超时被强杀」；C4/C5 继续钉
  「确实等满 timeout 窗口」与「SIGKILL 强杀」。
- 文件头同步成：PreToolUse 的其他策略故障一律 fail-closed，其余事件非阻塞。
- **没有改实现**：fail-closed 是 11-27 的安全裁决，门是过期的一方。

### 门耗时（同轮优化）

同一道门实测 **326s**（文档预算 15.4s）。原因：暗卷两源各 `git clone` 180s 超时 × 重试。
改成：

- 单源克隆 60s（网络可达性预算，不是克隆性能目标）；
- 克隆前 10s `git ls-remote --exit-code` 预检；不可达的源直接跳过（仍走「未证」出口）。

现读：**81s，42 ✅ / 0 ❌ / 1 未证**（`community-plugins` 预检不可达，`anthropics/skills` 成功）。

## 本轮新增接线：三个 test-only 模块进生产

`src/main/post-run-readings.ts` 每场收束时：

- `acceptance-sampler` → 两行读数：`[acceptance] 验证红自愈率` / `spawn 路由决策覆盖率`；
  分母 0 明确写「不可测」，不折成 0。
- `session-cursor` → 每场做一次 `encodeCursor → decodeCursor` round-trip 自检；失败写
  `[session-cursor] 游标自检失败`（续跑指针坏了必须当场可见）。
- `agent-thread-projector` → 从全量事件投影逻辑 agent 线程，异常写 `[agent-threads]`（如 late-result）。

三个模块此前都只有 tests 引用；现在都有真生产消费者，且仍然只观测、不落流、不抛。
判据：`tests/post-run-readings.test.ts` 新增两条（不可测读数、游标 round-trip + 孤立 late-result）；
核心全量 **735 文件 / 8,682 条全绿**。

## 模型矩阵（发现能力）

`discovery-probe.mjs`，每模型三题（automation / subagent / fs_ops）：

| 模型 | 首跳 tool_search | 激活后直调 | full 对照 |
|---|---|---|---|
| `deepseek-v4-flash` | 3/3 | 3/3 | 3/3 |
| `hy4flash-free` | 3/3 | 3/3 | 3/3 |
| `minimax-m3.1-flash` | 3/3 | 3/3 | 3/3 |
| `glm-5.3-flash` | 3/3 | **3/3** | 3/3 |

`glm-5.3-flash` 早先 5/9 的题面是「只做工具选择：现在只发工具调用，不要执行、不要解释」——
「发 tool call」与「不要执行」互相矛盾，glm 把它读成「不要调」。改成不矛盾的严格题面
「现在直接发一个 tool call，不要解释」后，同一模型 **3/3** 直调（automation / subagent / fs_ops）。
四个模型现在都是 3/3；全量面对照 12/12。

## 桌面套件（本轮已跑，已全绿）

`pnpm --filter cairn-desktop test`：**463 文件全绿 / 3171 通过 / 2 跳过**（3173 条，34.64s），
`desktop-boundary-check` 绿。此前 2 条 P2 证据红（renderer digest 过期 + PNG 字节数不符）已通过
重跑 `pnpm --filter cairn-desktop parity:p2` 重签证据修掉：1016/1018 PASS、captures=316、
status=blocked（这是 P2 设计上的「blocked 但证据完整」），`tests/p2-evidence.test.ts` 3/3 绿。

## 模块接线：53/53 有非测试消费者

新增 `scripts/module-wiring-check.ts`（已进 `GATES`）：扫 `src/agent/eval`、`src/agent/evolution`、
`src/agent/impact`、`src/main/evolution`、`src/main/evolve`、`src/verification` 六个目录，
每个模块必须至少有一个生产或脚本消费者。现读：**53 个模块 / 40 个进生产 / 13 个只由 CLI 脚本消费 /
0 个 test-only**。

其中 `src/main/evolution/gate-runner.ts` 此前**零消费者**（doc 说「生产接线在 scripts 侧」但没人接）。
本轮新增 `scripts/evolution-gate.ts` + `pnpm evolution-gate`：从 registry 读 staged 包，
按 manifest 声明的门逐道跑 `pnpm run <gate>`，结论经 `recordGate` 落账。

13 个 script-only 模块逐项（模块 → CLI 入口）：

| 模块 | 脚本入口 |
|---|---|
| `eval/metacognition` | `loop-eval` / `metacognition-study` |
| `eval/study` | `metacognition-study` |
| `eval/task-set` | `evolution-eval` / `loop-eval` / `metacognition-study` |
| `main/evolution/evaluator` | `evolution-eval` |
| `main/evolution/gate-runner` | **`evolution-gate`（本轮新增）** |
| `main/evolve/experiment-candidate` | `evolve-promote` |
| `main/evolve/offline-eval-store` | `evolve-eval` |
| `main/evolve/promotion` | `evolve-promote` |
| `main/evolve/reflect-operator` | `evolve-reflect` |
| `main/evolve/skill-synthesis` | `evolve-skill` |
| `verification/bot-report` | `bot-report` |
| `verification/conformance` | `standard-report` |
| `verification/summary` | `verify-all` |

## head-cert / mutate-verify（本轮整跑）

- **head-cert（HEAD `ec139f12`）**：27 道门跑到 27 道，**红 1 道**：`desktop-test`（HEAD 只有 461 个桌面判卷文件，
  主树 463；8 文件 / 10 条红）。同一 HEAD 核心判卷 **731 文件 / 8,666 条全绿**，其余 26 道门全绿。
  这是 **HEAD 缺了主树里未入库的桌面判卷**，不是内核回归。
- **工作树 head-cert（临时提交 `72898dd`，含全部在飞桌面文件）**：**27/27 全绿**，
  核心 735 文件 / 8,684 条全绿，桌面 463/463 全绿。这证明当前工作树没有任何内核/桌面红；
  唯一缺口是 HEAD 没把这些桌面文件入库（属于另一条线，本轮没有替它提交）。
- **mutate-verify**：**整跑 1749/1749 条 · 1610.5s · 0 条存活**（HEAD `b936987f`），
  `REDKINDS=survived:0`。此前 4 条红已逐条修掉：sandbox/read 夹具等价、memory 选择器、rp 作用域。
- **检查点**：`2b2b1d06`（read_file 合并）、`bd7f6e20`（未标定价判据）、`97628cd9`（身份/债判据）、
  `cde65cee`（read/sandbox 夹具）、`ace166b7`（模块接线门 + SEMA gate CLI + 27 道 CI 面）、
  `b936987f`（rp 作用域）、`1708df9a`（P1/P2 证据 + P2 summary 字段）、`70e1828a`（recallBlock 类型）、
  `ae92ed58`（memory 锚点对齐）、`ec139f12`（memory 判卷对齐）。
  `mutate-needles-check` 全绿（1754 条，阻断 0），`head-import-face` 0 悬空 / 0 符号缺失。

## 门禁电池（本轮现读）

| 门 | 结果 |
|---|---|
| `typecheck` | 0 报错 |
| 核心 `pnpm test:capped` | **735 文件 / 8,684 条全绿**（maxWorkers=2；最终 HEAD） |
| 桌面 `pnpm --filter cairn-desktop test` | **463 文件 / 3171 通过 / 2 跳过**；`p2-evidence` 3/3 |
| `security-check` | 54 ✅ / 0 ❌ |
| `autonomy-check` | 全过 |
| `plugins-check` | **42 ✅ / 0 ❌ / 1 未证**（网络源） |
| `supervisor-check` | 81 ✅ / 0 ❌ |
| `routing-check` | 40 ✅ / 0 ❌ |
| `no-progress-check` | 6/6 |
| `cost-per-progress-check` | 4/4 |
| `replay-determinism-check` | 4/4 |
| `prune-check` / `fork-check` | 全过 |
| `compaction-check` | 断言全过，1 项未证（无真实摘要凭据） |
| `gym-check` | 33 ✅ / 0 ❌ |
| `map-check` | 全过（87s） |
| `head-import-face` | 文件 1354 / import 边 8208 / 悬空 0 / 符号缺失 0 |
| `web-fetch-check` / `event-semantics` / `session-semantics` / `session-search` | 全过 |
| `e2e` / `sandbox:check` / `gate-check` | 全过 |
| `prompt-surface` / `model-surface` / `tools` / `memory` / `prefix-churn` / `docs` / `repo-hygiene` / `evidence-typecheck` | 全绿 |
| `module-wiring-check` | **53 模块 / 40 生产 / 13 脚本 / 0 test-only** |
| `mutate-needles-check` | 1754 条，阻断 0（提交后） |

## 未处理（登记，不冒充已修）

- **已接线**：`acceptance-sampler`、`session-cursor`、`agent-thread-projector` 都已进
  `post-run-readings`（见上），不再是 test-only。
- **13 个 script-only 模块**：`eval/*`、`main/evolution/evaluator|gate-runner`、`main/evolve/*` 的
  若干阶段、`verification/*`。它们各有 CLI 入口（`loop-eval` / `evolution-eval` / `evolution-gate` /
  `evolve-*` / `bot-report` / `standard-report` / `verify-all`），不是主链接口；`module-wiring-check`
  已把「零消费者」变成红绿。
- **模型矩阵边界**：`glm-5.3-flash` 严格题面已到 3/3（早先 5/9 是题面「发 tool call」与「不要执行」矛盾）；
  仍是两个模型族、三题 × 三 rep，不是全模型矩阵。
- **head-cert**：工作树临时提交 27/27 全绿；HEAD 本身仍缺另一条线的桌面判卷文件，
  本轮没有替它提交。
- **mutate-verify**：全表 1749/1749 已 0 存活；这是 HEAD `b936987f` 的读数，最终 `ec139f12` 只改了
  memory 判卷/锚点，未再重跑 35.6 分钟全表。
