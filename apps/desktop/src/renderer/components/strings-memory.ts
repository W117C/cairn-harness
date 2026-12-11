// 记忆页页面本地文案（2026-12-02 页面骨架迁移）。
// 为什么独立成表：整表 strings.ts 已撞行数帽，且这里只有记忆页自己用得到的句子；
// 通用词（关闭 / 重试 / 技术详情）仍从 STR 取，不在此重复登记。
export const MEMORY_STR = {
  /** 空状态：一句话说清「现在为什么是空的」。标题 + 解释 + 再解释的三段式已按契约下架。 */
  emptyText: "还没有记忆，Cairn 会在对话中记下项目约定和你的偏好",
  /** 小节标题（页面标题已由外层给「记忆」，这里是小节而不是第二枚 h1）。 */
  scopeTitle: "主题",
  /** 小节标题右侧的同层计数——是数据，不是解释标题的第二句话。 */
  scopeProject: "项目层",
  scopeGlobal: "全局层",
  /** 2026-12-04（3C-4）：原「待批引用」看不出是什么。
   *  它是「记忆里引用了外部来源、还没决定采不采纳」的条数
   *  （memory-handlers.ts:45：既不在 approved 也不在 declined）。为 0 时不显示。 */
  scopePending: "条外部引用待你确认",
  sortLabel: "排序",
  sortRecent: "最近更新",
  sortName: "按名称",
  /** 导出按钮的提示语（按钮文案本身留在组件里：tests/memory-export 钉着那两个字）。 */
  exportTip: "把所有主题导出为一份 Markdown 文件",
  /** 沉淀开关在设置·高级；按钮文案与提示都只说去处，不复述开关名。 */
  settingsAction: "记忆设置…",
  settingsTip: "自动沉淀、跨文件波及等开关在设置·高级里",
  noMatch: "没有匹配的主题",
} as const;
