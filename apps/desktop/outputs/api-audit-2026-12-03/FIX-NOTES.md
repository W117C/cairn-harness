# API 审计修复说明（2026-12-03 评审 REVISE + 验收 FAIL）

## 结论

- 修复 1：`WindowWorkspaceContext.select()` 成功后同步**本次 invocation** 的 workspace 快照；过期/失败不改快照，别的 invocation 的稳定快照不受影响。
- 修复 2：FindBar 命中收起态 `process-fold` 时先展开，再滚到命中行并显示 `find-hit`；时间线跳转复用同一助手。
- 绿色复现：`repro-fixed.ts` → **13/13 断言通过，exit 0**；旧的 `repro-after.log` 仅作“修前/修后打印对照”（其末尾断言仍是旧 bug 口径）。
- 未改验收目录原件，未改性能证据目录的 7 个最终 JSON / `前后对照.md`，未 commit/push/reset。

## 修复 1：select 后同一调用读旧快照

### 根因

`run()` 入栈时把 `workspace: entry.workspace` 存进当前 `Invocation`；`select()` 只更新 `entry.workspace`，`current()` 仍读 `call.workspace`。因此：

- 首开 A：`current()` 仍是 null → 装空；
- A→B：装的是 A 的 providers；
- 失败后渲染层补报 `setWorkspaceContext("")`：`current()` 仍是旧工作区 → 清不掉注册表。

### 修法

`apps/desktop/src/main/window-workspace-context.ts`：

- `select()` 先取 `const call = this.invocation.getStore()`；
- 空串清空：同步 `entry.workspace = null` 与 `call.workspace = null`；
- 非空：校验成功且 `entry.version === version` 时，同步 `entry.workspace` 与 `call.workspace`；
- 校验失败、慢校验过期、窗口已关闭：不改 `call.workspace`；
- `run()` 的“入栈快照”语义不变：别的调用 select 不会改写本调用已捕获的 workspace。

### 复现前后读数

原始验收脚本：`apps/desktop/outputs/perf-long-session-2026-12-03/acceptance/repro-window-workspace-snapshot.ts`。

| 步骤 | 修前 | 修后 |
|---|---|---|
| 首开 A | `after=null`，`installed=[]` | `after=/ws/A`，`installed=[providers-of:/ws/A]` |
| A→B | `after=/ws/A`，`installed=[providers-of:/ws/A]` | `after=/ws/B`，`installed=[providers-of:/ws/B]` |
| 失败切换后的清空上报 | `after=/ws/GOOD`，`installed=[providers-of:/ws/GOOD]` | `after=null`，`installed=[]` |
| 清空后 providerInfo | `workspace=null`，`providers=[providers-of:/ws/GOOD]` | `workspace=null`，`providers=[]` |

- 修前脚本 exit 0，打印旧结论「首次开 A 装空；切到 B 装 A；失败清空后注册表仍留着 GOOD 的清单」。
- 修后 `repro-after.log` 的**打印读数**已变成「首开装 A、切 B 装 B、失败清空后注册表为空」；该文件仅作为打印对照。
- 该验收脚本末尾的内置断言仍是按**旧 bug** 写的（`s0.installed.length===0`、`s2=A`、`f2=GOOD` 等），所以修后按预期 exit 1。按指令**没有修改它的断言来迁就旧值**。
- **绿色证据**是 `repro-fixed.ts`（真实 `WindowWorkspaceContext` + handler 同构）：13/13 断言通过、`exit 0`，输出在 `repro-fixed.log`。它断言首开 A 装 A、A→B 装 B、失败保留 GOOD、失败后补报 `""` 清空并装 `[]`、providerInfo 一致。
- 清空语义要说准：`select` 非 ok **不清空** entry/call/注册表；只有 renderer 最新一次失败后补报空串、空串 `select("")` 成功，才清空并安装 `[]`。

### 行为测试

`apps/desktop/tests/window-workspace-context.test.ts`（**14 条全绿**；新增 7 条）：

1. 同一 run 首开 `select("A")` 后 `current()="A"`；
2. 同一 run `A→B` 后 `current()="B"`；
3. 同一 run `select("")` 后 `current()=null`；
4. 失败 select 不改当前快照；
5. 过期慢校验不改快照：老 invocation 仍 null，成功的新 invocation 仍 `"new"`，窗口最终值也是 `"new"`；
6. 跨两次 run：第二次入栈读到 A，`select("")` 后 `current()=null`，下一次 run 仍 null（修前代码会红：call.workspace 仍 A）；
7. 跨两次 run：失败 select 保留 A，随后 `select("")` 清空，下一次 run 仍 null（修前代码会红）。

变异核验：临时短路 `select` 的 `call.workspace` 同步（模拟修前）→ `-t "跨两次 run"` 两条均红；已恢复，14/14 绿。

## 修复 2：FindBar 命中收起态 process-fold 无可见落点

### 根因

命中在收起态 `process-fold` 内时，折叠体是 `visibility:hidden + content-visibility:hidden`；只把 `find-hit` 加在内层 `.row` 上，用户看不到选中反馈。

### 修法

- 新增 `apps/desktop/src/renderer/process-fold-dom.ts`：
  `openClosedProcessFold(el)` 查找 `el.closest('.process-fold[data-open="false"]')`，点它的 `.process-fold-toggle`，返回 fold；没有收起折叠返回 null。无 toggle 时仍返回 fold，交给调用方回退。
- `components/FindBar.tsx`：
  - `flash` 改名并导出 `flashFindHit(el)`；
  - 发现收起折叠 → 先点开 → `setTimeout(0)` 后再滚；
  - 延迟回调用 `processFoldScrollAnchor(el)` 重查 anchor；React 尚未提交/无 toggle 时回退滚折叠行；
  - 滚动后照旧给 `.row` 加 `find-hit`。
- `state/conversation-navigation.ts`：
  - 时间线跳转先 `openClosedProcessFold(el)`（保留 toolcluster 既有展开逻辑）；
  - 下一帧用 `processFoldScrollAnchor(el ?? null)`；展开成功滚事件本身，失败回退折叠行。
- `process-fold-dom.ts` 另导出 `processFoldScrollAnchor(el)`：
  `el instanceof HTMLElement ? (el.closest('.process-fold[data-open="false"]') ?? el) : null`。

### 行为测试

`apps/desktop/tests/find-bar.test.tsx`（**12 条全绿**；新增 5 条）：

1. `openClosedProcessFold`：收起折叠内命中 → `closest` 收到选择器、toggle.click 一次、返回 fold；
2. `openClosedProcessFold`：无收起折叠 → null；
3. `openClosedProcessFold`：折叠在但 toggle 缺失 → 返回 fold 供回退；
4. `flashFindHit` 行为（fake DOM + stub `HTMLElement`/`window`）：toggle.click 一次、`hit.scrollIntoView` 被调用（fold 不滚）、`row.classList.add("find-hit")`；删掉 flash 里的展开调用会红；
5. `processFoldScrollAnchor`：折叠态返回 fold、展开态返回自身、null 返回 null。

时间线路径的 `openClosedProcessFold` + `processFoldScrollAnchor` 行为由上述助手/行为测试覆盖；rAF 时序仍由 inspector 的源码接线断言保留。

变异核验：临时短路 `flashFindHit` 里的 `openClosedProcessFold(el)` 调用 → find-bar 行为测试 1 条红（`toggle.click` 0 次）；已恢复，12/12 绿。

## 校验

- `pnpm --filter cairn-desktop typecheck`：exit 0。
- `pnpm --filter cairn-desktop build`：exit 0。
- `cd apps/desktop && pnpm exec vitest run --config vitest.config.ts --maxWorkers=2 tests/window-workspace-context.test.ts tests/find-bar.test.tsx tests/inspector.test.tsx tests/layout-motion.test.tsx tests/process-fold.test.tsx tests/stream-nav.test.tsx`
  → **6 文件 / 86 条全绿**（window-workspace 14、find-bar 12、inspector 23、layout-motion 5、process-fold 9、stream-nav 23）。
- `pnpm renderer-layer-check`：绿（303 个渲染层源文件）。
- `pnpm docs-check`：全绿。
- `git diff --check`：exit 0。

## 未修项 / 边界

- `stream-process.css` 的 hover/focus 收起过渡边缘按评审列为非阻塞，本轮未改；原生 find-in-page 不命中收起折叠文字已声明。
- 上一轮 API 审计发现「broken `.agent/providers.json` 在 UI 静默为空」仍未修（需业主裁决是否加全局 notice），不在本修复范围。
- 本轮未跑 400/800 性能长跑（验收下一轮统一复跑），未重签 P1/P2。

## 工作树

未提交；未 commit / push / reset / stash。验收目录与性能证据原件均未覆盖。
