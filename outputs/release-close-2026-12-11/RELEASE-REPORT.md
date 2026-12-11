# Cairn 0.2.1 发布收口报告（2026-12-11）

发布线：本地专有线直接打包（业主裁决：先打包，合并另议） · 版本：0.2.1 补丁版
发布提交：`9d2d6514`（tag `v0.2.1`） · 产物：`apps/desktop/release-0.2.1-pkg5/`

## 产物

| 文件 | 说明 |
|---|---|
| `Cairn.dmg` | 810,728,960 B · sha256 `e9ed6f9c…d0fd8`（`shasum -c` 实验通过） |
| `release.json` | version 0.2.1 · electron 44.9.1 · ad-hoc · notarized:false · sourceCommit `9d2d6514` · sourceDirty:true（如实标记：发布目录未跟踪所致，已跟踪文件干净） |
| `SHA256SUMS` | DMG + release.json 双行，复核 OK |
| `build-info.json` | packagedSmoke: passed · signature: ad-hoc |
| `安装说明.md` | 随 DMG |

发布目录总计 2.1G（Cairn.app 1.3G + DMG 773M）。被 `.gitignore` 排除，不进仓库——需要分发时整目录拷出。

## 本轮实测读数（顺序独占，每行可复现）

| 门 | 读数 |
|---|---|
| typecheck | exit=0，0 报错（多次） |
| 便宜门六道 | 6/6 绿（gate/docs/memory/hygiene/needles/evidence） |
| 核心全量 `test:capped` | 767 文件 / 8967 条全过 |
| 桌面全量 `verify` | 无新增失败（基线 3612：3610 过 + 2 历史跳过） |
| 深门四道 | 4/4 绿 |
| 认证面剩余 20 道 | 20/20 绿 |
| 干净树 `head-cert-check`（@41a5a7c） | 27/27 绿 · 8967 全过 · exit=0 |
| `mutate-verify` 全量（1754 条） | **3 条存活** → 本轮修复（见下） |
| 打包 `package.mjs` | 5 趟：ws 缺失 → 双 deploy 非空 → 签名拒 → smoke 假红 → **PASS + 安装冒烟 PASS** |

未证项：gate-check 1、plugins-check 1、autonomy/compaction/provider/gym 各 1（连网/凭据限制，不等于通过，已登记不冒充）。

## 变异存活修复（3 条实测存活，逐条定位后修）

1. **mem-weight-ascii-count**：RECALL 份额帽同形 reducer 先出现，针脚实际改的是
   `recallWeightNow` 而非 `weightOf`。用 `sections` 前缀重指回 weightOf；
   新增 `mem-recall-weight-ascii-count` 守份额帽那一份。
2. **loop-repeat-nudge-defaults-on**：针脚命中串行读分支。带 `detectStuck`
   上下文重指回重复提示分支；新增 `loop-serial-read-nudge-defaults-on`
   +「缺省不开串行读」判卷。
3. **desktop-steer-route-ignores-forcequeue**：2026-12-07 路由改版后
   `forceQueue` 分支仅在 `forceSteer` 同给时可观察。expectFail 重指到
   双意图同给用例（判卷新增该用例）。

附带抓到一条**真空判卷**：RECALL 份额用例夹具同形词条零召回（df=6 全停用），
三条断言全真空过。改 df=1 独有词夹具 + 防真空断言（召回 ≥2）。被测代码一字未动。

修复后隔离复跑 5 条全杀（selector 10 拍坏拍 0）。针脚表 1754 → 1756，阻断 0。

## 打包链修复（4 笔）

| 笔 | 内容 |
|---|---|
| `d45f6074` | 发布树纳入桌面运行时依赖：部署追加 `cairn-desktop deploy`；`makeRuntimePackage` 合并根+桌面依赖（`ws` 等） |
| `a86d2746` | 双 deploy 顺序：先收起骨架再装桌面部署树（避 `ERR_PNPM_DEPLOY_DIR_NOT_EMPTY`） |
| `9376f7c7` | 签名前 `xattr -cr`：pnpm 克隆带 quarantine 致 codesign "detritus" 拒签 |
| `9d2d6514` | smoke ModelPicker 断言认未选模型合法态（阶段 3.6 文案改版后遗留） |

## 合并问题（另议，本轮只立账）

本地线与 `origin/main`（AGPL 公开线）自 `2e6ccd28`（10-28）分叉互不包含：
本地领先 972、落后 26；LICENSE 语义冲突（专有 vs AGPL）+ 1595 文件双改。
详见同目录 `merge-plan.md`。本轮按业主裁决两条线并存：先发本地内测包，合并另起一轮。

## 遗留（不阻塞本版，须知）

- vendored `#d97757` 陶土色仍在 `browser-host.ts` 一处硬编码；对外分发/开源前须替换或授权（见发布整改账）。
- 未公证（ad-hoc 签名）：首次打开需右键打开或 `xattr -dr`，`安装说明.md` 已写。
- `sourceDirty:true`：发布目录未跟踪所致，已跟踪文件自 `9d2d6514` 干净；若要清单显示 false，需在干净树外打包（独立 worktree），本轮未做。
- 未推送：本线 972+ 笔未推远端（无 upstream）；推送与否等业主指示。
