# 第 7 项：设置页 / 看板页 · 公共控件使用情况

公共控件库两套并存（这是「未统一」的根因）：

- `components/ui/index.tsx` —— `PageShell / Section / Card / Row / ToggleRow / SelectRow / InputRow / TextInput / EmptyState / NeedsSetup / ErrorBanner / TechDetails / Button / Value`（新适配层）
- `components/settings-ui.tsx` —— `SettingsPage / SettingsSection / SettingsRow / SettingsInputRow / OptionCard / Field / Badge / Banner / StatusDot / EmptyState`

下表按实际 `import` 与 JSX 用法统计（不是按文件大小估）。「裸 class」= 该文件里自写的 `xxx-yyy` 类名数量，越高说明越没走公共控件。

## 设置页（16 个分区）

| 分区 | 公共控件 | 具体用了哪些 | 裸 class | 状态 |
|---|---|---|---|---|
| `general` | 3 | PageShell, SettingsSection, SettingsRow | **54** | ⚠️ 骨架接了，行内全裸写 |
| `provider` | 9 | Badge, Button, Card, ErrorBanner, Row, Section, StatusDot, TechDetails, TextInput | 26 | ✅ 基本接上 |
| `personalization` | 0 | — | 6 | ❌ 单个 textarea，未接 Section/Card |
| `subagents` | 4 | Badge, Field, SettingsSection, SettingsRow | 14 | ⚠️ 部分 |
| `team` | 9 | Button, Card, EmptyState, ErrorBanner, InputRow, Row, Section, SelectRow, Value | 2 | ✅ 最完整 |
| `channels` | 9 | Button, Card, EmptyState, ErrorBanner, InputRow, Row, Section, TechDetails, Value | 9 | ✅ 基本接上 |
| `permissions` | 4 | Card, OptionCard, Row, Section | 5 | ✅ |
| `shortcuts` | 1 | SettingsSection | 5 | ⚠️ 双列表是自写 `kx-*` |
| `advanced` | 6 | Badge, Card, Row, Section, TextInput, ToggleRow | 2 | ✅ |
| `about` | 3 | Field, SettingsRow, SettingsSection | 32 | ⚠️ 骨架接了，行内全裸写 |
| `hooks` | 2 | Badge, EmptyState | 22 | ⚠️ 列表行自写 |
| `mcp` | 3 | Badge, EmptyState, StatusDot | 18 | ⚠️ 列表行自写 |
| `network` | 7 | ErrorBanner, Field, NeedsSetup, SettingsInputRow, SettingsPage, SettingsRow, SettingsSection | 18 | ✅ 结构接上，局部自写 |
| `migration` | 4 | Banner, Field, SettingsRow, SettingsSection | 5 | ✅ |
| `usage` | 2 | ErrorBanner, PageShell | **57** | ❌ 图表区全自写 `ud-*` |
| `evolve` | 0 | （转调 `EvolvePanel`） | 0 | ❌ Panel 内仅 Banner + TechDetails，23 处裸写 |

## 看板页（`PAGE_ORDER` 7 个）

| 页面 | 公共控件 | 具体用了哪些 | 裸 class | 状态 |
|---|---|---|---|---|
| `plugins` | 2 | EmptyState, TechDetails | 27 | ⚠️ |
| `skills` | 1 | EmptyState | 15 | ⚠️ |
| `worktrees` | 1 | EmptyState | 7 | ⚠️ |
| `memory` | 5 | Button, Card, EmptyState, Section, SelectRow | 26 | ✅ 骨架接上 |
| `automation` | 1 | Banner | **65** | ❌ 表单全自写 `at-*` / `automation-*` |
| `evolve` | 0 | — | 23 | ❌ |
| `usage` | 2 | ErrorBanner, PageShell | **57** | ❌ 图表区全自写 |

## 结论

**已统一（9 个）**：`team`、`channels`、`provider`、`permissions`、`advanced`、`network`、`migration`、`memory`、`subagents`

**未统一（14 个）**，按优先级：

| 优先级 | 页面 | 理由 |
|---|---|---|
| P0 | `general`（54 裸） | 设置页首页，第一眼 |
| P0 | `automation`（65 裸） | 看板里裸写最多 |
| P1 | `usage`（57 裸，设置/看板共用同一组件） | 改一处两页受益 |
| P1 | `evolve`（23 裸） | 同上，共用 |
| P1 | `about`（32 裸） | 骨架已有，只需换行内 |
| P2 | `plugins` / `skills` / `worktrees` / `hooks` / `mcp` | 列表行自写，改动面大收益中 |
| P2 | `personalization` / `shortcuts` | 单控件页，量小 |

`usage` 与 `evolve` 是同一组件被设置页和看板页共用，改一次两处同时生效 —— 这是性价比最高的两处。

## 统计口径说明

- 「公共控件」= 该文件 `import` 并在 JSX 里实际出现的公共组件名（去重计数）
- 「裸 class」= `className="xxx-yyy"` 形式的自写类名出现次数
- 未统计 CSS 文件里的类定义，只看 TSX 使用侧
- `general` 的 54 与 `automation` 的 65 是真实读数，不是估的
