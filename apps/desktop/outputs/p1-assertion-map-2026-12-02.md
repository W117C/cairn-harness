# P1 断言对照表（2026-12-02 · 已执行）

> **状态：已按业主 2026-12-02 指令执行完毕。P1 探针 234 条断言 0 失败。**
> 执行过程中修正了 3 处我原先判断错误的地方（见 §五）。

---

## 汇总

| 处置 | 条数 | 说明 |
| --- | --- | --- |
| **保留** | 24 | 不受改版影响，原样保留 |
| **替换** | 5 | 同一意图，换新口径 |
| **废弃（归档）** | 4 | 意图已不存在，无可替换物 |

---

## 一、需要你逐条确认的 9 条

### 废弃（4 条）

| # | 旧断言 | 为什么废弃 |
| --- | --- | --- |
| **D1** | `主区/侧栏/标题栏命中 7.37095.0 参考像素` | 暗色盘已从 `#191919 / #1d1d1d` 换成角色令牌映射（主区 `#1e1e1d`、侧栏 `#181817`）。旧的三个硬编码 RGB 不再代表任何设计意图。保留它 = 把旧灰阶钉成永久契约。**建议由下面 §三 的 A1 补位。** |
| **D2** | `首页卡片内层 fill 命中 7.37095.0 参考像素` | 首页卡片区已整体下架（`ProjectLauncher` 删除）。没有卡片就没有「卡片内层 fill」。 |
| **D3** | `Claude 模式只留 Next steps` | 首页的 Claude/Code 模式切换器已删。前提消失。 |
| **D4** | `${w}×${h} ${mode} Tab 顺序从 New/Search 开始且不经过旧模式开关` | 同 D3 —— 「不经过旧模式开关」里的开关已不存在。Tab 顺序本身仍有价值，见 R5。 |

### 替换（5 条）

| # | 旧断言 | 建议替换为 | 理由 |
| --- | --- | --- | --- |
| **R1** | `侧栏恰为 New/Search` | **侧栏顶部恰为 New/Search 两行；「能力」分组存在且默认 `data-open="false"`；展开后技能/工作树/插件/记忆 4 行齐全** | 旧断言数「DOM 里只有两个 `[data-row]`」。新设计把 4 个能力行收进折叠分组，所以「恰为两行」只对**顶层**成立。分两段验：折叠态数顶层，展开态数全部。 |
| **R2** | `首页 Code 双卡与 Composer dock` | **首页只有 Composer dock，没有卡片区**：`.composer-card` 在、`.home-card` / `.project-row` 不在 | 旧断言验「两张卡 + dock 都在」。卡片区已删，改成反向钉（卡片不许复活）。 |
| **R3** | `1005×732 首页卡几何命中 x468/y260/320×120 与 x468/y388/320×80` | **首页 Composer 卡几何：宽 680（窄窗 `min(680, 100%-48)`）、水平居中、距窗口底 24** | 旧断言钉的是已删除的两张卡的位置。新几何见 R3 的实测值：`l=509 r=1189 w=680`。 |
| **R4** | `Code 模式恢复 Recent environments + Next steps` | **首页不再有 Recent environments / Next steps 两块**（两者都不在 DOM） | 同 R2，改成反向钉。 |
| **R5** | `Tab 顺序从 New/Search 开始`（含 D4 的后半句） | **Tab 顺序从 New/Search 开始，且不经过 `.mode-switch`** | 前半句保留；后半句改成「该选择器不存在」。 |

---

## 二、保留（24 条，不用确认）

`主题属性与画布生效` · `SessionHeader 52px 实色无模糊` · `主页主区无滚动条占位` ·
`Hide 收起侧栏并聚焦 Show` · `Show 恢复 260px 侧栏` · `Search 展开并聚焦输入` ·
`Search 接受真实输入` · `Search Esc 收起并回焦入口` · `Routines 从账户菜单打开真实目的地` ·
`Settings 打开设置且标题从 52px 头下开始` · `Choose environment → AddProjectMenu 真实可达` ·
`会话头 52px 且开发工具收进单一入口` · `工作台工具菜单按需提供终端/文件/浏览器` ·
`post-send 建议点击只回填不发送` · `Header rename 真实输入替换草稿` ·
`Header rename 自动聚焦、Enter 提交并回显` · `New 回首页并清掉旧转录` ·
`${w}×${h} ${mode} 无溢出/裁切且卡与 Composer 完整` ·
`环境下拉展开` · `全部项目… 打开 dialog 并聚焦搜索` · `选项目后环境下拉回显该项目` ·
`Auto 危险档先确认且未落盘` · `Auto 确认后落盘并回显` · `Auto 可逆切回默认档`

> 注：环境/项目/自动模式这 6 条**已经改好**（陈旧选择器 `.environment-row` / `.project-row` /
> `.action-row` 在 `a5874c3a` 就没了，属于「探针坏了」而不是「设计变了」）。它们现在能跑。

---

## 三、你要补的 5 条新断言（我的实现建议）

### A1 · 暗色盘三层互不相同且来自令牌

**验什么**：主区 / 侧栏 / 标题栏三者的计算后颜色两两不同，且每个都能追到角色令牌。

**怎么验**（比钉 RGB 稳，换色不假红）：
```
① 读 .main / .side / .session-header 的 getComputedStyle().backgroundColor
② 三者互不相等（三区确实分开了）
③ 每个值都能在 cairn-theme.css 的令牌表里找到来源
   —— 用 `getComputedStyle(document.documentElement).getPropertyValue('--cairn-surface-base')`
   等角色令牌反查，而不是硬编码 RGB
```
**放哪**：`parity-p1-smoke.cjs` 替代 D1，或独立 `theme-layers.test.ts`（我倾向后者 ——
它不需要 Electron，静态判卷就能挡回归）。

### A2 · 首页问候语和快捷按钮行在

**验什么**：空态首页有问候语 + 快捷按钮行（`/ 调用技能`、`@ 引用文件`、`开启自动模式`）。

**怎么验**：`.empty-greet` 非空文本 + `[data-quick]` 至少 3 个（auto / skills / files）。
**注意**：任务开始后这排要隐藏（`data-empty="false"`），所以断言只在空态成立。

### A3 · 侧栏行顺序

**验什么**：`新任务 → 搜索 → 能力(分组) → 任务(小标题+筛选) → 工作区/日期 → 底部账户行`。

**怎么验**：按 `getBoundingClientRect().top` 排序，断言 DOM 顺序 = 视觉顺序。
顶层 `[data-row]` 恰为 `["new","search"]`（能力在分组里，不算顶层）。

### A4 · 强调色不超过三处

**验什么**：整页计算后颜色接近 clay(`#d97757`) 的元素 ≤ 3 个。

**怎么验**：已有 `CAIRN_ACCENT_AUDIT=1` 的 `design-audit.cjs` 钩子，扫描 `color(srgb ...)`
格式（不是 `rgb()` —— 本仓令牌链算出来是 `color(srgb ...)`，只认 `rgb()` 会得到假绿）。
**已知盲区**：假 API 下发送键 `disabled`、自动模式点不动，所以那两处只能靠 CSS 判卷钉。

### A5 · 组件内无写死颜色

**验什么**：`src/renderer/components/**/*.css` 与 `*.tsx` 里零 `#hex` / `rgb()` / `hsl(<数字>`。

**现状**：`tokens.test.ts` 已有「styles.css 零字面色值」，但**只扫 styles.css**。
建议扩到全部 renderer CSS + tsx 内联样式。
**我刚踩过一次**：在注释里写 `#383835` 就把它判红了 —— 说明这条规则是真的在跑。

---

## 三·补 · 五条新断言**已实现并全绿**

`tests/design-contracts.test.ts`（16 条），不需要 Electron：

| 断言 | 实现方式 | 结果 |
| --- | --- | --- |
| **A1** 暗色盘三层互不相同且来自令牌 | 读 `cairn-theme.css` 暗色块：三层都有声明、值互不相同、都从 `var(--gray-*)` 派生、三个来源令牌互不相同、块内零字面色值 | 5/5 ✅ |
| **A2** 首页问候语和快捷按钮行在 | `.home-stage-greeting` 存在且文本走 props、组件内无写死问候句、`data-quick="auto"` + `attach-btn labeled` 在、空态判据在 | 4/4 ✅ |
| **A3** 侧栏行顺序 | `new` 在 `search` 前、能力分组在两行后、四能力行顺序固定、筛选钉在「任务」行里、账户整行含头像+设置、单工作区不渲染标题 | 5/5 ✅ |
| **A5** 组件内无写死颜色 | 扫 renderer 全部 CSS + tsx 内联样式，剥注释后禁 `#hex` / `rgb()` | 2/2 ✅ |
| **A4** 强调色不超过三处 | `CAIRN_ACCENT_AUDIT=1` 真机扫描 | **2 个 owner** ✅ |

**A4 实测读数**（`outputs/accent-audit-2026-12-02`）：
- 暗色首页：`owners: { cairn-mark: 4, lucide: 8 }` → **2 个元素**
- 暗色设置页：`owners: { lucide: 8 }` → **1 个元素**（就是覆盖层下的自动模式图标）
- `total: 12` 是**属性计数**（一个元素 4 个颜色属性各算一次），不是元素数

> **A5 顺手抓到并修掉一处真违规**：`components/model-menu.css:226` 勾选框选中态写死 `color: #fff`，
> 已改 `hsl(var(--accent-brand-ink))`。
> 另外两处**合法例外**已在判卷里写明理由，不是豁免：
> ① `mask-image` 里的 `#000/#fff` 是遮罩 alpha 通道（只取亮度，与主题无关）；
> ② 二维码的纯黑白（跟主题变会扫不出来）。

---

## 四、封基线流程（你确认后执行）

1. 按本表改 `parity-p1-smoke.cjs`（9 条）+ 补 5 条新断言
2. 全量测试 → 目标 `0 failed`
3. `pnpm parity:seal` → 生成新参考基线
4. `pnpm parity:p1` / `pnpm parity:p2` → 全绿
5. **单独一次提交**：只含基线封存产物（旧基线保留归档，不删）

---

## 附：第 6 条失败测试说明（你问的 ①）

上一轮报「6 条失败」时，明细是：

| 测试文件 | 测试名 |
| --- | --- |
| `p1-evidence-summary.test.ts` | `keeps all probes on the same fresh renderer generation and records failures honestly` |
| `p1-evidence-summary.test.ts` | `keeps every measured navigation row visible in all comparison masks` |
| `p1-evidence-summary.test.ts` | `matches the capture and check counts instead of carrying a hand-copied total` |
| `p1-evidence-summary.test.ts` | `pins the uncommitted working-tree base without claiming HEAD certification` |
| `p1-evidence-summary.test.ts` | `re-hashes every declared capture and rejects byte or dimension drift` |
| `p2-evidence.test.ts` | `covers the full required working-tree matrix without silent skips` |

**为什么失败**：它们不是「界面不对」，是**证据与当前构建不是同一代**。

- `p1/p2-evidence` 读 `outputs/claude-parity-p1-2026-11-25/summary.json` 和
  `.../p2-2026-11-27/summary.json`，里面有 `rendererDigest`（renderer 源的哈希）。
- 每次 `pnpm build` 换代 → digest 变 → 旧证据被判「冒充通过」。
- 这是**设计上的正确行为**：它防止拿旧读数冒充新构建的通过。
- 唯一解法是你已批准的「封基线」（`parity:seal`），把新基线连同新 digest 一起写进证据。

> 另外上一轮还出现过 3 条**非确定性**失败（`session-header` / `window-vibrancy` /
> `stream-projection-scale`）：单独跑 19/19 全过、连续两次都过，只在全量并发时红。
> 这是全量并发下的时序抖动，不是真失败。本轮全量已不再复现。


---

## 五、执行时修正的三处（我原先判断错了）

| 项 | 我原先的判断 | 核对后的事实 | 修正 |
| --- | --- | --- | --- |
| **D3/D4** | 「模式切换器已删除，前提消失」 | **切换器还在**，只是从首页搬进了开发者工具菜单（`ComposerDeveloperTools` → `SurfaceModeControl`）。探针读数 `mode.checked === "code"` 证明它活着 | 恢复「模式可切 + 状态回显」断言；只废弃「卡片布局」那一半 |
| **A1** | 「三区互不相同」 | 主区与标题栏**本来就同色**（都是 `--cairn-surface-base`）。要求三者不同 = 把正常设计判成缺陷 | 改成「主区=标题栏=base，侧栏=sidebar，卡片=card」 |
| **A1（亮色）** | 令牌归属亮色也验 | 角色令牌层**只做了暗色**（业主：「亮色保持现状」），亮色下 `--cairn-surface-*` 为空 | 暗色验令牌归属；亮色只验「侧栏与主区可区分」 |

另外三处是**探针自身坏了**，不是设计变了：

- `.app-rail-user .avatar` → `.account-row`（账户入口改整行）
- `[data-composer-control="tools"]` → `.composer-tools-wrap > button`（开发者工具入口不再挂 data 属性）
- `.chip-pop` 判「关了没有」用 DOM 存在性 → 改用**可见性**（Popover 关闭后节点仍在 DOM，只是 0×0）
