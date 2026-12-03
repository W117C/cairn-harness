// 会话头部 STR 命名空间（2026-12-02 从 strings.ts 拆出）。
// 动因：strings.ts 撞 I4 行数帽（实测 1205 > 1200）——按规矩「先拆再长」，不再往上顶帽。
// 本文件只放纯数据；消费方照旧 `STR.sessionHeader.x`（strings.ts 在原位置 spread 回来），
// 键名与值逐字不变（拆分前后由 strings.test 与各处值锚判卷共同钉住）。
export const sessionHeaderStrings = {
  newSession: "新任务",
  rename: "重命名…",
  renameAria: "重命名任务",
  terminal: "打开终端",
  files: "打开文件",
  changes: "打开改动",
  tools: "任务工具",
  details: "任务详情",
  outline: "大纲",
  collapseSidebar: "折叠侧栏",
  expandSidebar: "展开侧栏",
  workspaceAria: "{workspace}：{label}",
  renameHint: "{title} · 点按或按 F2 重命名",
  outlineAria: "对话目录",
  outlineTitle: "对话目录（跳到任意一轮）",
  workbenchTools: "工作台工具",
  toolsShort: "工具",
  changesAria: "查看本任务改动（{count} 个文件）",
  changesTitle: "查看本任务改动（{key}）",
  changesMenu: "查看本任务改动（{count} 个文件）",
  changesShort: "改动",
  inspectorShow: "显示右侧面板",
  inspectorHide: "收起右侧面板",
  pluginsAria: "插件侧栏",
  pluginsShow: "已加载插件",
  pluginsHide: "收起已加载插件",
  focusEnter: "进入专注模式",
  focusExit: "退出专注模式",
} as const;
