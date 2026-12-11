// 插件页页面本地文案（2026-12-02 页面骨架迁移）。
// 为什么独立成表：整表 strings.ts 已撞行数帽，且这里只有插件目的地自己用得到；
// 通用词（重试 / 技术详情）仍从 STR 取，不在此重复登记。
export const PLUGINS_STR = {
  /** 安装任务状态：状态条只放一个词，原始错误进 ErrorBanner 的「技术详情」。 */
  job: {
    queued: "等待处理",
    resolving: "正在获取来源",
    verifying: "正在扫描与校验",
    review: "等待确认",
    installing: "正在写入",
    succeeded: "已完成",
    failed: "操作失败",
    cancelled: "已取消",
  },
  /** 页面级错误的 summary 都是人话；原始报错只走 ErrorBanner 的 detail。 */
  installedErrorSummary: "已安装列表读取失败",
  runtimeErrorSummary: "运行时扫描不可用",
  noticeClose: "关闭",
  reopenReview: "继续审查",
} as const;
