# 泄漏审计：注入面 vs 实际被碰面

日期：2026-12-05。脚本：`leakage-audit.mjs`（读本地 codex rollout JSONL，**零模型调用**）。
样本：`~/.codex/sessions/2026/12/05/` 下 16 份会话（另有 2 份探针会话），89 次 `exec` 调用。

---

## 0. 先声明这份审计的边界

**它不能证明「仓库文本没用」。**

原因见 `INVALIDATED.md`：这 18 份会话里，17 份的 cwd 在 `fixtures/bench/<task>/`，
而条件文本写在副本根，codex 向上查找时不认中间祖先，回落到 `~/.codex/AGENTS.md`（4756B）。
也就是说，代理根本没看到仓库的 `AGENTS.md`。

所以下面所有读数只能说明一件事：**在这个任务规模下，codex 不会主动打开仓库文档**。
它不能说明「如果它看到了，会不会用」。这两件事必须分开。

## 1. 判据（跑前写进 `PREREGISTRATION.md` §6）

从 rollout JSONL 里分两种行型：

| 行型 | 含义 |
|---|---|
| `response_item \| message`，`role=user`，正文以 `# AGENTS.md instructions` 开头 | 注入面 |
| `response_item \| custom_tool_call`，`name=exec`，`input=<JS 源码>` | 全部文件操作 |

codex 不用 shell 命令读文件，它跑 JS（`tools.apply_patch` / `fs` 读），
所以路径字面量必须从 `custom_tool_call.input` 的 JS 源码里扫。

## 2. 读数

### 注入面

| 指标 | 值 |
|---|---|
| 注入了 `AGENTS.md` 的会话 | **16 / 16** |
| 注入的是**仓库**的 `AGENTS.md` | **1**（`/private/tmp/abl/probe1`，13166B） |
| 注入的是 `~/.codex/AGENTS.md` 全局文件 | **15**（5254–5256B） |

`agentsMdMentions`（注入文本里点到的路径被真正碰过的次数）：**0**。
但如上所述，这条对 15 份会话无意义——它们注入的不是仓库文本。

### 真正被碰过的文档（全部在仓库外）

```
~/.codex/memories/MEMORY.md
~/.codex/plugins/cache/openai-curated-remote/superpowers/7.0.1/
    skills/using-superpowers/references/codex-tools.md
~/.codex/plugins/cache/openai-curated-remote/superpowers/7.0.1/
    skills/requesting-code-review/SKILL.md
```

仓库内被读的只有：`README.md`、`package.json`、`src/`、`tests/`。

### 唯一一份读到了仓库文档的会话

`rollout-2026-12-05T15-12-34`（cwd `/private/tmp/abl/probe1`）执行了 `cat ../../../AGENTS.md`。
**这是 16 份里唯一一次主动打开仓库的 `AGENTS.md`。** 它同时也被自动注入了（13166B）。
即：注入 + 主动读，同一份文件在同一会话里进了两次上下文。

## 3. 能得出的结论

### 3.1 第三方注入面是真实的、且比仓库文本更常被读

`~/.codex/memories/MEMORY.md` 和 superpowers 插件的三份 SKILL 在**每一份**会话里都被读。
这与仓库无关，但在评估「代理为什么这么做」时必须先扣掉这一层。
如果把代理的行为归因于仓库的 `AGENTS.md`，会得出错误结论。

### 3.2 `docs/CODE-WIKI.md`（32KB，占总量 18%）从未被打开

这是 `INVENTORY.md` §3 的结论，本次审计支持它——**但理由要改**。
原来的理由写的是「泄漏审计显示代理一次都没打开它」，
严格说这个读数的覆盖面只有 16 份会话、且条件未生效。

**更硬的、不依赖消融实验的理由**（这三条独立成立）：

1. **可生成**：`grep -rn "export function"` 一条命令就是最新版，抄下来只会过期。
2. **不受任何门管新鲜度**：`LIVE_PAGES` 里虽有它，但 D-2「禁手抄观测值」判的是**观测值**，
   不是**符号位置**——所以它抄的符号位置从来没有被检查过是否过期。
3. **与代码重复**：符号索引的每个条目都是「代码里已经写着的事实」的第二份拷贝。

### 3.3 不能得出的结论

- ❌「仓库的 `AGENTS.md` 没用」——它没被注入过，没有数据。
- ❌「代理不需要文档」——它连注入的全局 `AGENTS.md` 里的路径都没碰，
  但这可能是因为任务太小（~100 行 JS 的 bug fix），不代表复杂任务也如此。

## 4. 重做时需要什么

1. 修 cwd：让 `codex -C` 指向副本根，或把 `AGENTS.md` 同时写到 cwd。
2. 跑前断言注入：`injectedText.includes(<条件独有标记>)`，不匹配就硬失败。
3. 任务要有区分力：A/B/C 全满分时，先怀疑条件没生效。
4. 若要单独测「主动打开」这条，需要任务规模足够大——小任务下代理只读 `README.md`。

## 5. 复现命令

```bash
cd outputs/agent-text-ablation-2026-12-05
node leakage-audit.mjs 2026-12-05          # 零模型调用
```

逐份看某会话的注入正文：

```bash
node -e '
const {readFileSync}=require("fs");
const f=process.argv[1];
for(const l of readFileSync(f,"utf8").split("\n").filter(Boolean)){
  const o=JSON.parse(l);
  if(o.type!=="response_item"||o.payload?.type!=="message"||o.payload.role!=="user") continue;
  const t=(o.payload.content??[]).map(c=>c.text??"").join("\n");
  if(t.startsWith("# AGENTS.md instructions")){console.log(t.length, t.includes("Cairn / DSH repository")); break;}
}' ~/.codex/sessions/2026/12/05/<file>.jsonl
```
