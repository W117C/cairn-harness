# 认证读数 · rev 418ef9d
- 生成时刻=2026-11-30-1546（UTC。台账页按本地日期，跨零点时页号与这里差一天，不是写错了）
- 温度＝两端独占 ⇒ **时间量可以引用**（墙钟／门耗时／杀锚用时）
- 收尾复核=同一笔
- 判据：两端独占＝「起前 0 且跑完 0 且这一趟真跑了全量判卷」；本页引用时间量前先回看这一行

## 认证打出来的读数（原样，未改写）

```text
目标提交：418ef9d（--at=418ef9dc60c6bfb5e299bb4f093fa0d0f4df2d7a）
worktree add exit=0
已核：TREE=418ef9dc60c6bfb5e299bb4f093fa0d0f4df2d7a｜判卷四面在飞 0 项
cp -al node_modules exit=0
依赖核对：该提交声明 12 项，缺 0 项
  硬链接子仓库依赖 apps/desktop/node_modules ← 主树 exit=0
  硬链接子仓库依赖 apps/desktop/preview/node_modules ← 主树 exit=0
  零依赖子仓库 18 个（不需要 node_modules，不计入补齐面）
import 面：8228 条边｜悬空 0（其中存量已豁免 0）
门表：41 道，其中该笔 package.json 没有同名 script 的 0 道
typecheck exit=0（0 报错）

== 认证门面（27 道，名单取自 418ef9d）==
  ✅ no-progress-check exit=0 280ms（预算 1100ms）
  ✅ prune-check exit=0 318ms（预算 1100ms）
  ✅ fork-check exit=0 282ms（预算 1100ms）
  ✅ compaction-check exit=0 454ms（预算 1200ms）
  ✅ docs-check exit=0 1391ms（预算 1300ms）
  ✅ memory-check exit=0 568ms（预算 1300ms）
  ✅ head-import-check exit=0 1825ms（预算 2400ms）
  ✅ module-wiring-check exit=0 362ms（预算 1500ms）
  ✅ autonomy-check exit=0 814ms（预算 1500ms）
  ✅ sandbox:check exit=0 1051ms（预算 1700ms）
  ✅ security-check exit=0 571ms（预算 1500ms）
  ✅ provider:check exit=0 283ms（预算 1300ms）
  ✅ routing-check exit=0 377ms（预算 1400ms）
  ✅ model-surface-check exit=0 429ms（预算 1300ms）
  ✅ prefix-churn-check exit=0 561ms（预算 1500ms）
  ✅ prompt-surface-check exit=0 349ms（预算 1400ms）
  ✅ replay-determinism-check exit=0 323ms（预算 1100ms）
  ✅ cost-per-progress-check exit=0 279ms（预算 1000ms）
  ✅ web-fetch-check exit=0 305ms（预算 1200ms）
  ✅ gym-check exit=0 1081ms（预算 2400ms）
  ✅ gate-check exit=0 2221ms（预算 5400ms）
  ✅ evidence-typecheck-check exit=0 3530ms（预算 5300ms）
  ❌ mutate-needles-check exit=1 12240ms（预算 20000ms）
  ✅ repo-hygiene-check exit=0 449ms（预算 1200ms）
  ✅ e2e exit=0 41164ms（预算 4000ms）
  ❌ desktop-test exit=1 19692ms（预算 10000ms）
  ✅ renderer-layer-check exit=0 344ms（预算 800ms）
  ⚠️ 超预算（只出声，不判红）：docs-check 1391ms > 名单里的 1300ms
  ⚠️ 超预算（只出声，不判红）：e2e 41164ms > 名单里的 4000ms
  ⚠️ 超预算（只出声，不判红）：desktop-test 19692ms > 名单里的 10000ms
  认证门面=27 道（跑到 27）｜❌ 红 2 道｜⚠️ 超预算 3
  ❌ mutate-needles-check exit=1（12240ms）
  ❌ desktop-test exit=1（19692ms）

== 认证汇总 ==
  TREE=418ef9d DIRTY_JUDGED=0 依赖完整=是 收尾复核=同一笔 认证树锁=本进程持有（.git/dsh-tool-locks/head-cert-gate-head-cert-temp.lock）
  Test Files 2 failed | 733 passed (735)｜Tests 3 failed | 8681 passed (8684)｜并发=maxWorkers 2｜exit=1（退出码直接取，不接管道）
  并发判卷=起前 0 套／跑完 0 套（两端独占）
  本趟墙钟 304.81s（同一进程 hrtime 实测·口径＝起跑→汇总那一行，不含提前退出的那些趟）
  贴帽读数（缺省＝config 里的 testTimeout=30000ms）：8684 条里 0 条用时 ≥ 有效预算 80%｜无显式预算按缺省算 7770 条｜标题非字面量（it.each／插值／拼接，按缺省算）653 条｜预算没落到 24 条（这一格没量到，不等于 0）｜成因点名：tests/metacognition-policy.test.ts（标题不在那份判卷里）；tests/metacognition-policy.test.ts（标题不在那份判卷里）；tests/metacognition-policy.test.ts（标题不在那份判卷里）｜无｜离帽余量最近：tests/cli-surface.test.ts·cairn CLI：--serve 常驻调度（不需任务描述） --s 8016ms/20000ms=40%；tests/cli-surface.test.ts·cairn CLI：--serve 常驻调度（不需任务描述） --s 8006ms/20000ms=40%；tests/git-ops.test.ts·git-ops 行为（真 git 仓库） clone 的全局 git 7143ms/30000ms=24%
  逐条日志：/tmp/dsh-head-cert-418ef9d
  已回收认证树 .worktrees/gate-head-cert-temp（exit=0）
  常驻残留树=1（/Users/ze/Downloads/Cairn/cairn/.worktrees/gate-mutate-verify@b936987）／另有 1 棵不住本仓 scratch 面的残留形树（/private/var/folders/pc/fqvmbm2s2ydc22z1z2frt08m0000gn/T/mutate-shards-wt-Dr97Fo/wt）＝不是本仓建的，别照上面那条回收命令删它们／在飞数取不到 4 棵（/private/tmp/qc-baseline、/private/tmp/qc-integrate、/private/tmp/qc-p2test、/Users/ze/.config/alma/scratch/mutate-shards-wt-8gGptU/wt）＝这几棵没量过，不等于干净（规则 120：detached ∧ 0 项在飞 ∧ 那一笔已入库 才算残留；带分支的树与隔壁会话正在验的笔都不算）
  本次退出码=1（这是 head-cert 这道门自己的码，不是它跑进去的 test runner 的码）｜红的维：判卷 exit=1、认证门面红 2 道
  汇总已同步落盘（不靠 stdout 的尾）：/tmp/dsh-head-cert-418ef9d/summary.txt
```
