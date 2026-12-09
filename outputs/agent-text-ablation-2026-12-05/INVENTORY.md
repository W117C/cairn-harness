# 清点与分类：17 个面向代理的非结构化文本

取数时间 **2026-12-05**，分支 `snapshot/2026-12-03-ui-fix`，HEAD `13f4fdbe`。
字节数用 `wc -c` 实测。

---

## 1. 清单（合计 175,912 B）

| # | 文件 | 字节 | 谁在读它 | 读者是代理吗 |
|---|---|---|---|---|
| 1 | `AGENTS.md` | 7,975 | codex 自动注入（实测进 `world_state.state.agents_md.text`） | **是**（唯一真正被自动注入的） |
| 2 | `STATE.md` | 4,868 | 人 + 代理手动打开 | 半 |
| 3 | `CONTRIBUTING.md` | 8,435 | 人 | 否 |
| 4 | `README.md` | 27,866 | 人 | 否 |
| 5 | `BLOCKED.md` | 14,881 | 人 + 代理手动打开 | 半 |
| 6 | `docs/README.md` | 1,828 | 人 | 否 |
| 7 | `docs/DOCS-MAP.md` | 1,488 | 人 | 否 |
| 8 | `docs/CODE-WIKI.md` | 32,407 | 人 + 代理手动打开 | 半 |
| 9 | `docs/REPOSITORY-STATUS.md` | 5,582 | 人 | 否 |
| 10 | `docs/ROADMAP.md` | 7,374 | 人 | 否 |
| 11 | `.agent/config.json` | 1,536 | **工具**（读它，不是读它的散文） | 否（是配置） |
| 12 | `.agent/plugins/*/SKILL.md`（`cairn-gates`） | 4,054 | 代理按需读 | **是** |
| 13 | `.agent/plugins/*/SKILL.md`（`cairn-verify`） | 4,464 | 代理按需读 | **是** |
| 14 | `PULL_REQUEST_TEMPLATE.md` | 2,858 | 人 | 否 |
| 15 | `CODEOWNERS` | 1,749 | **GitHub**（机器解析） | 否（是配置） |
| 16 | `scripts/ci/README.md` | 11,346 | 人 | 否 |
| 17 | `apps/desktop/DESIGN.md` | 37,201 | 人 + 代理手动打开 | 半 |

**第一个发现**：17 份里真正被**自动注入**代理上下文的只有 `AGENTS.md` 一份。
其余要么是人的文档，要么要代理主动去打开。
（实测：16 份会话里仓库内只读了 `README.md`、`package.json`、`src/`、`tests/`，
见 `leakage.md`。注意本轮条件文本未被注入，这条不能当「仓库文档无用」的证据，
只能当「小任务下代理不主动翻文档」。）

---

## 2. 三类分类

按业主要求分三类：**重述代码/类型**（删）、**可强制执行**（转成门/测试后删文本）、
**无法简化的判断**（简洁才可留）。

### 2.1 重述代码或类型 ⇒ 删

| 出处 | 重述了什么 | 真相在哪 | 处置 |
|---|---|---|---|
| `AGENTS.md`「Architecture」 | `src/` 不许 import Electron / UI；`apps/desktop` 可以 import `src/`，反向不行 | `scripts/desktop-boundary-check.ts`（门已在 `GATES`） | 删文本，留一句指针 |
| `AGENTS.md`「Renderer layering」分层与行数上限 | `state → derived → components/panes → App.tsx`；每文件 ≤1200 行、`App.tsx` ≤900 | `pnpm renderer-layer-check`（门已在 `GATES`） | 删分层重述，留「怎么跑」 |
| `AGENTS.md`「Design-system parity」`vendor/cds-official/tokens.css` 逐字节 vendored | sha256 在 `UPSTREAM.json`，条数在抽取记录里 | `apps/desktop/tests/cds-parity.test.ts` | 删文本 |
| `AGENTS.md`「Design-system parity」`cds-adapter.css` 只映射不抄 | 「每条右边是 `var(--官方)` 或 `from var(--官方)`」 | **已在本轮改成真断言**（原断言空转，见下） | 删文本 |
| `AGENTS.md`「Conversation rail」左轨 + 24px 间距 | 具体像素值 | `apps/desktop/tests/conversation-rail.test.ts` | 删文本 |
| `docs/CODE-WIKI.md` 整份（32 KB） | 符号索引——`grep` 能生成 | 代码本身 | **删整份**（见 §3 理由） |
| `docs/REPOSITORY-STATUS.md` | 目录结构描述 | 文件系统 | 删 |
| `CODEOWNERS` | 谁拥有哪些路径 | GitHub 解析它，不是散文 | 保留（它是**机器配置**，不是文本） |
| `.agent/config.json` | 配置 | 工具解析 | 保留（同上） |

### 2.2 可强制执行 ⇒ 转成门/测试，然后删文本

| 出处 | 规则 | 转成了什么 | 状态 |
|---|---|---|---|
| `AGENTS.md`「Event log」第 1 条：新事件类型只允许是日志结构控制记录 | 「白名单是有限集」 | `scripts/lib/event-kind-face.ts` + `src/events/types.ts` 两张表（`CONTROL_RECORD_KINDS` / `DESCRIBES_AGENT_ACTION`）+ **门 `scripts/event-kind-check.ts`** | **本轮新增**，已进 `GATES`，反向验证会红 |
| `AGENTS.md`「Renderer layering」最后一条：否定断言必须读整面 | 「单文件 `not.toContain` 代码一搬就空过」 | `apps/desktop/tests/negative-assertion-surface.test.ts` 的取料面 | **本轮修好**：原取料面只认两种读法，仓里最常用的第三种一条都不认 ⇒ 6 个真文件数到 0 而门一直绿。补上读法 C 后立刻报出 16 个未登记位点，全部处理 |
| `AGENTS.md`「Design-system parity」adapter 不许抄字面量 | 见上 | `cds-parity.test.ts` 那条断言 | **本轮修好**：原断言先滤后筛，字面量进不了被测集 ⇒ 恒真。改成读未过滤集 + 一条白名单，注入 `--bg-999: #fcfcfb;` 立刻点名 |
| `AGENTS.md`「Verification」每条 `pnpm` 命令与仓内路径必须真实存在 | 「文档里点名的命令要能跑」 | `scripts/lib/agents-command-face.ts`（9 条判卷） | 已有 |
| `AGENTS.md` / `STATE.md` 的字节预算、禁手抄观测值、禁行号指针、禁追注 | 文档卫生 | `scripts/docs-check.ts` D-1…D-13 | 已有 |
| `AGENTS.md`「Working tree」不许改冻结判卷文件 | 「冻结面不许动」 | `gate-check` 的 H7 冻结表双向一致 | 已有 |
| `AGENTS.md`「HEAD verification」`mutate-verify` 量的是 HEAD 不是工作树 | 隔离护栏 | `scripts/mutate-verify` 自带 guard | 已有 |

### 2.3 无法简化的判断 ⇒ 只在简洁时保留

| 出处 | 判断内容 | 为什么不能机械化 | 保留理由 |
|---|---|---|---|
| `AGENTS.md`「Working tree」保留别的会话的脏改动，不 reset/stash | 多会话共享工作树的纪律 | 「这条改动属于谁」机器判不了 | 保留（一句） |
| `AGENTS.md`「Working tree」不许为了让检查变绿而削弱断言 | 判卷的完整性 | 「削弱」需要看意图 | 保留（一句） |
| `AGENTS.md`「Verification」8 GB 机器上默认 worker 数会超订，超时是负载产物不是回归 | 环境相关的判断 | 「这次超时是负载还是回归」要人判 | 保留（一句 + 一条命令） |
| `AGENTS.md`「HEAD verification」报告要分「已验证/未验证/有风险」 | 诚实报告的格式 | 无法自动判「报告诚实吗」 | 保留 |
| `AGENTS.md`「UI polish loop」先根因、一次一提交 | 工作方式 | 同上 | 保留（两句） |
| `AGENTS.md`「Documentation layers」哪份文件是「规则」哪份是「状态」 | 文档职责划分 | 语义判断 | 保留（四行表） |

---

## 3. `docs/CODE-WIKI.md` 单独说明（31.6 KB，占总量 18%）

**先纠正我自己的一个错误**：本节初稿说它是「符号索引：把哪个函数在哪个文件抄成表格」
并建议删整份。**那个描述是错的。** 实测：375 行里只有 10 行表格，正文是 17 节
设计不变量（事件流重放契约、权限四层序、worker 生命周期、LSP 能力协商、MCP 断线、
hook 声明域…）。它恰恰属于「无法简化的判断」，不是「重述代码」。

### 3.1 它真正的问题（不是「抄了代码」）

1. **不受任何门管新鲜度**：`LIVE_PAGES` 里虽有它，但 D-2「禁手抄观测值」判的是**观测值**，
   不是**不变量陈述**——所以「`tool_result.exitCode` 缺席 ≠ 0」这类断言从来没有被检查过
   是否仍与代码一致。这是真问题。
2. **它抄了页码**：`第 1074 页`、`第 1331 页`、`第 675 页` 这类引用无法解析、无法校验。
   这是可以机械修掉的部分（改成符号名或 commit sha）。
3. **16 份会话里没被打开过**——但条件文本未被注入，这条撑不起删除结论（见 `leakage.md`）。

### 3.2 处置建议（修正后）

**不删。** 改为：
- 把「第 N 页」这类不可解析引用换成符号名 / commit sha；
- 把能被代码断言的不变量转成检查（本轮已做一条：事件类型封闭集合，见 `TESTS-ADDED.md` §1）；
- 剩下的保留。

原建议「删整份改成一句 grep」已作废——那句话会删掉 17 节设计判断。

---

## 4. 本轮实际改动清单

| 文件 | 改动 | 自证 |
|---|---|---|
| `scripts/lib/event-kind-face.ts` | 新增（纯函数门） | `tests/event-kind-face.test.ts` 9/9 |
| `scripts/event-kind-check.ts` | 新增（把纯函数喂真仓，印人读逐条） | 注入 `agent_thought` ⇒ exit 1 并点名 |
| `scripts/gate-manifest.ts` | 登记 `event-kind-check` | `pnpm gate-check` 通过 |
| `package.json` | 登记同名 script | 同上 |
| `src/events/types.ts` | 新增 `CONTROL_RECORD_KINDS` / `DESCRIBES_AGENT_ACTION` | `tests/events.test.ts` 39/39 |
| `apps/desktop/tests/negative-assertion-surface.test.ts` | 补「读法 C：本地 `read()` helper」 | 删掉修复 ⇒ 立刻红并点名「条数归零」 |
| `apps/desktop/tests/cds-parity.test.ts` | 字面量断言改读未过滤集 | 注入 `--bg-999: #fcfcfb;` ⇒ 点名变红 |
| 13 个 `apps/desktop/tests/*.test.ts(x)` | 否定断言从单文件改读整面（面上已无该串的）或登记理由（面上还有的） | 全量 3313 用例，新增失败 0 |
