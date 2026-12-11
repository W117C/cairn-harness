# 认证读数 · rev 902c2e7
- 生成时刻=2026-12-11-0247（UTC。台账页按本地日期，跨零点时页号与这里差一天，不是写错了）
- 温度＝有别人在跑 ⇒ **时间量不可引用**，只能引用「这一趟慢」；条数与红名仍可用
- 收尾复核=同一笔
- 判据：两端独占＝「起前 0 且跑完 0 且这一趟真跑了全量判卷」；本页引用时间量前先回看这一行

## 认证打出来的读数（原样，未改写）

```text
目标提交：902c2e7（--at=HEAD）
worktree add exit=0
已核：TREE=902c2e70f61a163f1b7a59940894a362eb38ae64｜判卷四面在飞 0 项
cp -al node_modules exit=0
依赖核对：该提交声明 12 项，缺 0 项
  硬链接子仓库依赖 apps/desktop/node_modules ← 主树 exit=0
  硬链接子仓库依赖 apps/desktop/preview/node_modules ← 主树 exit=0
  零依赖子仓库 18 个（不需要 node_modules，不计入补齐面）
import 面：8462 条边｜悬空 0（其中存量已豁免 0）
门表：42 道，其中该笔 package.json 没有同名 script 的 0 道
typecheck exit=0（0 报错）

== 认证门面（27 道，名单取自 902c2e7）==
  ✅ no-progress-check exit=0 577ms（预算 1100ms）
  ✅ prune-check exit=0 836ms（预算 1100ms）
  ✅ fork-check exit=0 805ms（预算 1100ms）
  ✅ compaction-check exit=0 1500ms（预算 1200ms）
  ✅ docs-check exit=0 2753ms（预算 1300ms）
  ✅ memory-check exit=0 1816ms（预算 1300ms）
  ✅ head-import-check exit=0 3643ms（预算 2400ms）
  ✅ module-wiring-check exit=0 802ms（预算 1500ms）
  ✅ autonomy-check exit=0 2950ms（预算 1500ms）
  ✅ sandbox:check exit=0 1146ms（预算 1700ms）
  ✅ security-check exit=0 1109ms（预算 1500ms）
  ✅ provider:check exit=0 764ms（预算 1300ms）
  ✅ routing-check exit=0 750ms（预算 1400ms）
  ✅ model-surface-check exit=0 813ms（预算 1300ms）
  ✅ prefix-churn-check exit=0 1362ms（预算 1500ms）
  ✅ prompt-surface-check exit=0 736ms（预算 1400ms）
  ✅ replay-determinism-check exit=0 596ms（预算 1100ms）
  ✅ cost-per-progress-check exit=0 505ms（预算 1000ms）
  ✅ web-fetch-check exit=0 594ms（预算 1200ms）
  ✅ gym-check exit=0 1809ms（预算 2400ms）
  ✅ gate-check exit=0 4606ms（预算 5400ms）
  ✅ evidence-typecheck-check exit=0 8323ms（预算 5300ms）
  ❌ mutate-needles-check exit=1 28416ms（预算 20000ms）
  ✅ repo-hygiene-check exit=0 769ms（预算 1200ms）
  ✅ e2e exit=0 5246ms（预算 4000ms）
  ✅ desktop-test exit=0 56805ms（预算 10000ms）
  ✅ renderer-layer-check exit=0 550ms（预算 800ms）
  ⚠️ 超预算（只出声，不判红）：compaction-check 1500ms > 名单里的 1200ms
  ⚠️ 超预算（只出声，不判红）：docs-check 2753ms > 名单里的 1300ms
  ⚠️ 超预算（只出声，不判红）：memory-check 1816ms > 名单里的 1300ms
  ⚠️ 超预算（只出声，不判红）：head-import-check 3643ms > 名单里的 2400ms
  ⚠️ 超预算（只出声，不判红）：autonomy-check 2950ms > 名单里的 1500ms
  ⚠️ 超预算（只出声，不判红）：evidence-typecheck-check 8323ms > 名单里的 5300ms
  ⚠️ 超预算（只出声，不判红）：mutate-needles-check 28416ms > 名单里的 20000ms
  ⚠️ 超预算（只出声，不判红）：e2e 5246ms > 名单里的 4000ms
  ⚠️ 超预算（只出声，不判红）：desktop-test 56805ms > 名单里的 10000ms
  认证门面=27 道（跑到 27）｜❌ 红 1 道｜⚠️ 超预算 9
  ❌ mutate-needles-check exit=1（28416ms）

== 认证汇总 ==
  TREE=902c2e7 DIRTY_JUDGED=0 依赖完整=是 收尾复核=同一笔 认证树锁=本进程持有（.git/dsh-tool-locks/head-cert-gate-head-cert.lock）
  Test Files 762 passed (762)｜Tests 8923 passed (8923)｜并发=maxWorkers 2｜exit=0（退出码直接取，不接管道）
  并发判卷=起前 1 套／跑完 0 套（撞窗：本仓判卷有读写共享 /tmp 的用例）
  本趟墙钟 441.05s（同一进程 hrtime 实测·口径＝起跑→汇总那一行，不含提前退出的那些趟）
  贴帽读数（缺省＝config 里的 testTimeout=30000ms）：8923 条里 0 条用时 ≥ 有效预算 80%｜无显式预算按缺省算 7990 条｜标题非字面量（it.each／插值／拼接，按缺省算）670 条｜预算没落到 24 条（这一格没量到，不等于 0）｜成因点名：tests/metacognition-policy.test.ts（标题不在那份判卷里）；tests/metacognition-policy.test.ts（标题不在那份判卷里）；tests/metacognition-policy.test.ts（标题不在那份判卷里）｜无｜离帽余量最近：tests/cli-surface.test.ts·cairn CLI：--serve 常驻调度（不需任务描述） --s 8025ms/20000ms=40%；tests/cli-surface.test.ts·cairn CLI：--serve 常驻调度（不需任务描述） --s 8009ms/20000ms=40%；tests/main-run-routing.test.ts·glm main-session routing uses the  7846ms/30000ms=26%
  逐条日志：/tmp/dsh-head-cert-902c2e7
  已回收认证树 .worktrees/gate-head-cert（exit=0）
  常驻残留树=1（/Users/ze/Downloads/Cairn/cairn/.worktrees/gate-mutate-verify@088a71e）／另有 1 棵不住本仓 scratch 面的残留形树（/Users/ze/.codex/worktrees/3b73/cairn）＝不是本仓建的，别照上面那条回收命令删它们（规则 120：detached ∧ 0 项在飞 ∧ 那一笔已入库 才算残留；带分支的树与隔壁会话正在验的笔都不算）
  本次退出码=1（这是 head-cert 这道门自己的码，不是它跑进去的 test runner 的码）｜红的维：认证门面红 1 道
  汇总已同步落盘（不靠 stdout 的尾）：/tmp/dsh-head-cert-902c2e7/summary.txt
```
