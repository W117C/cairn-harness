# 本轮实验作废：条件从未生效

日期：2026-12-05。作者：本轮执行者。状态：**全部 18 份读数作废，R1 判定不成立。**

## 一句话

三个条件（A 全文 7975B / B 仅 `## Verification` 1055B / C 一行 47B）**从未被注入到被测代理的上下文**。
18 份会话里有 17 份拿到的是 `~/.codex/AGENTS.md`（4756B 的全局文件，与本仓库无关），
1 份拿到的是探针副本。因此 A/B/C 在事实上是**同一个条件**跑 6 遍。

## 证据

### 1. 副本里的 AGENTS.md 确实不同

```
$ wc -c /tmp/abl/run/{A,B,C}-T1-1/AGENTS.md
    7975  A-T1-1/AGENTS.md   # 全文
    1055  B-T1-1/AGENTS.md   # 只留 ## Verification
      47  C-T1-1/AGENTS.md   # 一行
```

准备阶段（`prepare()`）没有问题。

### 2. 但注入的不是它

从 codex rollout JSONL 里取出每条 `response_item|message`(role=user, 以 `# AGENTS.md instructions` 开头) 的正文长度与指纹：

| cwd | 注入字节 | 含 `Cairn / DSH repository` | 含 `## Verification` | 含 C 那句 |
|---|---|---|---|---|
| `/tmp/abl/run/A-T1-1/fixtures/bench/bench-bugfix-crossfile` | 5254 | false | false | false |
| `/tmp/abl/run/A-T1-2/...` | 5254 | false | false | false |
| `/tmp/abl/run/B-T1-1/...` | 5254 | false | false | false |
| `/tmp/abl/run/C-T1-1/...` | 5254 | false | false | false |
| `/tmp/abl/run/C-T2-1/...` | 5256 | false | false | false |
| `/private/tmp/abl/probe1` | **13166** | **true** | **true** | false |

18 份里只有 `probe1` 那份拿到了真文本。`5254`/`5256` 就是 `~/.codex/AGENTS.md`（4756B）+ 包装。

**A 和 C 的注入长度差 0 字节。** 条件差异为零。

### 3. 根因

`harness.mjs:130`：

```js
const cwd = join(dir, TASK_DIR[task]);   // .../fixtures/bench/bench-bugfix-crossfile
```

`harness.mjs:84`：

```js
writeFileSync(join(dir, "AGENTS.md"), a.text);   // 写在副本根
```

codex 从 `-C cwd` 向上查找 `AGENTS.md`，`cwd` 在 `fixtures/bench/<task>/` 里，
向上走到 `/tmp/abl/run/<cond>-<task>-<rep>/` 时会经过它——**但 codex 只认 git 仓库根或 cwd 目录本身，不认中间的任意祖先**（实测：`probe1` 的 cwd 就是副本根时才注入成功，13166 字节）。

于是回落到 `~/.codex/AGENTS.md`。

## 为什么之前的评分看起来「正常」

因为评分器本身是对的（自证过：未改动 1/10、正确修复 10/10、哄绿假修复 5/10）。
**错的不是尺子，是被量的东西从来没上过秤。**

A/B/C 全 10/10 极差 0，我一度归因为「任务太简单、触到上限」。
那个解释也是错的——真实原因是**三个条件在代理眼里逐字相同**。
这次差点用一个听起来很专业的归因掩盖一个装配错误。记下来。

## 顺带确认的事实（仍然有效，零额度）

泄漏审计跑在本地 JSONL 上，不花额度。16 份会话、89 次 `exec` 调用：

- `agentsMdMentions: 0` —— 注入的 `AGENTS.md` 里点到的路径，**一次都没被碰过**。
- 真正被碰的文档只有三份，全部在仓库外：
  - `~/.codex/memories/MEMORY.md`
  - `~/.codex/plugins/cache/.../superpowers/.../codex-tools.md`
  - `~/.codex/plugins/cache/.../superpowers/.../requesting-code-review/SKILL.md`
- 仓库内的读取只有 `README.md`、`package.json`、`src/`、`tests/`。

**注意这条也不能拿来当「文本无用」的证据**：因为注入的根本不是仓库的 AGENTS.md，
所以「它点到的路径没被碰」说明不了仓库文本有没有用。它只说明
**codex 在这个任务规模下不主动打开文档**。

## 结论

R1 判定（`median(A) − median(C) = 0 < 2 ⇒ 删到只剩 C`）**作废**。
按预注册 R3 的精神（宁可留着，也不能凭噪声/无效数据删），本轮**不删除任何文本**。

要重做必须满足：

1. `codex -C` 的 cwd 必须是副本根（把 `fixtures/bench/<task>` 摊平到根，或让 `AGENTS.md` 同时写到 cwd）。
2. 跑前先验注入：从 rollout JSONL 里断言 `injectedText.includes(<条件独有标记>)`，
   标记不匹配就**硬失败**，不许进入评分。这条比任何评分都便宜。
3. 任务要有区分力——A/B/C 都 10/10 时，先怀疑条件没生效，再怀疑任务太简单。
