# 认证读数 · rev ca2c4e1
- 生成时刻=2026-12-11-0234（UTC。台账页按本地日期，跨零点时页号与这里差一天，不是写错了）
- 温度＝两端独占 ⇒ **时间量可以引用**（墙钟／门耗时／杀锚用时）
- 收尾复核=同一笔
- 判据：两端独占＝「起前 0 且跑完 0 且这一趟真跑了全量判卷」；本页引用时间量前先回看这一行

## 认证打出来的读数（原样，未改写）

```text
目标提交：ca2c4e1（--at=HEAD）
worktree add exit=0
已核：TREE=ca2c4e11f8fd8f6ca00dbd899d656e11aa2a7cf1｜判卷四面在飞 0 项
cp -al node_modules exit=0
依赖核对：该提交声明 12 项，缺 0 项
  硬链接子仓库依赖 apps/desktop/node_modules ← 主树 exit=0
  硬链接子仓库依赖 apps/desktop/preview/node_modules ← 主树 exit=0
  零依赖子仓库 18 个（不需要 node_modules，不计入补齐面）
import 面：8460 条边｜悬空 0（其中存量已豁免 0）
门表：42 道，其中该笔 package.json 没有同名 script 的 0 道
typecheck exit=0（0 报错）

== 认证门面（27 道，名单取自 ca2c4e1）==
  ✅ no-progress-check exit=0 290ms（预算 1100ms）
  ✅ prune-check exit=0 353ms（预算 1100ms）
  ✅ fork-check exit=0 278ms（预算 1100ms）
  ✅ compaction-check exit=0 467ms（预算 1200ms）
  ✅ docs-check exit=0 1472ms（预算 1300ms）
  ✅ memory-check exit=0 688ms（预算 1300ms）
  ✅ head-import-check exit=0 2181ms（预算 2400ms）
  ✅ module-wiring-check exit=0 438ms（预算 1500ms）
  ✅ autonomy-check exit=0 721ms（预算 1500ms）
  ✅ sandbox:check exit=0 684ms（预算 1700ms）
  ✅ security-check exit=0 654ms（预算 1500ms）
  ✅ provider:check exit=0 278ms（预算 1300ms）
  ✅ routing-check exit=0 431ms（预算 1400ms）
  ✅ model-surface-check exit=0 477ms（预算 1300ms）
  ✅ prefix-churn-check exit=0 684ms（预算 1500ms）
  ✅ prompt-surface-check exit=0 449ms（预算 1400ms）
  ✅ replay-determinism-check exit=0 392ms（预算 1100ms）
  ✅ cost-per-progress-check exit=0 280ms（预算 1000ms）
  ✅ web-fetch-check exit=0 358ms（预算 1200ms）
  ✅ gym-check exit=0 1240ms（预算 2400ms）
  ✅ gate-check exit=0 2171ms（预算 5400ms）
  ✅ evidence-typecheck-check exit=0 7002ms（预算 5300ms）
  ❌ mutate-needles-check exit=1 16651ms（预算 20000ms）
  ✅ repo-hygiene-check exit=0 489ms（预算 1200ms）
  ✅ e2e exit=0 3731ms（预算 4000ms）
  ❌ desktop-test exit=1 43737ms（预算 10000ms）
  ✅ renderer-layer-check exit=0 466ms（预算 800ms）
  ⚠️ 超预算（只出声，不判红）：docs-check 1472ms > 名单里的 1300ms
  ⚠️ 超预算（只出声，不判红）：evidence-typecheck-check 7002ms > 名单里的 5300ms
  ⚠️ 超预算（只出声，不判红）：desktop-test 43737ms > 名单里的 10000ms
  认证门面=27 道（跑到 27）｜❌ 红 2 道｜⚠️ 超预算 3
  ❌ mutate-needles-check exit=1（16651ms）
  ❌ desktop-test exit=1（43737ms）

== 认证汇总 ==
  TREE=ca2c4e1 DIRTY_JUDGED=0 依赖完整=是 收尾复核=同一笔 认证树锁=本进程持有（.git/dsh-tool-locks/head-cert-gate-head-cert.lock）
  Test Files 761 passed (761)｜Tests 8919 passed (8919)｜并发=maxWorkers 2｜exit=0（退出码直接取，不接管道）
  并发判卷=起前 0 套／跑完 0 套（两端独占）
  本趟墙钟 385.25s（同一进程 hrtime 实测·口径＝起跑→汇总那一行，不含提前退出的那些趟）
  贴帽读数（缺省＝config 里的 testTimeout=30000ms）：8919 条里 0 条用时 ≥ 有效预算 80%｜无显式预算按缺省算 7986 条｜标题非字面量（it.each／插值／拼接，按缺省算）670 条｜预算没落到 24 条（这一格没量到，不等于 0）｜成因点名：tests/metacognition-policy.test.ts（标题不在那份判卷里）；tests/metacognition-policy.test.ts（标题不在那份判卷里）；tests/metacognition-policy.test.ts（标题不在那份判卷里）｜无｜离帽余量最近：tests/cli-surface.test.ts·cairn CLI：--serve 常驻调度（不需任务描述） --s 8052ms/20000ms=40%；tests/cli-surface.test.ts·cairn CLI：--serve 常驻调度（不需任务描述） --s 8010ms/20000ms=40%；tests/main-run-routing.test.ts·glm main-session routing uses the  9226ms/30000ms=31%
  逐条日志：/tmp/dsh-head-cert-ca2c4e1
  已回收认证树 .worktrees/gate-head-cert（exit=0）
  常驻残留树=1（/Users/ze/Downloads/Cairn/cairn/.worktrees/gate-mutate-verify@088a71e）／另有 1 棵不住本仓 scratch 面的残留形树（/Users/ze/.codex/worktrees/3b73/cairn）＝不是本仓建的，别照上面那条回收命令删它们（规则 120：detached ∧ 0 项在飞 ∧ 那一笔已入库 才算残留；带分支的树与隔壁会话正在验的笔都不算）
  本次退出码=1（这是 head-cert 这道门自己的码，不是它跑进去的 test runner 的码）｜红的维：认证门面红 2 道
  汇总已同步落盘（不靠 stdout 的尾）：/tmp/dsh-head-cert-ca2c4e1/summary.txt
```
