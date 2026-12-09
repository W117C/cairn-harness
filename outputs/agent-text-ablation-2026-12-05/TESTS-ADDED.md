# 收口清单：把反复出现的故障模式转成可执行检查

日期：2026-12-05。范围：本轮审核中实际出现的、有证据的故障模式。
每条都写「文本原话 → 为什么文本不管用 → 现在由什么代码守」。

不含「我觉得应该加」的条目。**只有本轮真的踩过、并且真的落了代码的才在这里。**

---

## 1. 事件类型没有封闭集合 → 拼错/新增类型静默通过

**故障模式**：`src/events/types.ts` 里的类型是字符串字面量联合，
新增一个 `agent_thought` 或拼错一个 `agent_thougt`，编译器不会拦——
因为读取端普遍写 `switch` 的 `default` 兜底或 `includes()` 白名单，两条路都是「不认识就放行」。

**文本为什么不管用**：`AGENTS.md` 的 `## Event log` 一节写着
「新增事件类型必须同时更新消费端」——这是规则，不是检查。
代理读完照做是运气，不照做没有后果。

**现在由什么守**：
- `src/events/types.ts` 导出 `CONTROL_RECORD_KINDS`（4 项）与 `DESCRIBES_AGENT_ACTION`（35 项）。
- `scripts/lib/event-kind-face.ts` 从源码里抽取「被引用的类型字面量」，与两个集合对账。
- `tests/event-kind-face.test.ts`（9 条）。
- `scripts/event-kind-check.ts` 作为独立门，已登记 `package.json:83` 与 `scripts/gate-manifest.ts:182`。

**反向验证**（做过）：往源码里注入 `agent_thought` → 门变红。
只写检查不验红，等于不知道它断言了什么。

---

## 2. 否定断言只从两种读法取料，漏掉最常用的那一种

**故障模式**：`apps/desktop/tests/negative-assertion-surface.test.ts` 原本只认
`readFileSync(...)` 和 `import ... from` 两种写法。
但仓库里最常用的是本地 `read()` helper——抽样 6 个文件，**全部数到 0**。
也就是说这个门对大多数测试文件是空转的。

**文本为什么不管用**：没有任何文本说过这件事，因为它不是「有人违反了规则」，
是「检查本身有盲区」。**规则文本天然看不见自己的盲区。**

**现在由什么守**：
- 补第三种读法（整面 `app-surface.ts` helper）。
- 补完后门立刻变红，报出 16 个未登记位点。
- 迁移 13 个测试文件改读整面；18 条确实要单文件读的登记进 `SINGLE_FILE_NEGATIVES`，
  每条带实测理由。
- 棘轮：`change-diff-state.test.ts` 现在上限 1、实际 0。

**反向验证**（做过）：删掉这次修复 → 门立刻红并点名。

---

## 3. 断言恒真：被过滤过的集合上断言「没有 X」

**故障模式**：`apps/desktop/tests/cds-parity.test.ts` 里有一条
「`mappings` 里没有字面量颜色」。但 `mappings` 在构造时**已经被滤成 `var(--…)` 形状**，
所以那条断言永远为真——它测的是一个不可能出现的东西。

**文本为什么不管用**：这是「检查写错了」而不是「人做错了」。
`AGENTS.md` 的 `## Design-system parity` 说「CDS 映射必须逐字节」，
那条文本是对的，但管不到检查内部的数据形状。

**现在由什么守**：
- 改用未过滤的 `allDeclarations`，白名单 `--cairn-cds-scope`。
- **反向验证**（做过）：注入 `--bg-999: #fcfcfb;` → 门变红并点名那个变量。

**通用判据**：一条「不存在 X」的断言，必须能回答「如果 X 存在，它是怎么进到这个集合里的」。
答不上来，那条断言就是恒真的。

---

## 4. 装配错误伪装成「实验结论」（本轮最新、最贵的一条）

**故障模式**：消融实验跑了 18 份会话，A/B/C 三条件全是满分，极差 0。
我第一反应是「任务太简单，触到上限」——一个听起来很专业的归因。
真实原因是 `codex -C` 的 cwd 在 `fixtures/bench/<task>/`，
而 `AGENTS.md` 写在副本根，codex 向上查找时**不认中间祖先**，
于是回落到 `~/.codex/AGENTS.md`。三个条件在代理眼里逐字相同。

**文本为什么不管用**：这是本轮最讽刺的一条——我们正在审核「文本值不值得留」，
而差点用一个错误的实验结论去删掉 176KB 文本。
`PREREGISTRATION.md` 写了 R1–R4、写了噪声保护，**没写「条件是否真的生效」**。

**现在由什么守**：
- `outputs/agent-text-ablation-2026-12-05/INVALIDATED.md` 记录根因与证据。
- 重做时必须先跑「注入断言」：从 rollout JSONL 取注入正文，
  断言 `includes(<条件独有标记>)`，不匹配就硬失败，不许进入评分。
- **通用判据**：任何 A/B 对比，先证明「A 和 B 在受试者眼里不同」，
  再证明「B 比 A 好」。顺序反了，第二个结论永远是假的。

---

## 5. 这类检查的共同形状

上面四条其实是一条：

> **文本描述不变量，检查验证不变量。**
> 文本的失效方式有两种——人不照做，和检查本身空转。
> 第二种更危险，因为它给你「已覆盖」的错觉。

所以审核面向代理文本时，判据不是「这句话对不对」，
而是「这句话守的那个不变量，有没有一段代码在替它守；如果有，那段代码有没有被反向验证过」。

---

## 本轮实际改动的文件

| 文件 | 动作 |
|---|---|
| `src/events/types.ts` | 新增 `CONTROL_RECORD_KINDS`、`DESCRIBES_AGENT_ACTION` |
| `scripts/lib/event-kind-face.ts` | 新增 |
| `tests/event-kind-face.test.ts` | 新增（9 条） |
| `scripts/event-kind-check.ts` | 新增 |
| `package.json` | 登记 `event-kind-check` |
| `scripts/gate-manifest.ts` | 登记 `event-kind-check` |
| `apps/desktop/tests/negative-assertion-surface.test.ts` | 补读法 C + 18 条登记 |
| `apps/desktop/tests/cds-parity.test.ts` | 改用 `allDeclarations` + 白名单 |

门禁读数：`pnpm --dir apps/desktop verify` → typecheck ✓ / design-tokens ✓ /
新增失败 0 / 持续失败 7（全在真基线 `3ecc9b21`）。`pnpm gate-check` 通过。
