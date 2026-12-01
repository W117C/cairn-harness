# 认证读数 · rev 1708df9
- 生成时刻=2026-12-01-0017（UTC。台账页按本地日期，跨零点时页号与这里差一天，不是写错了）
- 温度＝两端独占 ⇒ **时间量可以引用**（墙钟／门耗时／杀锚用时）
- 收尾复核=同一笔
- 判据：两端独占＝「起前 0 且跑完 0 且这一趟真跑了全量判卷」；本页引用时间量前先回看这一行

## 认证打出来的读数（原样，未改写）

```text
目标提交：1708df9（--at=HEAD）
worktree add exit=0
已核：TREE=1708df9aebe3c4882a627b1734b8cdb11b598bc6｜判卷四面在飞 0 项
cp -al node_modules exit=0
依赖核对：该提交声明 12 项，缺 0 项
  硬链接子仓库依赖 apps/desktop/node_modules ← 主树 exit=0
  硬链接子仓库依赖 apps/desktop/preview/node_modules ← 主树 exit=0
  零依赖子仓库 18 个（不需要 node_modules，不计入补齐面）
import 面：8208 条边｜悬空 0（其中存量已豁免 0）
门表：41 道，其中该笔 package.json 没有同名 script 的 0 道
typecheck exit=2：
  src/agent/session-provider.ts(881,98): error TS2339: Property 'recallBlock' does not exist on type 'MemoryInjection'.
  [typecheck] 报错文件归因：HEAD 内 1／在飞改动中的 tracked 0／未跟踪草稿 0／工作树状态取不到 0（四档相加＝1，与分母 1 不等就是归因坏了）

== 认证门面（27 道，名单取自 1708df9）==
  ✅ no-progress-check exit=0 274ms（预算 1100ms）
  ✅ prune-check exit=0 317ms（预算 1100ms）
  ✅ fork-check exit=0 266ms（预算 1100ms）
  ✅ compaction-check exit=0 466ms（预算 1200ms）
  ✅ docs-check exit=0 1176ms（预算 1300ms）
  ✅ memory-check exit=0 612ms（预算 1300ms）
  ✅ head-import-check exit=0 2042ms（预算 2400ms）
  ✅ module-wiring-check exit=0 400ms（预算 1500ms）
  ✅ autonomy-check exit=0 718ms（预算 1500ms）
  ✅ sandbox:check exit=0 596ms（预算 1700ms）
  ✅ security-check exit=0 601ms（预算 1500ms）
  ✅ provider:check exit=0 262ms（预算 1300ms）
  ✅ routing-check exit=0 381ms（预算 1400ms）
  ✅ model-surface-check exit=0 438ms（预算 1300ms）
  ✅ prefix-churn-check exit=0 566ms（预算 1500ms）
  ✅ prompt-surface-check exit=0 370ms（预算 1400ms）
  ✅ replay-determinism-check exit=0 322ms（预算 1100ms）
  ✅ cost-per-progress-check exit=0 267ms（预算 1000ms）
  ✅ web-fetch-check exit=0 332ms（预算 1200ms）
  ✅ gym-check exit=0 1205ms（预算 2400ms）
  ✅ gate-check exit=0 1772ms（预算 5400ms）
  ❌ evidence-typecheck-check exit=1 4227ms（预算 5300ms）
  ❌ mutate-needles-check exit=1 14743ms（预算 20000ms）
  ✅ repo-hygiene-check exit=0 470ms（预算 1200ms）
  ✅ e2e exit=0 3795ms（预算 4000ms）
  ❌ desktop-test exit=1 26768ms（预算 10000ms）
  ✅ renderer-layer-check exit=0 331ms（预算 800ms）
  ⚠️ 超预算（只出声，不判红）：desktop-test 26768ms > 名单里的 10000ms
  认证门面=27 道（跑到 27）｜❌ 红 3 道｜⚠️ 超预算 1
  ❌ evidence-typecheck-check exit=1（4227ms）
  ❌ mutate-needles-check exit=1（14743ms）
  ❌ desktop-test exit=1（26768ms）

== 认证汇总 ==
  TREE=1708df9 DIRTY_JUDGED=0 依赖完整=是 收尾复核=同一笔 认证树锁=本进程持有（.git/dsh-tool-locks/head-cert-gate-head-cert.lock）
  Test Files 2 failed | 729 passed (731)｜Tests 3 failed | 8663 passed (8666)｜并发=maxWorkers 2｜exit=1（退出码直接取，不接管道）
  并发判卷=起前 0 套／跑完 0 套（两端独占）
  本趟墙钟 272.80s（同一进程 hrtime 实测·口径＝起跑→汇总那一行，不含提前退出的那些趟）
  贴帽读数（缺省＝config 里的 testTimeout=30000ms）：8666 条里 0 条用时 ≥ 有效预算 80%｜无显式预算按缺省算 7752 条｜标题非字面量（it.each／插值／拼接，按缺省算）653 条｜预算没落到 24 条（这一格没量到，不等于 0）｜成因点名：tests/metacognition-policy.test.ts（标题不在那份判卷里）；tests/metacognition-policy.test.ts（标题不在那份判卷里）；tests/metacognition-policy.test.ts（标题不在那份判卷里）｜无｜离帽余量最近：tests/cli-surface.test.ts·cairn CLI：--serve 常驻调度（不需任务描述） --s 8028ms/20000ms=40%；tests/cli-surface.test.ts·cairn CLI：--serve 常驻调度（不需任务描述） --s 8003ms/20000ms=40%；tests/mutate-shards.test.ts·treeProblem 与编排器的前置闸：脏树不许当片用 同一宿主被 7190ms/30000ms=24%
  逐条日志：/tmp/dsh-head-cert-1708df9
  已回收认证树 .worktrees/gate-head-cert（exit=0）
  常驻残留树=1（/Users/ze/Downloads/Cairn/cairn/.worktrees/gate-mutate-verify@b936987）／在飞数取不到 6 棵（/private/tmp/cert-desktop、/private/tmp/qc-baseline、/private/tmp/qc-integrate、/private/tmp/qc-p2test、/private/var/folders/pc/fqvmbm2s2ydc22z1z2frt08m0000gn/T/mutate-shards-wt-Dr97Fo/wt、/Users/ze/.config/alma/scratch/mutate-shards-wt-8gGptU/wt）＝这几棵没量过，不等于干净（规则 120：detached ∧ 0 项在飞 ∧ 那一笔已入库 才算残留；带分支的树与隔壁会话正在验的笔都不算）
  本次退出码=1（这是 head-cert 这道门自己的码，不是它跑进去的 test runner 的码）｜红的维：typecheck 非 0、判卷 exit=1、认证门面红 3 道
  汇总已同步落盘（不靠 stdout 的尾）：/tmp/dsh-head-cert-1708df9/summary.txt
```
