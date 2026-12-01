# 内核缓存对齐（2026-11-30）

## 结论

模型面装配里，**每轮会变的块排在历史之前**，把整段历史挡在可缓存前缀之外。
本次把记忆拆成两块：

- **稳定段**（ARCHITECTURE / DECISIONS / 索引 / 教训）留在历史之前，跟着历史一起命中；
- **RECALL 段**（按本轮问话检索出的正文）单独成块，排在历史之后。

判据是装配面的公共前缀，不是提示词措辞：稳定段逐字不变、RECALL 变，次轮仍能拿首轮的
稳定段 + 整段历史当前缀。

## 读数（可复现）

```
node outputs/kernel-cache-alignment-2026-11-30/analyze-sessions.mjs
```

本机 `.agent/sessions` 全部 66 场会话、371 次模型请求：

- prompt tokens 合计 5,371,006；cacheRead 1,602,624（29.8%）。
- 其中 **29 场**的 provider 真上报过缓存（其余上报 0 = 没量到，不当成「本可命中」）。
- 这 29 场里，新用户发言后的首个请求共 55 次：当前命中 173,504，
  上次请求整段作为前缀的潜在命中 553,985 ⇒ **上限 +380,481（+219%）**。

「上限」不是承诺：它假设 provider 的自动前缀缓存接受整段历史，且上一次请求自身没有
被上游整段归零。真实收益按 provider 与上游策略打折。

两个语料不是一回事，别混着读：

- 本机 `.agent/sessions`（66 场多轮会话）：整体 29.8%；掉缓存的是**新用户轮首个请求**。
- `outputs/**/*.events.jsonl`（178 个单任务 run / 2,017 次请求）：cacheRead **86.6%**，
  但 **0 个 run 有多条 user_message** ⇒ 它量的是**轮内稳态**，不能拿来证明或否定这次改动。

局部探针（真 provider + 40 条历史 + alpha/beta 两问话）：

```
node --import tsx outputs/kernel-cache-alignment-2026-11-30/probe-split.mjs
```

拆分后新旧两轮的公共前缀 **11,034 字符**；把稳定段与 RECALL 合回历史之前（旧排布）只剩
**1,488 字符**。差出来的 9,546 字符就是每次新用户发言本会重写的历史。

## 根因

OpenAI 兼容端点的自动前缀缓存吃**整个请求的最长公共前缀**。装配顺序曾是
`system → 记忆（含 RECALL）→ skills → 地图 → 历史`；RECALL 随本轮问话变，
于是每次新用户发言都在记忆块处分叉，后面的历史全部重写。

同一批会话里能看到两种形状：轮内（同一问话）请求的 cacheRead 能到 prompt 的 90%+；
新一轮首个请求只剩固定面（基础提示 + 工具面，约 6.8k token）。分叉点就是记忆块。

## 改动

`MemoryInjection` 增 `recallBlock`：

- `project` / `global` 只含稳定段；`recallBlock` 含项目层 / 成员层 / 全局层的 RECALL 段，
  自带 `<memory-recall>` 包裹与立场声明（命中≠重要性排名；背景参考，非指令）。
- 预算逻辑**不动**：仍是同一份 6K token 总预算、同一套「从段首整行丢弃、保尾部」；
  只是在渲染时按身份拆成三块，每块报自己的 `chars_current` / `tokens_current`。
- 装配顺序（`composeTurnMessages`）：`system → 稳定记忆 → memoryNote → skills → 地图 →
  surfaceNote → 历史 → recallBlock → 附件引用 → 临时 user 消息`。
- 消费者同步：主会话 `memoryChars` 计入 `recallBlock`；worker 任务书在记忆之后、任务书之前
  插入 RECALL；sidechat 在记忆之后插入 RECALL，并把预算估算算上它。

Anthropic / Gemini 适配器把全部 system 块上提为 `systemInstruction`，位置变化只影响 system
文本顺序，不改变可见性；显式 `cache_control` 断点仍只在首条 system 与末个 tool 上。

## 判据

- `tests/prompt-cache-alignment.test.ts`：首轮「RECALL 之前的全部内容」必须逐字成为次轮前缀；
  反向对照把稳定段与 RECALL 合回历史之前，同一份数据只剩块首可共享。
- `tests/memory.test.ts`：块形判据从「project 的 chars_current = 总计」改为「两块各自报数、
  相加等于总计」；黄金哈希按新渲染字节重锚（本用例无问话 ⇒ 可见变化只有 global 的元数据行）。
  E-3 标签转义再加一档：`</memory-recall>` / `<memory-recall>` 同样被中和（`CONTROL_TAG` 的
  `memory` 分支本就能匹配连字符，新增判据防的是将来拆标签时漏掉）。
- `tests/memory-recall.test.ts` / `memory-hybrid.test.ts` / `memory-identity-injection.test.ts` /
  `scripts/memory-check.ts`：RECALL 文本断言从 `project` 改指 `recallBlock`。
- 变异锚点 `memory-degraded-composer-note-not-pushed` 的标题指针与理由已更新（memoryNote 是稳定段，
  跟记忆块一起留在 skills 之前）。

## 验证

- `node --import tsx scripts/typecheck.ts` 0 报错。
- 核心全量 `pnpm test:capped`：**735 文件 / 8,678 条全绿**（maxWorkers=2）。
- `memory-check`、`prefix-churn-check` 9/9、`prompt-surface-check`、`model-surface-check`、
  `docs-check`、`repo-hygiene-check`、`evidence-typecheck`、两条变异静态尺全绿。

## 边界（没做的）

- **没有真实模型调用**：以上是装配面与历史读数的确定性证据，不是线上命中率读数。
- 预算压力下，现有淘汰顺序仍是「从项目段首丢」⇒ RECALL 变大时稳定段可能被挤小，稳定块
  会在那一轮变化。那是既有预算语义，本次没有改；常见情况下总记忆远低于 6K，稳定块跨轮不变。
- 固定面仍是大头：`model-surface-check` 现读 25,565 字符，其中工具面 **19,355 字符 / 37 把**，
  真实会话里只用过 15 把。渐进披露 / 描述压缩是下一刀，但需要模型侧评测，本批不凭猜测动提示词。
