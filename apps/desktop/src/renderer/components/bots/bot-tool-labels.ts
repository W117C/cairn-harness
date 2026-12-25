export const BOT_TOOL_CHOICES = [
  { id: "read_file", label: "阅读" },
  { id: "write_file", label: "写文件" },
  { id: "edit_file", label: "改文件" },
  { id: "grep", label: "搜索内容" },
  { id: "glob", label: "找文件" },
  { id: "run_shell", label: "运行命令" },
  { id: "web_fetch", label: "打开网页" },
  { id: "remember", label: "记住偏好" },
  { id: "spawn_agent", label: "分配给同伴" },
  { id: "wait_for_agents", label: "等待同伴" },
  { id: "automation_create", label: "创建定时任务" },
  { id: "automation_list", label: "查看定时任务" },
] as const;

export function botToolLabel(id: string): string {
  return BOT_TOOL_CHOICES.find((tool) => tool.id === id)?.label ?? id;
}
