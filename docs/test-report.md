# 测试验收报告 · 2026-12-04（性能 + API 批次最终验收）

- 验收对象：`/Users/ze/Downloads/Cairn/cairn`，HEAD `befc0c27` 之上的未提交工作树（性能折叠优化、`WindowWorkspaceContext.select` 快照修复、FindBar/时间线折叠内命中修复、最后一轮测试补强）。
- 验收人：测试验收（独占机器，独立复跑；不采信自报读数）。
- 验收时间：2026-12-04 00:44–01:05（Asia/Shanghai）。
- **最终结论：PASS（本批范围）**。性能 A3 的 400×2/800×5 已在最终 renderer 源上通过；P1 234/234、P2 1004/1004、P2 verification 十项、桌面全量 472 文件 / 3285 通过 + 2 跳过、根全量 737/8715、门禁全 0。证据重签完成；官方像素签收与 HEAD 认证仍是开放边界。
- 本轮未跑性能长跑（A3 后只改测试文件）；未 commit/push/reset/stash；未跑 `parity:seal`；未改密封参考语料；未调用真实 API/凭据/网络。

## 一、总表

| # | 检查 | 结果 | 命令 | 退出码 | 关键读数 | 证据 |
|---|---|---|---|---|---|---|
| 1 | 前置 6 文件行为测试 | PASS | `cd apps/desktop && pnpm exec vitest run --config vitest.config.ts --maxWorkers=2 tests/window-workspace-context.test.ts tests/find-bar.test.tsx tests/inspector.test.tsx tests/layout-motion.test.tsx tests/process-fold.test.tsx tests/stream-nav.test.tsx` | 0 | **6 文件 / 86 条**（14+12+23+5+9+23） | `../apps/desktop/outputs/parity-resign-2026-12-04/precheck-6files.log` |
| 2 | 桌面 typecheck / build | PASS | `pnpm --filter cairn-desktop typecheck` / `build` | 0 / 0 | 0 报错；dist 00:44:37 > 源 00:32:00/00:30:54/00:28:58 | `../apps/desktop/outputs/parity-resign-2026-12-04/precheck-typecheck.log`、`precheck-build.log` |
| 3 | P1 重签 | PASS | `pnpm --filter cairn-desktop parity:p1` | 0 | **234/234；24 captures；0 errors；0 failures**；digest `73e19317…`；buildFresh=true；head=base=befc0c27 | `../apps/desktop/outputs/parity-resign-2026-12-04/p1.log`、`../apps/desktop/outputs/claude-parity-p1-2026-11-25/summary.json` |
| 4 | CDS 探针 | PASS | `electron scripts/cds-values-probe.cjs outputs/cds-parity-verify/values.json` | 0 | rendered=true、officialSheetLoaded=true、errors 0、digest 同代 | `../apps/desktop/outputs/parity-resign-2026-12-04/probe-cds.log` |
| 5 | IME 探针 | PASS | `electron scripts/ime-guard-smoke.cjs outputs/ime-guard-749` | 0 | 6/6、0 failed、errors 0、digest 同代 | `../apps/desktop/outputs/parity-resign-2026-12-04/probe-ime.log` |
| 6 | 队列键探针 | PASS | `electron scripts/queue-key-smoke.cjs outputs/queue-key-750` | 0 | 6/6、0 failed、errors 0、digest 同代 | `../apps/desktop/outputs/parity-resign-2026-12-04/probe-queue.log` |
| 7 | 浮层互斥探针 | PASS | `electron scripts/overlay-mutex-smoke.cjs outputs/overlay-mutex-752` | 0 | 5/5、0 failed、errors 0、digest 同代 | `../apps/desktop/outputs/parity-resign-2026-12-04/probe-overlay.log` |
| 8 | P1 focused 18 文件 | PASS | `pnpm --filter cairn-desktop exec vitest run <18 files> --config vitest.config.ts --maxWorkers=2` | 0 | **18 文件 / 311 条，0 failed** | `../apps/desktop/outputs/parity-resign-2026-12-04/p1-focused.log` |
| 9 | P1 desktop 排除摘要 | PASS | `pnpm --filter cairn-desktop exec vitest run --config vitest.config.ts --maxWorkers=2 --exclude tests/p1-evidence-summary.test.ts --exclude tests/p2-evidence.test.ts` | 0 | **470 文件 / 3276 条，0 failed，2 skipped** | `../apps/desktop/outputs/parity-resign-2026-12-04/p1-desktop-excluding-summaries.log` |
| 10 | P1 core | PASS | `pnpm test:capped` | 0 | **737 文件 / 8715 条，0 failed** | `../apps/desktop/outputs/parity-resign-2026-12-04/p1-core.log` |
| 11 | P1 摘要重签 | PASS | `P1_FOCUSED_LOG=… P1_DESKTOP_LOG=… P1_CORE_LOG=… node scripts/parity/summarize-p1-evidence.cjs` | 0 | focused/desktop/core 全 pass；digest `73e19317…`；captures 24；四探针同代；failures `[]` | `../apps/desktop/outputs/parity-resign-2026-12-04/p1-summarize.log` |
| 12 | P1 摘要判卷 | PASS | `pnpm exec vitest run tests/p1-evidence-summary.test.ts --config vitest.config.ts --maxWorkers=2` | 0 | **8/8** | `../apps/desktop/outputs/parity-resign-2026-12-04/p1-evidence-summary-test.log` |
| 13 | P2 重签 | PASS | `pnpm --filter cairn-desktop parity:p2` | 0 | **1004/1004；316 captures；8 comparable；unexplained 199142；0 errors**；status=pass；failedChecks=0；p1Baseline digest 同代 | `../apps/desktop/outputs/parity-resign-2026-12-04/p2.log`、`../apps/desktop/outputs/claude-parity-p2-2026-11-27/summary.json` |
| 14 | P2 verification | PASS | `pnpm --filter cairn-desktop parity:p2:verify` | 0 | **十项全 pass**：parityReference、focused 13/171、desktop 471/3284（2 skipped）、core 737/8715、typecheck、desktopBoundary、rendererLayer、docsCheck、diffCheck、evidenceJudge 3/3 | `../apps/desktop/outputs/parity-resign-2026-12-04/p2-verify.log` |
| 15 | 桌面全量 | PASS | `pnpm exec vitest run --config vitest.config.ts --maxWorkers=2` | 0 | **472 文件 / 3285 通过 + 2 跳过（3287）；0 红** | `../apps/desktop/outputs/parity-resign-2026-12-04/full-desktop.log` |
| 16 | 根全量 | PASS | `pnpm test:capped` | 0 | **737 文件 / 8715 条，0 失败** | `../apps/desktop/outputs/parity-resign-2026-12-04/full-core.log` |
| 17 | 最终门禁 | PASS | 根 typecheck / 桌面 typecheck / 桌面 build / desktop-boundary-check / renderer-layer-check / docs-check / `git diff --check` | 全 0 | 渲染层 303 文件全绿；docs 全绿；diff 无输出 | `../apps/desktop/outputs/parity-resign-2026-12-04/final-gates.log` |
| 18 | 报告重写后复核 | PASS | `pnpm docs-check` / `pnpm test:capped` / `pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/blocked-citation-face.test.ts` | 0 / 0 / 0 | docs 受检项全绿；根 **737 文件 / 8715 条**；引用守卫 **11/11** | `../apps/desktop/outputs/parity-resign-2026-12-04/post-report-docs-check.log`、`post-report-root-full.log`、`post-report-citation.log` |

## 二、前置 must-fix 复核

- `apps/desktop/tests/inspector.test.tsx:265-266`：`expect(navSrc).toContain("openClosedProcessFold(el)")`、`expect(navSrc).toContain("toggle?.click();")`，均在。
- `apps/desktop/tests/find-bar.test.tsx:194-196`：`expect(src).toContain("flashFindHit(hit.el);")`、`expect(src).toContain("flashFindHit(el);")`、`expect(domSrc).toContain(\`el.closest<HTMLElement>('.process-fold[data-open="false"]') ?? el\`)`。评审文字中的 `flashHit(el);` 对应实际函数名 `flashFindHit(el);`，测试已覆盖两条 reveal 路径。
- 6 文件行为测试 86 条全绿；`window-workspace-context` 14、`find-bar` 12、`inspector` 23、`layout-motion` 5、`process-fold` 9、`stream-nav` 23。

## 三、性能（引用 A3，独立复跑）

本批最终 renderer 源上，A3 独占机器已跑完 400×2 + 800×5，全部在预算内。本轮未重跑性能长跑（之后只改测试文件），完整读数：

| 运行 | exit | open ms | p95 ms | max ms | startup ms | DOM | errors | 起跑前 1m 负载 |
|---|---|---|---|---|---|---|---|---|
| 400-1 | 0 | 482.8 | 34.85 | 62.15 | 301.3 | 47,499 | 0 | 1.65 |
| 400-2 | 0 | 449.0 | 36.44 | 60.97 | 215.0 | 47,499 | 0 | 2.00 |
| 800-1 | 0 | 924.8 | 52.92 | 54.75 | 208.5 | 94,299 | 0 | 1.79 |
| 800-2 | 0 | 947.8 | 53.58 | 54.47 | 215.2 | 94,299 | 0 | 1.96 |
| 800-3 | 0 | 936.8 | 53.81 | 57.05 | 211.1 | 94,299 | 0 | 1.97 |
| 800-4 | 0 | 937.3 | 55.63 | 57.31 | 208.9 | 94,299 | 0 | 1.97 |
| 800-5 | 0 | 945.9 | 56.54 | 57.63 | 210.0 | 94,299 | 0 | 2.05 |

- **800 最差 open 947.8ms / 帽 1500ms**（余量 552.2ms）；p95 最差 56.54 / 帽 200；max 最差 57.63 / 帽 500；DOM 94,299；errors 0。
- 预算 200/500/1500/1500 未改；无 `CAIRN_PERF_*`；400-2 起跑前捕获到上一轮 smoke 的 1.2s profile-cleanup 子进程（非 vitest/tsc/性能负载），800 五次起跑前均 `competing=NONE`。
- 单机（Apple M3）+ 合成夹具，绝对值不外推 CI；证据：`../apps/desktop/outputs/perf-long-session-2026-12-03/acceptance3/`（`perf-runs-summary.json` 与 7 份 JSON）。

## 四、行为（引用 A3，真实 Electron）

- 800 轮收起/展开/焦点：**13/13 PASS**。收起 `content-visibility=hidden`、`aria-hidden=true`、`.tool-head=800`、DOM 94,299；展开 `visible`、clientHeight 68、`.tool-head=800`、DOM 94,303；收起中 toggle 聚焦 `visible`、失焦 `hidden`；控制台 0 错误。
- FindBar 折叠内命中：**9/9 PASS**。自造一轮夹具（中间 assistant 正文在收起 process-fold 内），真实 FindBar 搜索后 fold `data-open=true`、body `visible`、`.row.find-hit` 矩形 top 227 / bottom 254.2（视口 866）、计数 1/1；命中行自身可见，不是只滚折叠行。
- 证据：`../apps/desktop/outputs/perf-long-session-2026-12-03/acceptance3/behavior-perf.json`、`behavior-fold.json` 与四张截图。

## 五、API 修复

- 根因：`WindowWorkspaceContext.run()` 入栈保存 `entry.workspace` 值快照；旧 `select()` 只改 `entry.workspace`，同一 invocation 的 `current()` 仍是旧值 ⇒ 首开装空、切 B 装 A、失败清空无效。
- 修复：`select()` 成功/空串清空时同步 `call.workspace`；失败/过期不改；别的 invocation 快照不受影响。
- 独立复现 `apps/desktop/outputs/api-audit-2026-12-03/repro-fixed.ts`：**13/13 断言，exit 0**。首开 A 装 A；A→B 装 B；失败保留 GOOD；renderer 补报 `""` 后 workspace=null、providers=[]；providerInfo 一致。
- 行为测试 `window-workspace-context.test.ts` 14 条（新增 7 条）全绿。
- 保留项：broken `.agent/providers.json` 在 provider 页静默空列表、无全局横幅，待业主裁决；本轮未改。

## 六、证据与计数

- P1：checks 234/234、captures 24、errors 0、failures 0；digest `73e19317dc581af37182bcac8253ee9e69b53444bdff0e772af74a65e7d4b9f7`；buildFresh=true；head=base=`befc0c27`。摘要 focused 18/311、desktop 470/3276（2 skipped）、core 737/8715。
- 四探针：CDS rendered+officialSheet、errors 0；IME 6/6；queue 6/6；overlay 5/5；四份 `rendererDigest` 均与 P1 相同（`73e19317…`）、`buildFresh=true`。
- P2：status=pass、failedChecks=0、1004/1004、316 captures、8 comparable、unexplained 199142、errors 0、failures `[]`；`p1Baseline.rendererDigest` 与 P1 相同。
- P2 verification：十项全 pass（parityReference、focused 13/171、desktop 471/3284（2 skipped）、core 737/8715、typecheck、boundary、renderer、docs、diff、evidenceJudge 3/3）。
- 全量：桌面 472 文件 / 3285 通过 + 2 跳过（3287），0 红；根 737 文件 / 8715 条，0 失败。
- 备份：`/tmp/cairn-evidence-backup-round3-20261204/`（P1 51 文件 3.3M、P2 344 文件 57M、四探针 13 文件）；密封参考 `outputs/claude-parity-reference-2026-11-29/` 工作树状态为空（26 文件，0 改动）。
- 证据目录：`../apps/desktop/outputs/parity-resign-2026-12-04/`（P1/P2/探针/全量/门禁日志与 `acceptance-summary.json`）。

## 七、未验边界

- **P2 官方像素签收仍 blocked**：官方会话/运行时态语料缺失；P2 的 unexplained 199142 按现行「记录不判红」口径保留，不是像素签收通过。
- **HEAD 认证未做**：本报告覆盖未提交工作树，不冒充提交级认证。
- 原生 find-in-page 不命中收起折叠文字；应用内 FindBar 仍按 DOM `textContent` 统计并补折叠行回退。
- hover/focus 收起过渡边缘按评审列为非阻塞。
- 性能读数为 Apple M3 单机 + 合成夹具，不外推 CI；本轮未重跑长跑（A3 已在最终 renderer 源上通过，之后只改测试文件）。
- 工作树未提交；未跑 `parity:seal`；密封参考未改。

## 八、结论

- **PASS（本批范围）**：性能、行为、API 修复、P1/P2 重签、P2 verification、桌面全量与根全量均通过；门禁 0 红。
- 下一轮可处理仅剩的开放边界：P2 官方像素签收、HEAD 认证、原生 find-in-page 口径确认；本批不再改产品代码。
