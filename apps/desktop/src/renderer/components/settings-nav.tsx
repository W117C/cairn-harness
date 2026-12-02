// 设置导航的轻量单源：命令面板只需要分区 id/标签，不应因此把设置页正文与工作台一起拉进首屏。
import { BarChart3, BookOpen, Brain, Bot, Cable, Users, Clock, FolderInput, GitBranch, Globe, KeyRound, Keyboard, Plug, Puzzle, RotateCw, Shield, SlidersHorizontal, Sparkles, UserRound, Webhook, Wrench } from "lucide-react";
import { STR } from "../strings";
import { getStrings } from "../state/locale";

import type { PageId } from "../app-controls";
export type { PageId } from "../app-controls";

/** Page metadata remains the shared source for durable pages and the two page-style settings sections. */
export const PAGE_ORDER: readonly PageId[] = ["plugins", "automation", "skills", "memory", "worktrees"];
/** 页面式分区（设置页里以整页形式呈现的那几个）：技能中心 / 工作树。
 *  2026-12-01：业主裁这两项移到主界面侧栏；留在设置页的这两项仍按整页渲染。 */
export const SETTINGS_PAGE_ORDER: readonly PageId[] = ["skills", "worktrees"];

export const PAGE_META: Record<PageId, { label: string; icon: React.JSX.Element }> = {
  plugins: { label: "插件", icon: <Puzzle size={14} /> },
  automation: { label: "自动化任务", icon: <Clock size={14} /> },
  skills: { label: "技能中心", icon: <BookOpen size={14} /> },
  memory: { label: "记忆系统", icon: <Brain size={14} /> },
  worktrees: { label: "工作树", icon: <GitBranch size={14} /> },
};

import type { SectionId } from "../app-controls";
export type { SectionId } from "../app-controls";

/** 页面式分区（技能中心 / 工作树）：设置页里以整页形式呈现的那几个。 */
export const PAGE_SECTIONS = SETTINGS_PAGE_ORDER.map((id) => ({ id, label: PAGE_META[id].label, icon: PAGE_META[id].icon }));

/** 设置分区（顺序固定，唯一事实源——导航与命令面板只许从这里取）。 */
export const SECTIONS: readonly { id: SectionId; label: string; icon: React.JSX.Element }[] = [
  { id: "general", label: "通用", icon: <SlidersHorizontal size={14} /> },
  { id: "provider", label: "模型与 Provider", icon: <KeyRound size={14} /> },
  { id: "personalization", label: "个性化", icon: <UserRound size={14} /> },
  { id: "subagents", label: "子 Agent", icon: <Bot size={14} /> },
  // 2026-11-16（v59）：团队成员——档案是补丁投影，名单与写入口都走团队事件日志。
  { id: "team", label: "团队", icon: <Users size={14} /> },
  // 2026-11-17（v80）：IM 渠道——飞书/邮件连接，消息进主 bot 任务，回信出渠道。
  // 2026-12-01 术语：界面统一叫「渠道」，不再出现「通道」。
  { id: "channels", label: "渠道", icon: <Cable size={14} /> },
  // 用户级 MCP 服务器（ZCode 独立管理对应面，2026-11-05）：<appData>/mcp.json 的管理面。
  { id: "mcp", label: "MCP 服务器", icon: <Plug size={14} /> },
  // 用户级 Hooks（ZCode HooksSection 对应面，2026-11-05）：<appData>/hooks.json 的管理面。
  { id: "hooks", label: "Hooks", icon: <Webhook size={14} /> },
  { id: "network", label: "联网搜索", icon: <Globe size={14} /> },
  { id: "usage", label: "用量统计", icon: <BarChart3 size={14} /> },
  // 2026-10-27：Evolve 只读报告（经验/实验/候选/预算/冻结态）。不注入、不晋升。
  { id: "evolve", label: "进化", icon: <Sparkles size={14} /> },
  { id: "permissions", label: "权限与安全", icon: <Shield size={14} /> },
  // 2026-10-18 补：AppSettings 里一直在生效、却没有开关的字段（记忆沉淀 / 跨文件波及 /
  // prompt 缓存 / 花费上限 / 隐私）——用户看不见也改不了，等于悄悄替他决定。
  { id: "advanced", label: "高级", icon: <Wrench size={14} /> },
  { id: "shortcuts", label: "快捷键", icon: <Keyboard size={14} /> },
  ...PAGE_SECTIONS,
  { id: "migration", label: "迁移导入", icon: <FolderInput size={14} /> },
  // 2026-11-17：about 从 Globe 换成 RotateCw（19 区里唯一一对撞图标：与「联网搜索」键盘上下扫
  // 时两行视觉不可分；RotateCw 呼应「更新」）。
  { id: "about", label: "关于与更新", icon: <RotateCw size={14} /> },
];

/** 导航分组（2026-12-01《Agent 桌面端 UI 规范》§6 设置页）：
 *  左侧导航分**四组**，组内分区按下列顺序。分组与分区同住这份导航元数据单源。 */
export type NavGroupId = "basic" | "tools" | "agent" | "advanced";

/** 四组各含哪些分区（顺序即显示顺序）—— 唯一事实源，导航只从这里取。
 *
 *  为什么少了五个（2026-12-01 规范 §6 的四组表里列了它们）：
 *   规范的四组表把「插件 / 技能 / 记忆 / 自动化 / 工作树」都列进去了，但那五个在
 *   Cairn 里**不是设置项** —— 它们是主界面目的地（插件 / 记忆 / 自动化）或整页面板
 *   （技能中心 / 工作树）。在设置页导航里再列一份 = 同一个东西两处入口
 *   （仓库纪律：一个概念全界面只有一个叫法 / 一处入口）。
 *   业主 2026-12-01 另裁「技能中心」与「工作树」移到主界面侧栏。
 *   所以这里的四组只含**真正的设置分区**，那五个入口统一在主界面侧栏。
 *   —— 本表是导航的唯一事实源：漏一个 ⇒ 它在导航里消失（用户没入口）；
 *      重复一个 ⇒ 导航里出现两项同一个分区。判卷：settings-section-titles.test.ts。 */
export const NAV_GROUPS: readonly { id: NavGroupId; sections: readonly SectionId[] }[] = [
  {
    id: "basic",
    sections: ["general", "personalization", "shortcuts"],
  },
  {
    id: "tools",
    sections: ["provider", "network", "mcp"],
  },
  {
    id: "agent",
    sections: ["subagents", "team", "channels", "evolve"],
  },
  {
    id: "advanced",
    // 迁移导入 / 关于与更新是系统级操作，归在最后一组末尾（规范四组没单列它们）。
    sections: ["permissions", "hooks", "usage", "advanced", "migration", "about"],
  },
];

export const NAV_GROUP_LABEL: Record<NavGroupId, string> = {
  basic: "基础",
  tools: "模型与工具",
  agent: "Agent 与协作",
  advanced: "安全与高级",
};

export function navGroupLabel(group: NavGroupId): string {
  return getStrings().navigation.navGroups[group];
}

// 第 1137 页：分区 id → 元数据一次建表；导航/标题/页头不再各自 find。
const SECTION_BY_ID = new Map(SECTIONS.map((s) => [s.id, s] as const));

export function sectionById(id: SectionId): (typeof SECTIONS)[number] | undefined {
  return SECTION_BY_ID.get(id);
}

/** 分区标题的唯一出口（第 949 页）：导航、命令面板与设置页头都从这里取。
 *  此前设置页头把七个标题又抄了一遍字面量——导航改了名、页头还留旧话。 */
export function sectionLabel(id: SectionId): string {
  return getStrings().navigation.sectionLabels[id] ?? id;
}

/** 分区搜索词（2026-10-18 补设置页搜索）：只补**同义/口语**词，不进 SECTIONS 本体——
 *  SECTIONS 的形状被壳导航与命令面板消费，加字段要连带改两处与它们的判据；
 *  词表单独一份，改词不影响任何既有 import 面。
 *  收录口径：用户会打、但分区名里没有的字（如「暗模式」「密钥」「预算」）。 */
export const SECTION_KEYWORDS: Readonly<Record<SectionId, string>> = {
  general: "主题 暗 亮 深色 夜间 外观 界面 语言 ctrl tab 循环 会话切换",
  personalization: "全局 自定义 指令 提示词 prompt 个性化 工作偏好",
  subagents: "子代理 子智能体 并行 worker 角色 委派 subagent",
  team: "团队 成员 成员档案 团队档 名单 roster 团队日志",
  channels: "渠道 通道 连接 飞书 lark 邮件 邮箱 email imap smtp 微信 wecom 机器人",
  migration: "迁移 导入 claude code codex 兼容 配置",
  provider: "模型 通道 api key 密钥 接口 glm openai anthropic gemini deepseek 自定义 识图 视觉",
  mcp: "mcp server 服务器 工具 模型上下文协议 stdio sse http 接入",
  hooks: "hooks 钩子 生命周期 会话开始结束 触发 命令 自动化",
  network: "联网 搜索 网络 检索 brave tavily searxng 服务地址 api key",
  usage: "用量 统计 token 活动 趋势 模型消耗 缓存 调用 账单",
  evolve: "进化 自进化 经验 实验 候选 预算 冻结 stop 证据 holdout",
  permissions: "权限 档位 模式 只读 自动 引导 审批 安全 沙箱 网络 方案 计划 写文件",
  advanced: "记忆 沉淀 波及 缓存 prompt 花费 预算 上限 成本 价格 隐私 遥测 统计",
  shortcuts: "快捷键 按键 键盘 键位 热键",
  plugins: "插件 扩展 mod",
  automation: "自动化 定时 任务 调度 计划任务 cron",
  skills: "技能 skill 命令 斜杠",
  memory: "记忆 memory 上下文",
  worktrees: "工作树 worktree 孤儿 清理 分支",
  about: "关于 更新 版本 诊断 日志 更新源 manifest 偏好 备份 迁移 导入 导出 许可证 license 数据目录",
};

/** 设置分区搜索（纯函数，可单测）：空查询 = 全量；按 label + 关键词做大小写不敏感的子串匹配。
 *  返回**保序**结果（顺序仍由 SECTIONS 定，不让匹配度重排——用户对固定顺序有肌肉记忆）。
 *  匹配口径：关键词**互相**子串匹配（词含查询 或 查询含词）——这样打「记忆」命中「记忆系统」，
 *  打「遥」也命中「遥测」，不必要求用户打全。 */
export function filterSections(query: string): readonly SectionId[] {
  const q = query.trim().toLowerCase();
  if (q === "") return SECTIONS.map((s) => s.id);
  return SECTIONS.filter((s) => {
    if (sectionLabel(s.id).toLowerCase().includes(q) === true) return true;
    const keys = (SECTION_KEYWORDS[s.id] ?? "").toLowerCase().split(/\s+/);
    return keys.some((k) => k !== "" && (k.includes(q) || q.includes(k)));
  }).map((s) => s.id);
}

/** 分区内的行级索引（2026-11-17）：行标签直接引用 STR 键（不抄字面量——标签改了这里跟着走），
 *  分区搜索从此能打到「行」这一级（此前只到分区级，用户得知道「这设置在哪个分区」才能找到）。
 *  诚实口径**不变**：这仍是人工维护的行清单（只收高频行），不是全文索引——没进表的行
 *  不参与匹配，与 SECTION_KEYWORDS 同一条纪律（不把全文搜索说成有的样子）。
 *  匹配口径与 filterSections 相同：label/keys 双向子串、大小写不敏感、保表序。 */
export interface SectionRowHint {
  readonly section: SectionId;
  readonly label: string;
  /** 搜索同义词（空格分词；双向子串匹配）。 */
  readonly keys: string;
}

export const SECTION_ROWS: readonly SectionRowHint[] = [
  // 通用
  { section: "general", label: STR.general.theme, keys: "主题 深浅色 暗色 亮色 夜间 外观" },
  { section: "general", label: STR.general.textSize, keys: "字号 字体大小 文字大小" },
  { section: "general", label: STR.general.uiSize, keys: "缩放 界面缩放 显示大小" },
  { section: "general", label: STR.general.wallpaperBlock, keys: "壁纸 压暗 不透明度 遮罩 玻璃 墙纸" },
  { section: "general", label: STR.general.ctrlTab, keys: "ctrl tab 会话切换 循环切换" },
  // 高级
  { section: "advanced", label: STR.advanced.autoMemory, keys: "记忆 沉淀 自动沉淀 自动记忆" },
  { section: "advanced", label: STR.advanced.promptCache, keys: "prompt 缓存 提示词缓存" },
  { section: "advanced", label: STR.advanced.maxBudgetUsd, keys: "花费 上限 预算 价格 成本" },
  { section: "advanced", label: STR.advanced.telemetry, keys: "遥测 隐私 统计 上报" },
  // 权限与安全
  { section: "permissions", label: STR.permissions.modesTitle, keys: "档位 模式 只读 自动 审批 沙箱" },
  { section: "permissions", label: STR.permissions.network, keys: "默认断网 离线 断网" },
  // 关于与更新
  { section: "about", label: STR.about.version, keys: "版本号 版本" },
  { section: "about", label: STR.about.license, keys: "许可证 license" },
  { section: "about", label: STR.update.manifestLabel, keys: "更新源 manifest" },
  { section: "about", label: STR.about.preferences, keys: "备份 导出 导入 恢复默认 偏好" },
  { section: "about", label: STR.about.doctor, keys: "诊断 运行诊断" },
  { section: "about", label: STR.about.details, keys: "工程细节 细节" },
];

/** 行级命中（纯函数，可单测）：空查询 = 空（行级只在搜索时出现）；命中保 SECTION_ROWS 序。 */
export function filterSectionRows(query: string): readonly SectionRowHint[] {
  const q = query.trim().toLowerCase();
  if (q === "") return [];
  return SECTION_ROWS.filter((r) => {
    const label = r.label.toLowerCase();
    if (label.includes(q) || q.includes(label)) return true;
    const keys = r.keys.toLowerCase().split(/\s+/);
    return keys.some((k) => k !== "" && (k.includes(q) || q.includes(k)));
  });
}
