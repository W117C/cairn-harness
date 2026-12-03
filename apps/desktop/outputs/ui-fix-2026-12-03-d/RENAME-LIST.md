# 第 3 项：文案改名清单

业主口径：**日常操作面统一叫「任务」；只有用户读原始日志的地方保留「会话」**；「群会话」→「群聊」；「会话模式」要一句话说明它控制什么。

## 总量（`git show 238bd607 --numstat` 实测，不是估的）

| 范围 | 改动行 |
|---|---|
| `strings.ts` | 59 增 / 57 删 |
| `strings-settings.ts` | 10 / 10 |
| `strings-composer.ts` | 10 / 10 |
| `strings-session-header.ts` | 6 / 6 |
| `strings-gate.ts` | 3 / 3 |
| `strings-panes.ts` | 2 / 2 |
| `strings-en-US.ts` | 2 / 1（新增 `surfaceMode.desc`） |
| **`strings*` 小计** | **92 增 / 89 删** |
| 主进程（`channels.ts` / `card-action-handlers.ts` / `doctor.ts` / `workflow-graduate.ts` / `session-handlers.ts` / `sidechat-handlers.ts`） | 9 条 |
| 类型字面量联合（`state/app-commands.ts`） | 3 / 1 |
| 判卷换钉（`tests/*`，7 个文件） | 28 / 25 |
| 样式（`styles.css` / `cairn-theme.css` / `ui.css`） | 20 / 6 |
| 全提交合计（45 文件，含 6 张截图） | 169 增 / 151 删 |

**先前口头说的「88 条」是错的** —— 那是按旧值字符串数出来的，含重复。真实数字是上面这张表。

## 保留「会话」的只有 3 处（都是用户读原始日志的地方）

| 键 | 值 | 为什么保留 |
|---|---|---|
| `sessionLog.title` | 会话日志 | 这是磁盘上的 JSONL 原文，叫「日志」才对得上文件 |
| `sessionLog.pathAria` | 会话日志路径 | 同上，读屏会念出真实路径 |
| `sessionLog.logAria` | 会话日志内容 | 同上 |

另有 `终端会话` 已回滚保留 —— 它指的是 shell session，不是本产品的「任务」。

## 「会话模式」→「任务模式」并加说明

```ts
surfaceMode: {
  label: "任务模式",
  desc: "只读对话，还是允许它改这个项目里的文件。",   // ← 新增，一句话说清它控制什么
}
```

英文同步：`Task mode` / `Read-only chat, or allow it to change files in this project.`

---

共 63 条（strings.ts 53 / strings-settings.ts 10）

### A. 「群会话」→「群聊」（4 条）

| 键 | 旧 | 新 |
|---|---|---|
| `groupName` | 群会话名字（可空） | 群聊名字（可空） |
| `groupCreate` | 新建群会话 | 新建群聊 |
| `groupCreated` | 已建群会话  | 已建群聊  |
| `groupNeed` | 先建一条群会话，再推进轮次 | 先建一条群聊，再推进轮次 |

### B. 「会话」→「任务」（62 条）

| 文件 | 键 | 旧 | 新 |
|---|---|---|---|
| -settings.ts | `usage` | 用量（按成员，当前会话） | 用量（按成员，当前任务） |
| -settings.ts | `usageEmpty` | 当前会话还没有用量读数 | 当前任务还没有用量读数 |
| -settings.ts | `boundSession` | 绑定会话 | 绑定任务 |
| -settings.ts | `preferencesDesc` | 只含主题、字号、权限档、预算与开关；模型、项目路径、会话不进备份。 | 只含主题、字号、权限档、预算与开关；模型、项目路径、任务不进备份。 |
| -settings.ts | `importNote` | 将覆盖 {count} 项：{names}{more}。模型、项目路径、会话与首启标记不会改变。 | 将覆盖 {count} 项：{names}{more}。模型、项目路径、任务与首启标记不会改变。 |
| -settings.ts | `resetNote` | 会把主题、字号、权限档、预算与开关恢复为默认；模型、项目路径、会话与首启标记不会改变。 | 会把主题、字号、权限档、预算与开关恢复为默认；模型、项目路径、任务与首启标记不会改变。 |
| .ts | `loading` | 正在读取会话… | 正在读取任务… |
| .ts | `failed` | 会话未能完整读取 | 任务未能完整读取 |
| .ts | `label` | 会话模式 | 任务模式 |
| .ts | `saveFailed` | 会话表面模式保存失败：{reason} | 任务表面模式保存失败：{reason} |
| .ts | `paneSession` | 会话预览 | 任务预览 |
| .ts | `search` | 搜索会话 | 搜索任务 |
| .ts | `searchTip` | 搜索会话 | 搜索任务 |
| .ts | `searchPlaceholder` | 搜索会话… | 搜索任务… |
| .ts | `listAria` | 会话列表 | 任务列表 |
| .ts | `loadFailed` | 会话列表没有加载成功 | 任务列表没有加载成功 |
| .ts | `noMatch` | 没有匹配「{q}」的会话 | 没有匹配「{q}」的任务 |
| .ts | `sessionMore` | 会话操作 | 任务操作 |
| .ts | `isolatedLabel` | 这条会话在工作树里跑（改动先落在这里，合并才回主目录） | 这条任务在工作树里跑（改动先落在这里，合并才回主目录） |
| .ts | `sessionMoreTip` | 会话操作：{title} | 任务操作：{title} |
| .ts | `archivedTip` | 已归档的会话：点开可查看，会话菜单里可取消归档 | 已归档的任务：点开可查看，任务菜单里可取消归档 |
| .ts | `relocateTip` | 文件夹被移动或改名后指向新位置；项目与会话记录不变 | 文件夹被移动或改名后指向新位置；项目与任务记录不变 |
| .ts | `empty` | 「{label}」下没有会话 | 「{label}」下没有任务 |
| .ts | `title` | 筛选会话 | 筛选任务 |
| .ts | `note` | 运行中 = 本进程里正在跑的会话；已置顶 / 已归档 / 定时任务按会话属性。等待决定、出错、已完成这类实时状态要等会话索引接上后再加，先不摆空壳。 | 运行中 = 本进程里正在跑的任务；已置顶 / 已归档 / 定时任务按任务属性。等待决定、出错、已完成这类实时状态要等任务索引接上后再加，先不摆空壳。 |
| .ts | `archiveNote` | 归档后会话移出常规列表，收进侧栏底部的「已归档」分组；随时能取消归档。归档不删任何内容。 | 归档后任务移出常规列表，收进侧栏底部的「已归档」分组；随时能取消归档。归档不删任何内容。 |
| .ts | `archiveRunningNote` | 该会话正在运行：归档后本轮（含已排队消息）会在后台继续跑，完成后照常通知。 | 该任务正在运行：归档后本轮（含已排队消息）会在后台继续跑，完成后照常通知。 |
| .ts | `deleteAria` | 删除会话确认 | 删除任务确认 |
| .ts | `deleteNote` | 此操作无法撤销：该会话的全部记录将从磁盘删除（含旁路提升历史与队列残留）。 | 此操作无法撤销：该任务的全部记录将从磁盘删除（含旁路提升历史与队列残留）。 |
| .ts | `deleteFilesNote` | 工作区里的文件不受影响——agent 改过的文件不会随会话回滚。 | 工作区里的文件不受影响——agent 改过的文件不会随任务回滚。 |
| .ts | `deleteRunningNote` | 该会话正在运行：确认后会先停止本轮，再删除。 | 该任务正在运行：确认后会先停止本轮，再删除。 |
| .ts | `sessionDotAria` | 本会话已显式选择 | 本任务已显式选择 |
| .ts | `rename` | 重命名当前会话（点工具栏会话名亦可） | 重命名当前任务（点工具栏任务名亦可） |
| .ts | `cycleSession` | 下一个 / 上一个会话 | 下一个 / 上一个任务 |
| .ts | `noSession` | 还没有会话——按 {key} 新建一个 | 还没有任务——按 {key} 新建一个 |
| .ts | `renameNeedsSession` | 先打开一个会话，才能重命名 | 先打开一个任务，才能重命名 |
| .ts | `alreadyHome` | 已经在主页——按 {key} 新建会话 | 已经在主页——按 {key} 新建任务 |
| .ts | `leftRunning` | 已回到主页；这一轮仍在后台运行，左侧会话行可继续查看 | 已回到主页；这一轮仍在后台运行，左侧任务行可继续查看 |
| .ts | `menuLockedSession` | 暂不可切换：会话读取失败，请先重试 | 暂不可切换：任务读取失败，请先重试 |
| .ts | `menuLockedCreating` | 暂不可切换：正在创建会话… | 暂不可切换：正在创建任务… |
| .ts | `session` | 会话 | 任务 |
| .ts | `palette` | 命令面板（搜索会话/项目/设置/操作） | 命令面板（搜索任务/项目/设置/操作） |
| .ts | `closeSession` | 关闭当前会话（回主页；窗口不关） | 关闭当前任务（回主页；窗口不关） |
| .ts | `cycleTab` | 下一个 / 上一个会话（可在设置里关） | 下一个 / 上一个任务（可在设置里关） |
| .ts | `autoMemory` | 会话结束自动沉淀记忆 | 任务结束自动沉淀记忆 |
| .ts | `autoMemoryDesc` | 关掉后只在本会话内有效，不跨会话继承。 | 关掉后只在本任务内有效，不跨任务继承。 |
| .ts | `maxBudgetUsd` | 单会话成本上限（美元） | 单任务成本上限（美元） |
| .ts | `scheduleCap` | 同时运行的定时会话上限 | 同时运行的定时任务上限 |
| .ts | `inspectorNoChanges` | 当前会话还没有改动 | 当前任务还没有改动 |
| .ts | `labelSessions` | 会话数据 | 任务数据 |
| .ts | `eventSessionStart` | 会话开始 | 任务开始 |
| .ts | `eventSessionEnd` | 会话结束 | 任务结束 |
| .ts | `heatDayLabel` | {day}，{sessions} 个活跃会话，{n} 条用量记录，{tokens} Token | {day}，{sessions} 个活跃任务，{n} 条用量记录，{tokens} Token |
| .ts | `heatCaption` | {sessions} 个会话 · {n} 条用量记录 · {tokens} Token | {sessions} 个任务 · {n} 条用量记录 · {tokens} Token |
| .ts | `lifetimeSessions` | 累计会话 | 累计任务 |
| .ts | `skippedSessions` | {n} 个会话无法读取。 | {n} 个任务无法读取。 |
| .ts | `noUsageSessions` | {n} 个会话没有上报用量；没有记录不代表消耗为零。 | {n} 个任务没有上报用量；没有记录不代表消耗为零。 |
| .ts | `emptyWithSessions` | 已找到会话，但模型尚未上报有效用量。对话活动仍可在下方查看。 | 已找到任务，但模型尚未上报有效用量。对话活动仍可在下方查看。 |
| .ts | `loadingSessions` | 正在读取会话用量… | 正在读取任务用量… |
