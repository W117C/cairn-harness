// 截图工具的 seed fixture —— **唯一数据真相**。
//
// 这里只描述「要什么内容」，落盘/签名/时间戳由 ../seed-fixture.mjs 负责。
// 改内容就改这个文件，然后 `node scripts/seed-fixture.mjs --print` 看落盘计划。
//
// 三条硬约束（2026-12-04 实测，改之前先读 README.md）：
//   1. 不放 agent_spawned —— 打开会话时 applyCrashRecovery 会给没有终态的 worker
//      补发 agent_status/agent_result 并**追加进 JSONL**，fixture 就不再可重复。
//   2. 不放主会话终态 agent_status(done/failed/cancelled) —— derived/stream.ts:300
//      的 interruptTools() 会把所有 pending 工具行改成 interrupted，
//      「进行中」卡片就变成「未收到结果」。
//   3. 进行中的 tool_call **不写 ts** —— Stream.tsx:189 的 LiveToolDuration 按
//      now - ts 跑秒表，写了 ts 每次截图数字都不一样。缺席 ts ⇒ 不渲染耗时位。

/** 固定基准时刻：所有事件 ts 由它派生，保证「耗时」列每次一致。 */
export const BASE_TS = Date.parse("2026-12-04T09:00:00.000Z");

/** **冻结的「现在」**：截图时把渲染层时钟钉在这里（page.clock.setFixedTime）。
 *  不钉的话「4 小时前 / 11 小时前」这类相对时间标签会随真实钟点漂移，基线就不可重复。
 *  取 20:00 本地（UTC+8），让 today 桶的「2 小时前」落在同一天内。 */
export const FIXED_NOW = Date.parse("2026-12-04T12:00:00.000Z");
const at = (sec) => BASE_TS + sec * 1000;

/** 助手回复正文：markdown 四要素（标题 / 列表 / 代码块 / 表格）各至少一处。 */
export const ASSISTANT_MARKDOWN = `## 测试失败的原因

跑了一轮全量，失败集中在两个地方：

- **快照过期**：\`profile.test.ts\` 的 3 条断言还钉着旧字段名
- **时区依赖**：\`formatDate\` 用了本地时区，CI 上是 UTC
- 其余 41 条通过，不是回归

### 复现命令

\`\`\`bash
pnpm vitest run tests/profile.test.ts --reporter=verbose
\`\`\`

### 三轮结果对照

| 轮次 | 通过 | 失败 | 耗时 |
|---|---|---|---|
| 修改前 | 41 | 3 | 2.4s |
| 改快照 | 43 | 1 | 2.1s |
| 改时区 | 44 | 0 | 2.0s |

时区那条建议统一走 \`Intl.DateTimeFormat\`，不要再手写偏移。
`;

/** 主对话：用户消息 + 四种工具卡片 + markdown 回复 + 报错 + 审批 + 进行中。 */
export const MAIN_SESSION_ID = "fixture-main";
export const MAIN_SESSION_EVENTS = [
  { type: "session_meta" },
  {
    type: "user_message",
    ts: at(0),
    content: "帮我看看这个项目的测试为什么跑不过，顺便把结果整理成一份说明。",
  },

  // ① 读文件 · 成功
  { type: "tool_call", ts: at(2), id: "call-read-1", name: "read_file", args: { path: "tests/profile.test.ts" } },
  {
    type: "tool_result", ts: at(3), callId: "call-read-1", ok: true,
    output: 'import { describe, expect, it } from "vitest";\nimport { profileOf } from "../src/profile";\n\ndescribe("profile", () => {\n  it("keeps the display name", () => {\n    expect(profileOf({ displayName: "Cairn" }).displayName).toBe("Cairn");\n  });\n});\n',
  },

  // ② 运行命令 · 成功
  { type: "tool_call", ts: at(5), id: "call-run-1", name: "run_shell", args: { command: "pnpm vitest run --reporter=dot" } },
  {
    type: "tool_result", ts: at(11), callId: "call-run-1", ok: true, exitCode: 0,
    output: " ✓ tests/profile.test.ts (3)\n ✓ tests/format.test.ts (8)\n ✗ tests/snapshot.test.ts (3)\n\n Test Files  2 passed | 1 failed (3)\n      Tests  41 passed | 3 failed (44)\n   Duration  2.41s\n",
  },

  // ③ 写文件 · 成功
  { type: "tool_call", ts: at(13), id: "call-write-1", name: "write_file", args: { path: "docs/test-notes.md", content: "# 测试说明\n\n快照与时区两处已修。\n" } },
  {
    type: "tool_result", ts: at(14), callId: "call-write-1", ok: true,
    change: "created", changedPaths: ["docs/test-notes.md"],
    output: "已写入 docs/test-notes.md（24 字节）",
  },

  // ④ 运行命令 · 失败（失败态卡片）
  { type: "tool_call", ts: at(16), id: "call-run-2", name: "run_shell", args: { command: "pnpm vitest run tests/snapshot.test.ts" } },
  {
    type: "tool_result", ts: at(19), callId: "call-run-2", ok: false, exitCode: 1,
    output: "AssertionError: expected 'displayName' to be 'name'\n  at tests/snapshot.test.ts:18:23\n\n Test Files  1 failed (1)\n      Tests  3 failed (3)\n",
  },

  // 助手回复（markdown 四要素）
  { type: "assistant_message", ts: at(24), content: ASSISTANT_MARKDOWN },

  // 用量（右侧 token 面板有数）
  { type: "usage", ts: at(25), inputTokens: 18420, outputTokens: 1265, cacheReadInputTokens: 12000, model: "fixture-model" },

  // 报错提示条
  { type: "error", ts: at(27), message: "验证步骤超时：tests/snapshot.test.ts 在 30s 内没有返回结果，已中止本轮。", step: 3 },

  // 等待审批的卡片（无 approval_resolved ⇒ 一直待审批）
  {
    type: "approval_requested", ts: at(29), id: "approval-1",
    tool: "run_shell", args_digest: "pnpm vitest run --update", risk: "high",
    risk_reasons: ["这条命令会覆盖已保存的测试快照", "会覆盖 tests/__snapshots__ 下的文件"],
  },

  // 进行中：**不写 ts**（否则秒表每次不同），且不配对 tool_result
  { type: "tool_call", id: "call-run-3", name: "run_shell", args: { command: "pnpm vitest run tests/format.test.ts --reporter=verbose" } },
];

/** 侧栏任务列表：不同标题 + 一个超长标题测截断 + 四个时间桶各一条。 */
export const TASK_SESSIONS = [
  { id: "fixture-long-title", title: "把设置页十四个分区的吸顶标题、输入框底色、焦点环、按钮层级、插件面板重复标题和字体栈全部对齐到统一的设计变量并逐项截图验收", bucket: "today" },
  { id: "fixture-review", title: "复核这轮改动的回归面", bucket: "today" },
  { id: "fixture-refactor", title: "拆分 events 投影层", bucket: "yesterday" },
  { id: "fixture-docs", title: "补齐本地运行文档", bucket: "past7" },
  { id: "fixture-archive", title: "归档旧基线", bucket: "earlier" },
];

/** 权限取证专用 fixture（2026-12-06）——**只在 snapshot --perm 时注入**。
 *
 *  为什么不直接加进 TASK_SESSIONS：那会改变侧栏任务列表，把现有全部基线截图都推倒。
 *  旧基线要保持字节可比，新取证另走一条开关。
 *
 *  三条会话分别盖：对话模式芯片 / 自动模式覆盖（顶栏偏离标识）/ 无覆盖对照。
 *  sidecar 里只写可落盘的三档——完全允许本来就不落盘，它的取证靠运行时点选。 */
export const PERM_SESSIONS = [
  { id: "fixture-perm-chat", title: "对话模式：只读芯片", bucket: "today", prefs: { surfaceMode: "claude" } },
  { id: "fixture-perm-auto", title: "自动模式覆盖：顶栏偏离", bucket: "today", prefs: { surfaceMode: "code", mode: "auto" } },
  { id: "fixture-perm-plain", title: "无覆盖：跟随默认档", bucket: "today", prefs: { surfaceMode: "code" } },
];

/** 压力场景 fixture（2026-12-07 业主第 4 项）——**只在 snapshot --stress 时注入**。
 *
 *  与 --perm 同一纪律：不进默认 seed，旧基线保持字节可比。
 *  三种真实场景，各盖一个此前没有取证的面：
 *   ① 240 个模型的供应商 → 模型启用弹窗（搜索/滚动/行形态在真实规模下的表现）
 *   ② 5 段以上思考记录的长对话 → 过程带折叠（多段思考 + 多簇工具）
 *   ③ 隐藏目录多且目录很深的项目 → 文件面板（默认隐藏 . 开头 + 深层展开）
 */

/** ① 240 个模型：真实供应商目录规模（OpenRouter 量级）。名字按真实命名习惯分布，
 *  含长名（截断压力）、思考声明有无（高级钮显隐）、价格有无（单位显示）。 */
export const STRESS_MODEL_COUNT = 240;
export const STRESS_MODELS = Array.from({ length: STRESS_MODEL_COUNT }, (_, i) => {
  const families = ["deepseek", "qwen", "glm", "llama", "mistral", "gemma", "phi", "yi"];
  const fam = families[i % families.length];
  const size = ["7b", "13b", "32b", "70b", "236b"][i % 5];
  // 每 17 个一个超长名（截断压力）；每 3 个支持思考；每 4 个有价格
  const long = i % 17 === 0 ? "-instruct-preview-experimental-2026-12-long-context" : "";
  return {
    id: `${fam}-${size}${long}-${String(i).padStart(3, "0")}`,
    contextWindow: [8192, 32768, 131072, 1000000][i % 4],
    ...(i % 3 === 0 ? { reasoningEfforts: ["low", "medium", "high"] } : {}),
    ...(i % 4 === 0 ? { price: { inputPerMTok: 0.14 + (i % 7) * 0.1, outputPerMTok: 0.28 + (i % 5) * 0.2 } } : {}),
  };
});

/** ② 长对话：6 段思考 + 5 簇工具（含 1 次失败），最后才是答复。
 *  过程带折叠的真实压力：摘要数要对、展开后每段思考都在、失败簇默认展开失败项。 */
export const STRESS_LONG_SESSION_ID = "fixture-stress-long";
export const STRESS_LONG_EVENTS = (() => {
  const out = [{ type: "session_meta" }, { type: "user_message", ts: BASE_TS, content: "把这个模块从头核一遍，逐段说明你查了什么。" }];
  let t = BASE_TS;
  const step = (ms) => { t += ms; return t; };
  for (let i = 0; i < 6; i += 1) {
    out.push({ type: "thinking_delta", ts: step(1000), callId: `s${i}`,
      text: `第 ${i + 1} 段：先确认这一处的口径。\n查一下调用方有没有别的假设。\n再决定要不要改。` });
    out.push({ type: "tool_call", ts: step(500), id: `s-call-${i}`, name: "read_file", args: { path: `src/mod/part-${i}.ts` } });
    out.push({ type: "tool_result", ts: step(800), callId: `s-call-${i}`, ok: i !== 3,
      ...(i === 3 ? { output: "Permission denied: src/mod/part-3.ts" } : { output: `// part-${i}\nexport const v = ${i};\n` }) });
    out.push({ type: "usage", ts: step(200), callId: `s${i}`, inputTokens: 100 + i, outputTokens: 20 });
  }
  out.push({ type: "assistant_message", ts: step(1000),
    content: "六段都核过了：第 4 处读不到（权限），其余五处口径一致。建议只改第 4 处的访问方式。" });
  return out;
})();

/** ③ 深目录 + 多隐藏目录：文件面板的真实项目形态。
 *  隐藏目录 8 个（.git/.agent/.claude/.venv/.cache/.idea/.vscode/.github），
 *  可见深层 6 级（src/renderer/components/composer/deep/nested/leaf）。 */
export const STRESS_HIDDEN_DIRS = [".git", ".agent", ".claude", ".venv", ".cache", ".idea", ".vscode", ".github"];
export const STRESS_DEEP_PATH = ["src", "renderer", "components", "composer", "deep", "nested", "leaf"];

/** 长模型 id（2026-12-06）：不在目录里的 wire 名，芯片会原样吐它。
 *  取自业主真实配置（provider id = custom，上游模型名自带 cn:）——不是编的长串。 */
export const PERM_LONG_MODEL_ID = "cn:hy4flash-free";

/** 记忆卡：项目层 3 张 + 用户层 2 张 = 5 张。topic 名只能 ASCII（store.ts:192）。 */
export const MEMORY_PROJECT = [
  {
    topic: "design-tokens",
    type: "project",
    body: "全站只用一个强调色 clay #d97757，且只允许出现在少数几处。布尔启用状态用橙色开关，列表/单选/多选的选中态用深色实心（主文字色）。",
  },
  {
    topic: "focus-ring",
    type: "project",
    body: "键盘焦点环用中性色、细、无发光：1px 主文字色描边 + 2px 外偏移。不用强调色，也不能出现蓝色。对比度底线 3:1，亮暗两主题都要实测。",
  },
  {
    topic: "screenshot-baseline",
    type: "reference",
    body: "截图对比一律用 dev 模式和 baseline-dev 作为基线，不要用 dist 构建。比较不能只看字节哈希，要结合像素区域、通道差和同代码重跑判断抖动。",
  },
];
export const MEMORY_USER = [
  {
    topic: "commit-discipline",
    type: "user",
    body: "一个 commit = 一条可证伪的断言。提交前先完整检查 diff、门禁、真实数据和库状态。完成报告要分级：已验证 / 未验证 / 存在风险。",
  },
  {
    topic: "verification-habit",
    type: "feedback",
    body: "判据类改动必须成对测试：该命中的命中，不该命中的没命中。验证一个「有效」的结论必须包含已知正例和反例，只看数值铺开不算验证。",
  },
];

/** 插件市场目录：5 个条目 + 2 个货架。域名是假的，不需要真实存在（只在安装时才解析）。 */
export const MARKETPLACE_CATALOG = {
  schemaVersion: 1,
  revision: "fixture-2026-12-04",
  generatedAt: "2026-12-04T00:00:00.000Z",
  // 远未来：让 stale 旗不因过期而立（但 origin=cache 仍会立 stale 横幅，见 README）
  expiresAt: "2030-01-01T00:00:00.000Z",
  packageHosts: ["plugins.example.com"],
  entries: [
    {
      id: "code-review", name: "Code Review", summary: "在提交前跑一轮结构化复核，输出可证伪的问题清单。",
      author: "Cairn Fixtures", sourceUrl: "https://github.com/example/code-review", license: "MIT",
      version: "1.4.0", publishedAt: "2026-11-28T00:00:00.000Z",
      packageUrl: "https://plugins.example.com/code-review-1.4.0.tgz",
      sha256: "a".repeat(64), sizeBytes: 20480,
      capabilities: { skills: 2, commands: 1, agents: 1, hooks: 0, mcp: 0, lsp: 0 },
      permissions: [], minAppVersion: "0.1.0",
    },
    {
      id: "test-runner", name: "Test Runner", summary: "把失败用例按根因分组，附上最小复现命令。",
      author: "Cairn Fixtures", sourceUrl: "https://github.com/example/test-runner", license: "Apache-2.0",
      version: "2.0.1", publishedAt: "2026-11-30T00:00:00.000Z",
      packageUrl: "https://plugins.example.com/test-runner-2.0.1.tgz",
      sha256: "b".repeat(64), sizeBytes: 40960,
      capabilities: { skills: 1, commands: 3, agents: 0, hooks: 1, mcp: 0, lsp: 0 },
      permissions: [], minAppVersion: "0.1.0",
    },
    {
      id: "doc-writer", name: "Doc Writer", summary: "从改动面反推该更新哪几段文档，不写空话。",
      author: "Cairn Fixtures", sourceUrl: "https://github.com/example/doc-writer", license: "MIT",
      version: "0.9.2", publishedAt: "2026-11-20T00:00:00.000Z",
      packageUrl: "https://plugins.example.com/doc-writer-0.9.2.tgz",
      sha256: "c".repeat(64), sizeBytes: 15360,
      capabilities: { skills: 3, commands: 0, agents: 0, hooks: 0, mcp: 1, lsp: 0 },
      permissions: [], minAppVersion: "0.1.0",
    },
    {
      id: "perf-probe", name: "Perf Probe", summary: "采样启动与渲染耗时，给出可对比的读数表。",
      author: "Cairn Fixtures", sourceUrl: "https://github.com/example/perf-probe", license: "MIT",
      version: "1.0.0", publishedAt: "2026-12-01T00:00:00.000Z",
      packageUrl: "https://plugins.example.com/perf-probe-1.0.0.tgz",
      sha256: "d".repeat(64), sizeBytes: 30720,
      capabilities: { skills: 1, commands: 2, agents: 0, hooks: 0, mcp: 0, lsp: 1 },
      permissions: [], minAppVersion: "0.1.0",
    },
    {
      id: "release-notes", name: "Release Notes", summary: "把一轮 commit 归并成读者能看懂的发布说明。",
      author: "Cairn Fixtures", sourceUrl: "https://github.com/example/release-notes", license: "BSD-3-Clause",
      version: "1.1.0", publishedAt: "2026-11-25T00:00:00.000Z",
      packageUrl: "https://plugins.example.com/release-notes-1.1.0.tgz",
      sha256: "e".repeat(64), sizeBytes: 12288,
      capabilities: { skills: 2, commands: 1, agents: 0, hooks: 0, mcp: 0, lsp: 0 },
      permissions: [], minAppVersion: "0.1.0",
    },
  ],
  shelves: [
    { id: "featured", title: "精选", entryIds: ["code-review", "test-runner", "perf-probe"] },
    { id: "writing", title: "写作与文档", entryIds: ["doc-writer", "release-notes"] },
  ],
};

/** settings.json 覆盖项：只开截图需要的面板，其余保持产品默认。 */
export const SETTINGS_OVERRIDES = {
  theme: "light",
  locale: "zh-CN",
  layout: {
    open: { memory: true, plugins: true, approvals: true, token: true },
  },
};

/** 剧本通道（M3A_MAIN_SCRIPT）：让「进行中」是**真实运行态**而不是伪造。
 *
 *  为什么需要它：runningSet 只由真实 send 与 openSession 回包填，
 *  window.agent 被 contextBridge 冻结（frozen + non-configurable），harness 包装不了。
 *  唯一干净路径是真起一场 run —— 而剧本通道零网络、零真实模型调用、确定性。
 *  provider-assembly.ts:163 只要 scriptedMainModelPath() 非空就走 createMockProvider，
 *  与 provider 选择无关，所以不需要配任何密钥。
 *
 *  末尾放一条长 sleep：工具真的在执行 ⇒ 卡片 pending ⇒「执行中」。
 *  秒表读 Date.now()，而截图时渲染层时钟已冻结 ⇒ 数字恒定。 */
export const LIVE_SCRIPT = [
  // 2026-12-07：带 thinking_delta —— 输出中思考行要有 ticker 可看（试用反馈 1 第三张图）。
  { type: "thinking_delta", callId: "live-think", text: "先想想怎么验证。\n需要跑一遍格式测试看看。\n再确认输出口径。" },
  { type: "assistant_message", content: "我跑一下格式测试，这一轮会比较久。" },
  { type: "tool_call", id: "live-1", name: "run_shell", args: { command: "sleep 300" } },
];
