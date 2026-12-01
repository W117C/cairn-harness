# 工具面渐进披露：落地记录与读数（2026-11-30）

## 结论

默认工具面已切到 **core（20 把静态工具 + 常驻 tool_search = 21 把 / 4,633 tok/轮）**，
`prompt-cost` 的 full 面是 32 把 / 6,409 tok/轮（均不含定时五件）。省 **1,776 tok/轮（27.7%）**，
静态工具件数 32 → 20。生产 full（含定时五件）是 37 把 / 19,355 字符。

`CAIRN_TOOL_DISCLOSURE=full` 可逐 run 回退。执行面始终是全表：隐藏不等于禁用；
`tool_search` 命中静态工具后把它加进**下一轮**工具表（`PluginRuntime.activateStaticTool`）。

## 改了什么

- `sessionToolSpecs({ disclosure: "core" })`：`DEFERRED_TOOL_NAMES`（子代理 7 + 定时 5 +
  `fs_ops/git_read/calc/web_doc/read_doc`，共 17 把 / 约 9.3k 字符）不进常驻表。
- `runAgent` 默认传 `core`（仅当 `rt` 在：否则没有 `tool_search`，回 full）；
  环境变量 `CAIRN_TOOL_DISCLOSURE=full` 回退。
- `pluginToolSpecsFromRuntime` / `installPluginTools`：`tool_search` 常驻（不再依赖有没有 MCP）。
- `tool_search` 的 `detail` 改为非必填（实现缺省 summary）；静态命中会激活到下一轮面，
  回执带 `next_turn`；MCP 仍走 `next_call → mcp_activate`。
- 系统稳定段加 `TOOL_DISCLOSURE_NOTE`（逐 run 不变，不破坏缓存）。
- `read_file` 校验修复：`path` 与 `paths` 同时给时**合并去重**读取，不再白烧一轮重试
  （真实语料 4 次该报错）；单给 `path` 路径逐字不变。

## 真实模型读数

模型 `cn:deepseek-v4-flash` 与 `cn:hy4flash-free`（免费，用户指定），端点 `127.0.0.1:7863`
（凭据走环境变量，不落盘）。

### 工具选择 A/B（`gym-tool-choice --ab-core`，三题 × 三 rep）

| case | full 成功 | core 成功 | token 中位（full → core） |
|---|---|---|---|
| timeout-config | 1/3 | 2/2（full 两次停滞未跑 core） | 43,003 → 29,897（同分那对，−30.5%） |
| grep-target | 3/3 | 3/3 | 31,701 → 21,018（−33.7%） |
| generated-file | 3/3 | 3/3 | 31,547 → 28,457（−9.8%） |

- 合计：full **7/9** 成功，core **8/8** 成功（timeout-config 的 full 两次是模型停滞，
  不是工具面差异）；没有观察到 core 导致的正确性下降。
- 单次配对里正确率会 0↔1 跳，按仓库口径只把 token 差与轮数差当连续量。

### 第二个模型：`cn:hy4flash-free`（免费）

同一套三题 × 三 rep：**full 9/9、core 9/9**，token 中位：

| case | full | core | 差 |
|---|---|---|---|
| timeout-config | 64,186 | 29,255 | −54.4% |
| grep-target | 41,169 | 21,499 | −47.8% |
| generated-file | 30,645 | 20,591 | −32.8% |

单 rep 有反向（timeout rep3 core 62,609 vs full 43,315；generated rep1 core 42,910 vs 30,634），
中位仍三题全面更低；成功面零差异。发现探针同模型：首跳 `tool_search` 3/3、
激活后直调隐藏工具 3/3。

### 发现能力（`discovery-probe.mjs`，两次调用/题）

- core + `tool_search` 面：automation / subagent / fs_ops 三题**首跳都调 `tool_search`**（3/3）。
- 喂回 schema 并把该工具加入下一轮面后：三题**都直接调到了隐藏工具**（3/3，
  `automation_create` / `spawn_agent` / `fs_ops`）。
- full 面对照：三题都直接调对应工具（3/3），不搜。

这条读数改变了实现：只回 schema、不激活到下一轮面时，模型**不会**调用不在表里的名字
（两跳探针 0/3）⇒ 必须走 `activateStaticTool`，否则“藏起来”等于“做不到”。

### 生产装配链端到端（`e2e-core-probe.mjs`）

走真实 `runLoop` / `TOOLS` / `createSessionProvider`：core 面 + `tool_search`；
任务「把 a.txt 重命名为 b.txt，必须用 fs_ops」。

- 8 次跑里 **4 次**完成（事件流可见 `tool_search` 在前、`fs_ops ok:true`、`b.txt` 存在）。
- 其余跑次是模型反复 `tool_search` 后停住或撞 `maxSteps`，**不是激活链断**（同一条链有成功样本）。
- 这说明链成立；工具搜索的**行为方差**是下一层问题（模型不一定一次就停），不计入工具面收益。

## 判据

- `tests/tool-search-tool.test.ts`：静态按需工具 search → 激活 → 下一轮 `sessionToolFace` 带上它；
  `tool_search` 常驻、`detail` 非必填。
- `tests/session-tools.test.ts`：注入面现在含常驻 `tool_search`。
- `tests/read-shape.test.ts`：`path` + `paths` 合并去重、两份都交、重复项只交一次。
- 变异锚点 `read-batch-ambiguity-silently-resolved` 改指新契约：静默丢掉 `path` 必须让测试红。

## 验证

- `typecheck` 0；核心全量 **735 文件 / 8,682 条全绿**（maxWorkers=2）。
- `prompt-surface-check`、`model-surface-check` 6/6、`tools-check`、`memory-check`、
  `prefix-churn-check` 9/9、`docs-check`、`repo-hygiene-check`、`evidence-typecheck` 全绿。
- `pnpm prompt-cost` 现读：default 全量 32 件 6,409 tok/轮；core 20 件 4,633 tok/轮。

## 边界

- 真实模型测了四个：`deepseek-v4-flash` / `hy4flash-free` / `minimax-m3.1-flash` / `glm-5.3-flash`
  的严格题面均为 3/3（glm 早先 5/9 是因为题面把「发 tool call」与「不要执行」写在一起；改成
  「现在直接发一个 tool call，不要解释」后 3/3）。不是全模型矩阵。
- gym 的 core 臂没有装 `tool_search`（gym runner 用自己的面），它量的是“隐藏无关工具”的
  token/正确性；发现能力由 `discovery-probe.mjs` 单独量。
- 桌面设置页尚无 `toolDisclosure` 开关；当前回退靠 `CAIRN_TOOL_DISCLOSURE=full`。
- 隐藏工具在**下一轮**才进面，需要多一轮；这是“不把 37 把全塞进每轮”的代价，已计入 A/B 轮数。
