# 认证读数 · rev ae92ed5
- 生成时刻=2026-12-01-0042（UTC。台账页按本地日期，跨零点时页号与这里差一天，不是写错了）
- 温度＝两端独占 ⇒ **时间量可以引用**（墙钟／门耗时／杀锚用时）
- 收尾复核=同一笔
- 判据：两端独占＝「起前 0 且跑完 0 且这一趟真跑了全量判卷」；本页引用时间量前先回看这一行

## 认证打出来的读数（原样，未改写）

```text
目标提交：ae92ed5（--at=HEAD）
worktree add exit=0
已核：TREE=ae92ed5860ab08cd9bbecde7452282ef5f85614c｜判卷四面在飞 0 项
cp -al node_modules exit=0
依赖核对：该提交声明 12 项，缺 0 项
  硬链接子仓库依赖 apps/desktop/node_modules ← 主树 exit=0
  硬链接子仓库依赖 apps/desktop/preview/node_modules ← 主树 exit=0
  零依赖子仓库 18 个（不需要 node_modules，不计入补齐面）
import 面：8208 条边｜悬空 0（其中存量已豁免 0）
门表：41 道，其中该笔 package.json 没有同名 script 的 0 道
typecheck exit=0（0 报错）

== 认证门面（27 道，名单取自 ae92ed5）==
  ✅ no-progress-check exit=0 279ms（预算 1100ms）
  ✅ prune-check exit=0 293ms（预算 1100ms）
  ✅ fork-check exit=0 254ms（预算 1100ms）
  ✅ compaction-check exit=0 447ms（预算 1200ms）
  ✅ docs-check exit=0 1025ms（预算 1300ms）
  ❌ memory-check exit=1 584ms（预算 1300ms）
  ✅ head-import-check exit=0 1836ms（预算 2400ms）
  ✅ module-wiring-check exit=0 359ms（预算 1500ms）
  ✅ autonomy-check exit=0 632ms（预算 1500ms）
  ✅ sandbox:check exit=0 600ms（预算 1700ms）
  ✅ security-check exit=0 556ms（预算 1500ms）
  ✅ provider:check exit=0 255ms（预算 1300ms）
  ✅ routing-check exit=0 362ms（预算 1400ms）
  ✅ model-surface-check exit=0 408ms（预算 1300ms）
  ✅ prefix-churn-check exit=0 541ms（预算 1500ms）
  ✅ prompt-surface-check exit=0 356ms（预算 1400ms）
  ✅ replay-determinism-check exit=0 312ms（预算 1100ms）
  ✅ cost-per-progress-check exit=0 256ms（预算 1000ms）
  ✅ web-fetch-check exit=0 318ms（预算 1200ms）
  ✅ gym-check exit=0 1107ms（预算 2400ms）
  ✅ gate-check exit=0 1722ms（预算 5400ms）
  ✅ evidence-typecheck-check exit=0 3741ms（预算 5300ms）
  ✅ mutate-needles-check exit=0 12671ms（预算 20000ms）
  ✅ repo-hygiene-check exit=0 390ms（预算 1200ms）
  ✅ e2e exit=0 3688ms（预算 4000ms）
  ❌ desktop-test exit=1 21290ms（预算 10000ms）
  ✅ renderer-layer-check exit=0 338ms（预算 800ms）
  ⚠️ 超预算（只出声，不判红）：desktop-test 21290ms > 名单里的 10000ms
  认证门面=27 道（跑到 27）｜❌ 红 2 道｜⚠️ 超预算 1
  ❌ memory-check exit=1（584ms）
  ❌ desktop-test exit=1（21290ms）

== 认证汇总 ==
  TREE=ae92ed5 DIRTY_JUDGED=0 依赖完整=是 收尾复核=同一笔 认证树锁=本进程持有（.git/dsh-tool-locks/head-cert-gate-head-cert.lock）
  Test Files 4 failed | 727 passed (731)｜Tests 6 failed | 8660 passed (8666)｜并发=maxWorkers 2｜exit=1（退出码直接取，不接管道）
  并发判卷=起前 0 套／跑完 0 套（两端独占）
  本趟墙钟 269.93s（同一进程 hrtime 实测·口径＝起跑→汇总那一行，不含提前退出的那些趟）
  贴帽读数（缺省＝config 里的 testTimeout=30000ms）：8666 条里 0 条用时 ≥ 有效预算 80%｜无显式预算按缺省算 7752 条｜标题非字面量（it.each／插值／拼接，按缺省算）653 条｜预算没落到 24 条（这一格没量到，不等于 0）｜成因点名：tests/metacognition-policy.test.ts（标题不在那份判卷里）；tests/metacognition-policy.test.ts（标题不在那份判卷里）；tests/metacognition-policy.test.ts（标题不在那份判卷里）｜无｜离帽余量最近：tests/cli-surface.test.ts·cairn CLI：--serve 常驻调度（不需任务描述） --s 8020ms/20000ms=40%；tests/cli-surface.test.ts·cairn CLI：--serve 常驻调度（不需任务描述） --s 8008ms/20000ms=40%；tests/main-run-routing.test.ts·glm main-session routing uses the  7203ms/30000ms=24%
  逐条日志：/tmp/dsh-head-cert-ae92ed5
  已回收认证树 .worktrees/gate-head-cert（exit=0）
  常驻残留树=1（/Users/ze/Downloads/Cairn/cairn/.worktrees/gate-mutate-verify@b936987）（规则 120：detached ∧ 0 项在飞 ∧ 那一笔已入库 才算残留；带分支的树与隔壁会话正在验的笔都不算）
  本次退出码=1（这是 head-cert 这道门自己的码，不是它跑进去的 test runner 的码）｜红的维：判卷 exit=1、认证门面红 2 道
  汇总已同步落盘（不靠 stdout 的尾）：/tmp/dsh-head-cert-ae92ed5/summary.txt
```
