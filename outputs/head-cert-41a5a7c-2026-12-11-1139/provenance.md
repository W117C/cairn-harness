# 认证读数 · rev 41a5a7c
- 生成时刻=2026-12-11-1139（UTC。台账页按本地日期，跨零点时页号与这里差一天，不是写错了）
- 温度＝两端独占 ⇒ **时间量可以引用**（墙钟／门耗时／杀锚用时）
- 收尾复核=同一笔
- 判据：两端独占＝「起前 0 且跑完 0 且这一趟真跑了全量判卷」；本页引用时间量前先回看这一行

## 认证打出来的读数（原样，未改写）

```text
目标提交：41a5a7c（--at=HEAD）
worktree add exit=0
已核：TREE=41a5a7c930b8838acd21e920a3a2fc27723e3523｜判卷四面在飞 0 项
cp -al node_modules exit=0
依赖核对：该提交声明 12 项，缺 0 项
  硬链接子仓库依赖 apps/desktop/node_modules ← 主树 exit=0
  硬链接子仓库依赖 apps/desktop/preview/node_modules ← 主树 exit=0
  零依赖子仓库 18 个（不需要 node_modules，不计入补齐面）
import 面：8496 条边｜悬空 0（其中存量已豁免 0）
门表：42 道，其中该笔 package.json 没有同名 script 的 0 道
typecheck exit=0（0 报错）

== 认证门面（27 道，名单取自 41a5a7c）==
  ✅ no-progress-check exit=0 270ms（预算 1100ms）
  ✅ prune-check exit=0 307ms（预算 1100ms）
  ✅ fork-check exit=0 268ms（预算 1100ms）
  ✅ compaction-check exit=0 431ms（预算 1200ms）
  ✅ docs-check exit=0 1048ms（预算 1300ms）
  ✅ memory-check exit=0 709ms（预算 1300ms）
  ✅ head-import-check exit=0 1961ms（预算 2400ms）
  ✅ module-wiring-check exit=0 362ms（预算 1500ms）
  ✅ autonomy-check exit=0 756ms（预算 1500ms）
  ✅ sandbox:check exit=0 636ms（预算 1700ms）
  ✅ security-check exit=0 598ms（预算 1500ms）
  ✅ provider:check exit=0 261ms（预算 1300ms）
  ✅ routing-check exit=0 384ms（预算 1400ms）
  ✅ model-surface-check exit=0 441ms（预算 1300ms）
  ✅ prefix-churn-check exit=0 565ms（预算 1500ms）
  ✅ prompt-surface-check exit=0 369ms（预算 1400ms）
  ✅ replay-determinism-check exit=0 312ms（预算 1100ms）
  ✅ cost-per-progress-check exit=0 268ms（预算 1000ms）
  ✅ web-fetch-check exit=0 320ms（预算 1200ms）
  ✅ gym-check exit=0 1158ms（预算 2400ms）
  ✅ gate-check exit=0 1763ms（预算 5400ms）
  ✅ evidence-typecheck-check exit=0 4020ms（预算 5300ms）
  ✅ mutate-needles-check exit=0 13527ms（预算 20000ms）
  ✅ repo-hygiene-check exit=0 436ms（预算 1200ms）
  ✅ e2e exit=0 3662ms（预算 4000ms）
  ✅ desktop-test exit=0 26598ms（预算 10000ms）
  ✅ renderer-layer-check exit=0 359ms（预算 800ms）
  ⚠️ 超预算（只出声，不判红）：desktop-test 26598ms > 名单里的 10000ms
  认证门面=27 道（跑到 27）｜绿 27 道｜⚠️ 超预算 1

== 认证汇总 ==
  TREE=41a5a7c DIRTY_JUDGED=0 依赖完整=是 收尾复核=同一笔 认证树锁=本进程持有（.git/dsh-tool-locks/head-cert-gate-head-cert.lock）
  Test Files 767 passed (767)｜Tests 8967 passed (8967)｜并发=maxWorkers 2｜exit=0（退出码直接取，不接管道）
  并发判卷=起前 0 套／跑完 0 套（两端独占）
  本趟墙钟 287.48s（同一进程 hrtime 实测·口径＝起跑→汇总那一行，不含提前退出的那些趟）
  贴帽读数（缺省＝config 里的 testTimeout=30000ms）：8967 条里 0 条用时 ≥ 有效预算 80%｜无显式预算按缺省算 8030 条｜标题非字面量（it.each／插值／拼接，按缺省算）670 条｜预算没落到 24 条（这一格没量到，不等于 0）｜成因点名：tests/metacognition-policy.test.ts（标题不在那份判卷里）；tests/metacognition-policy.test.ts（标题不在那份判卷里）；tests/metacognition-policy.test.ts（标题不在那份判卷里）｜无｜离帽余量最近：tests/cli-surface.test.ts·cairn CLI：--serve 常驻调度（不需任务描述） --s 8017ms/20000ms=40%；tests/cli-surface.test.ts·cairn CLI：--serve 常驻调度（不需任务描述） --s 8007ms/20000ms=40%；tests/process-liveness.test.ts·进程探活只有一份、且分得清「死了」与「不知道」（第 966 页） E 2006ms/10000ms=20%
  逐条日志：/tmp/dsh-head-cert-41a5a7c
  已回收认证树 .worktrees/gate-head-cert（exit=0）
  常驻残留树=1（/Users/ze/Downloads/Cairn/cairn/.worktrees/gate-mutate-verify@c671ba7）／另有 1 棵不住本仓 scratch 面的残留形树（/Users/ze/.codex/worktrees/3b73/cairn）＝不是本仓建的，别照上面那条回收命令删它们（规则 120：detached ∧ 0 项在飞 ∧ 那一笔已入库 才算残留；带分支的树与隔壁会话正在验的笔都不算）
  本次退出码=0（这是 head-cert 这道门自己的码，不是它跑进去的 test runner 的码）｜判决输入六维全过
  汇总已同步落盘（不靠 stdout 的尾）：/tmp/dsh-head-cert-41a5a7c/summary.txt
```
