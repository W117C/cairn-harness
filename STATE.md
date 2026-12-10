# Cairn / DSH 当前状态

rev: 13731992e621786abbc7f59555239f00bc80dc8b

桌面工作台按 [ADR 0020](docs/adr/0020-codex-workbench-design.md) 使用本地 Codex 主题，顶栏、任务栏、主列和右栏遵守 [ADR 0021](docs/adr/0021-desktop-skeleton-contract.md)。对话框、选择与提示由 [共享原语](docs/adr/0003-desktop-ui-component-stack.md) 承载。流式文本首段即时显示，后续按帧合并。大改动列表和差异按块显示，可跳到尚未展开的区段。

壁纸保留设置预览、文件选择与安全媒体协议。主窗和弹窗使用实体主题底色。旧 CDS、Claude 对标与早期壁纸探针见 [归档说明](archive/legacy-cds-claude-parity/README.md)。JetBrains Mono 正体与 OFL 许可证随桌面应用提供。

内核支持动态 Flow、发言仲裁和远程后端。搜索设置可诊断本机 SearXNG，ACP/A2A 支持流断连清理与请求去重，团队与 IM 的并发验收见 [进度台账](PROGRESS.md)。架构入口见 [代码索引](docs/CODE-WIKI.md)。

## 验证入口

- 当前构建的 [工作台读数](apps/desktop/outputs/workbench-contract/checks.json) 与 [壁纸读数](apps/desktop/outputs/wallpaper-contract/checks.json) 均由桌面套件复核。重采其他交互读数时使用 [证据台账](apps/desktop/tests/helpers/renderer-evidence.ts)。
- 桌面全量用 `CAIRN_UI_ELECTRON=1 VITEST_MAX_WORKERS=2 pnpm --dir apps/desktop verify`，同时运行 Electron 焦点用例。旧版隐私遮罩原图缺失的复核保留为历史跳过。
- `pnpm facts` 给出实测统计，`pnpm gates` 执行当前门清单，`npx tsx scripts/verify-all.ts` 生成带提交号的汇总。`pnpm head-cert-check` 与 `pnpm mutate-verify` 在隔离检出中验证提交。联网断言需要配置真实 GLM 凭据，结果以门禁输出的未证清单为准。
