# Cairn macOS 安装说明

Cairn 的 macOS 安装包是本地 ad-hoc 签名、未经 Apple Developer ID 签名或公证的 DMG。只安装来自官方 Release、且你确认来源的安装包。

## 系统要求

- macOS 13 或更高，Apple Silicon（arm64）。
- 运行应用**不需要**安装 Node、pnpm、Xcode 或任何开发环境：便携运行时与终端助手随应用附带。

## 安装

1. 打开 `Cairn.dmg`，将 `Cairn.app` 拖入「应用程序」。如果收到 ZIP，先解压，再将其中的 `Cairn.app` 拖入「应用程序」。
2. 首次打开被 macOS 拦截时，到「系统设置 → 隐私与安全性」找到 Cairn，选择「仍要打开」。[Apple 官方说明](https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unknown-developer-mh40616/mac)
3. 如果确认包来源后仍遇到隔离拦截，在终端执行下面这一条，再从 Finder 打开 Cairn：

```sh
xattr -dr com.apple.quarantine /Applications/Cairn.app
```

此命令仅移除指定 Cairn.app 的下载隔离属性，不关闭系统 Gatekeeper。若安装位置不同，替换为实际的 Cairn.app 路径；不要对整个「应用程序」、Downloads 或系统目录执行。

## 首次启动

首次打开会出现三步向导：

1. 欢迎页说明你的数据只保存在这台 Mac 上。
2. 粘贴 DeepSeek API Key，Cairn 会把它存进系统钥匙串并测试连接。默认模型是 `deepseek-flash`，之后可在输入框旁切换到 `deepseek-v4-pro`。
3. 选择默认权限档：推荐「需要审批」（写文件和跑命令前先询问），也可以选「只读」或「智能审批」。

API Key 保存在这台 Mac 的系统安全存储中，安装包不附带发行方密钥；更换 ad-hoc 构建后系统可能再次询问钥匙串访问权限。

## 首次任务

直接描述一个小任务即可开始，不必先选文件夹。作品会保存在这台 Mac 的 `~/CairnProjects`。做完后可以直接查看成品，并用「拿走作品」导出。若要打开已有项目，用首页的「打开已有项目」。检查改动与验证结果后，再决定保留或还原。

需要分享工作流或产物时，使用账户菜单「分享…」先查看范围预览；导出与导入都会剥离 API key/密钥、本地路径和未授权会话日志。访问令牌保存在本机 `share-grants.json`（仅存哈希），可随时撤销。

## 升级与问题反馈

退出 Cairn 后用新版 `Cairn.app` 替换旧应用；不要同时运行两版。应用数据与项目中的 `.agent` 记录不随替换应用删除；API Key 不通过复制应用迁移。

遇到问题，在「设置 → 关于与更新」记录版本及构建来源，复制诊断报告或导出诊断包，再按 [`SUPPORT.md`](../SUPPORT.md) 提交 GitHub Issue（附复现步骤，不要附带 API Key）。

若更新清单带 `sha256`，暂存前会校验归档哈希；迁移失败会自动回滚到迁移前快照。`sourceDirty: true` 表示构建含未提交修改，`sourceCommit` 只标记基线，不能读作该提交已包含全部修改。
