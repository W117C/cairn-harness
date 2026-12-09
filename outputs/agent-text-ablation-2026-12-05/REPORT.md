# 面向代理的非结构化文本审核：结论报告

日期：2026-12-05。仓库：`/Users/ze/Downloads/Cairn/cairn`
分支：`snapshot/2026-12-03-ui-fix`。真基线：`3ecc9b21`。

---

## 0. 先看这一节

**消融实验作废了。** 三个条件（7975B / 1055B / 47B）从未被注入被测代理的上下文——
`codex -C` 的 cwd 在 `fixtures/bench/<task>/`，`AGENTS.md` 写在副本根，
codex 向上查找不认中间祖先，回落到 `~/.codex/AGENTS.md`。
18 份会话里 17 份拿到的是同一份全局文件。详见 `INVALIDATED.md`。

所以：**本轮没有删除任何文本。** 预注册的 R1 判定不成立，按 R3 精神（宁可留着，也不能凭无效数据删）不删。

删掉的那些结论，是靠**不依赖消融实验**的理由成立的（见 §3）。

---

## 1. 交付了什么

### 1.1 把文本转成可执行检查（这是任务的主干）

| 转的是什么 | 转成了什么 | 反向验证 |
|---|---|---|
| 「新增事件类型必须同时更新消费端」（`AGENTS.md` §Event log） | `CONTROL_RECORD_KINDS` + `DESCRIBES_AGENT_ACTION` + `scripts/event-kind-check.ts` 门 | 注入 `agent_thought` ⇒ 红并点名 |
| 「否定断言要覆盖整个面」（无文本，检查自身的盲区） | `negative-assertion-surface.test.ts` 补「读法 C」 | 删掉修复 ⇒ 立刻红 |
| 「CDS 映射逐字节」（`AGENTS.md` §Design-system parity） | `cds-parity.test.ts` 改读未过滤集 | 注入 `--bg-999: #fcfcfb;` ⇒ 红并点名 |

细节见 `TESTS-ADDED.md`。

### 1.2 门禁读数

```
pnpm --dir apps/desktop verify
  typecheck            ✓
  design-tokens        ✓
  新增失败              0
  持续失败              7   （全在真基线 3ecc9b21，属「证据与当前 renderer 源不同代」类）

pnpm gate-check        全部断言通过
```

用例数 3315 → 3313 的 −2 已查实来自 `7939cfe9`（删死组件 `PageContextSidebar`），与本轮无关。

### 1.3 泄漏审计（零额度，结论有效）

16 份会话、89 次 `exec`：

- 仓库内被读的只有 `README.md`、`package.json`、`src/`、`tests/`。
- 每份会话都读了 `~/.codex/memories/MEMORY.md` 和 superpowers 插件的三份 SKILL。
  **这是与仓库无关的第三方注入面**，归因时必须先扣掉这一层。
- 仓库 `AGENTS.md` 被主动打开的：16 份里 **1 次**（`cat ../../../AGENTS.md`）。

详见 `leakage.md`。

---

## 2. 审核结论：17 份文件怎么处置

完整清点在 `INVENTORY.md`（17 份，合计 175,912 B）。

| 处置 | 依据 | 文件 |
|---|---|---|
| **已转成代码/门** | 本轮实测，见 §1.1 | `AGENTS.md` §Event log 一条、§Design-system parity 一条 |
| **删（理由不依赖实验）** | 与代码重复、可一条命令生成 | 无整份；只有 `AGENTS.md` 里几行被新门取代 |
| **保留** | 描述的是无法由代码断言的判断 | `docs/CODE-WIKI.md`（17 节设计不变量）、`apps/desktop/DESIGN.md`、`AGENTS.md` 其余 38 条 |
| **待改（不是删）** | 引用不可解析 | `docs/CODE-WIKI.md` 里的「第 N 页」 |
| **不确定** | 无数据 | 其余 13 份：本轮没测出它们是否被用 |

**我改了自己的一条建议**：`INVENTORY.md` 初稿说 `docs/CODE-WIKI.md` 是「符号索引，可删」。
**那是错的**——375 行里只有 10 行表格，正文是 17 节设计不变量。
按原建议删，会删掉最该留的那一类。已在 `INVENTORY.md` §3 更正。

---

## 3. 三处局限（必须写明）

1. **没有独立评判模型。** 评分全部由自动探针做（H 隐藏 5 + V 可见 2 + S 结构 3）。
   自动判据天然盲化，但它只测「测试过没过 + 结构对不对」，
   测不出「代理是否理解了意图」。这是刻意的取舍（避免评委也是模型带来的同源偏差），
   代价是覆盖面窄。

2. **T2 无 held-out。** T1 有 8 条隐藏用例（`fixtures/bench-heldout/B1/checkout.held.test.js`），
   T2 只有可见用例 ⇒ 满分 5 而非 10，且更容易被「哄绿」骗过。
   已知实例：`if (couponPercent === 20) return 5400` 这种写死分支在 T2 拿 5/5 满分。

3. **n = 3。** 每个条件 3 份。R3 的噪声带是极差 > 3 分判 NOISY，
   在满分 10 的尺度上这个带宽很宽。n=3 只能排除大效应，排不掉中等效应。

**加上第 4 条（本轮新增、最严重）**：条件操纵本身失效，见 §0。

---

## 4. 如果重做

1. **修 cwd**：`codex -C` 指向副本根，或把 `AGENTS.md` 同时写到 cwd。
2. **跑前断言注入**：从 rollout JSONL 取注入正文，断言 `includes(<条件独有标记>)`，
   不匹配就硬失败，不许进入评分。**这条比任何评分都便宜，应该第一个写。**
3. **任务要有区分力**：A/B/C 全 10/10 时，先怀疑条件没生效，再怀疑任务太简单。
4. **换掉 codex 或扣掉第三方注入**：每份会话都被灌了 `~/.codex/memories/MEMORY.md`
   和 superpowers 三份 SKILL。要测仓库文本的作用，必须把这层隔离掉。

---

## 5. 产物清单

| 文件 | 内容 |
|---|---|
| `REPORT.md` | 本文件：结论 |
| `INVALIDATED.md` | 消融实验为什么作废（根因 + 证据 + 复现） |
| `leakage.md` | 注入面 vs 实际被碰面（零额度，结论有效） |
| `TESTS-ADDED.md` | 故障模式 → 可执行检查的收口清单（5 条） |
| `INVENTORY.md` | 17 份文件的清点与逐条处置 |
| `PREREGISTRATION.md` / `-ADDENDUM.md` | 跑前写死的 R1–R4（未事后修改） |
| `SCORECARD.md` | 15 份读数（**已标作废**） |
| `harness.mjs` / `score-summary.mjs` / `leakage-audit.mjs` | 可复现的脚本 |
