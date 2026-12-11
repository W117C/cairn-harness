# 认证读数 · rev ea774ea
- 生成时刻=2026-12-11-0220（UTC。台账页按本地日期，跨零点时页号与这里差一天，不是写错了）
- 温度＝有别人在跑 ⇒ **时间量不可引用**，只能引用「这一趟慢」；条数与红名仍可用
- 收尾复核=同一笔
- 判据：两端独占＝「起前 0 且跑完 0 且这一趟真跑了全量判卷」；本页引用时间量前先回看这一行

## 认证打出来的读数（原样，未改写）

```text
目标提交：ea774ea（--at=HEAD）
worktree add exit=0
已核：TREE=ea774ea068b1aa85b372a1a76cbad9cdfc6b5c8a｜判卷四面在飞 0 项
cp -al node_modules exit=0
依赖核对：该提交声明 12 项，缺 0 项
  硬链接子仓库依赖 apps/desktop/node_modules ← 主树 exit=0
  硬链接子仓库依赖 apps/desktop/preview/node_modules ← 主树 exit=0
  零依赖子仓库 18 个（不需要 node_modules，不计入补齐面）
import 面：8453 条边｜悬空 0（其中存量已豁免 0）
门表：42 道，其中该笔 package.json 没有同名 script 的 0 道
typecheck exit=0（0 报错）

== 认证门面（27 道，名单取自 ea774ea）==
  ✅ no-progress-check exit=0 286ms（预算 1100ms）
  ✅ prune-check exit=0 338ms（预算 1100ms）
  ✅ fork-check exit=0 346ms（预算 1100ms）
  ✅ compaction-check exit=0 477ms（预算 1200ms）
  ✅ docs-check exit=0 1266ms（预算 1300ms）
  ✅ memory-check exit=0 699ms（预算 1300ms）
  ✅ head-import-check exit=0 2073ms（预算 2400ms）
  ✅ module-wiring-check exit=0 409ms（预算 1500ms）
  ✅ autonomy-check exit=0 786ms（预算 1500ms）
  ✅ sandbox:check exit=0 729ms（预算 1700ms）
  ✅ security-check exit=0 655ms（预算 1500ms）
  ✅ provider:check exit=0 289ms（预算 1300ms）
  ✅ routing-check exit=0 413ms（预算 1400ms）
  ✅ model-surface-check exit=0 466ms（预算 1300ms）
  ✅ prefix-churn-check exit=0 591ms（预算 1500ms）
  ✅ prompt-surface-check exit=0 391ms（预算 1400ms）
  ✅ replay-determinism-check exit=0 332ms（预算 1100ms）
  ✅ cost-per-progress-check exit=0 285ms（预算 1000ms）
  ✅ web-fetch-check exit=0 338ms（预算 1200ms）
  ✅ gym-check exit=0 1238ms（预算 2400ms）
  ✅ gate-check exit=0 2278ms（预算 5400ms）
  ✅ evidence-typecheck-check exit=0 5541ms（预算 5300ms）
  ❌ mutate-needles-check exit=1 15688ms（预算 20000ms）
  ✅ repo-hygiene-check exit=0 457ms（预算 1200ms）
  ✅ e2e exit=0 3800ms（预算 4000ms）
  ✅ desktop-test exit=0 87603ms（预算 10000ms）
  ✅ renderer-layer-check exit=0 421ms（预算 800ms）
  ⚠️ 超预算（只出声，不判红）：evidence-typecheck-check 5541ms > 名单里的 5300ms
  ⚠️ 超预算（只出声，不判红）：desktop-test 87603ms > 名单里的 10000ms
  认证门面=27 道（跑到 27）｜❌ 红 1 道｜⚠️ 超预算 2
  ❌ mutate-needles-check exit=1（15688ms）

== 认证汇总 ==
  TREE=ea774ea DIRTY_JUDGED=0 依赖完整=是 收尾复核=同一笔 认证树锁=本进程持有（.git/dsh-tool-locks/head-cert-gate-head-cert.lock）
  Test Files 759 passed (759)｜Tests 8914 passed (8914)｜并发=maxWorkers 2｜exit=0（退出码直接取，不接管道）
  并发判卷=起前 1 套／跑完 1 套（撞窗：本仓判卷有读写共享 /tmp 的用例）
  本趟墙钟 504.87s（同一进程 hrtime 实测·口径＝起跑→汇总那一行，不含提前退出的那些趟）
  贴帽读数（缺省＝config 里的 testTimeout=30000ms）：8914 条里 0 条用时 ≥ 有效预算 80%｜无显式预算按缺省算 7981 条｜标题非字面量（it.each／插值／拼接，按缺省算）670 条｜预算没落到 24 条（这一格没量到，不等于 0）｜成因点名：tests/metacognition-policy.test.ts（标题不在那份判卷里）；tests/metacognition-policy.test.ts（标题不在那份判卷里）；tests/metacognition-policy.test.ts（标题不在那份判卷里）｜无｜离帽余量最近：tests/mutate-shards.test.ts·treeProblem 与编排器的前置闸：脏树不许当片用 同一宿主被 22416ms/30000ms=75%；tests/mutate-shards.test.ts·treeProblem 与编排器的前置闸：脏树不许当片用 --dry 15741ms/30000ms=52%；tests/mutate-shards.test.ts·treeProblem 与编排器的前置闸：脏树不许当片用 给了不在表 12839ms/30000ms=43%
  逐条日志：/tmp/dsh-head-cert-ea774ea
  已回收认证树 .worktrees/gate-head-cert（exit=0）
  常驻残留树=1（/Users/ze/Downloads/Cairn/cairn/.worktrees/gate-mutate-verify@088a71e）／另有 3 棵不住本仓 scratch 面的残留形树（/Users/ze/.codex/worktrees/3b73/cairn、/Users/ze/.codex/worktrees/9d70/cairn、/Users/ze/.codex/worktrees/daf3/cairn）＝不是本仓建的，别照上面那条回收命令删它们／在飞数取不到 1 棵（/private/var/folders/pc/fqvmbm2s2ydc22z1z2frt08m0000gn/T/mutate-shards-wt-06unai/wt）＝这几棵没量过，不等于干净（规则 120：detached ∧ 0 项在飞 ∧ 那一笔已入库 才算残留；带分支的树与隔壁会话正在验的笔都不算）
  本次退出码=1（这是 head-cert 这道门自己的码，不是它跑进去的 test runner 的码）｜红的维：认证门面红 1 道
  汇总已同步落盘（不靠 stdout 的尾）：/tmp/dsh-head-cert-ea774ea/summary.txt
```
