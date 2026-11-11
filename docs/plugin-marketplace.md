# 插件市场目录与发布

Cairn 的插件市场把「目录」「插件包」「运行时安装」分成三个可核对的面：

- 目录是 Ed25519 签名的 JSON envelope，schema 与验证在 [`src/agent/plugins/marketplace.ts`](../src/agent/plugins/marketplace.ts)；
- 插件包是单一根目录的 `.tgz`，能力清单由 `inspectPluginDirectory()` 从真实文件生成；
- 安装作业仍走 [`src/main/plugin-install-jobs.ts`](../src/main/plugin-install-jobs.ts) 的审查、指纹、发布与回滚，不因来源不同开旁路。

## 随包目录

`assets/plugin-marketplace/` 是签名的离线快照：

| 文件 | 作用 |
|---|---|
| `catalog-source.json` | 维护者维护的源定义（插件目录、作者、货架、URL、最低版本） |
| `packages/*.tgz` | 可复现打包的第一方插件 |
| `catalog.json` | 已签名的目录 envelope |
| `public-key.json` | 与 envelope `keyId` 对应的 Ed25519 公钥 |
| `bundle.json` | 已签名条目到随包 `.tgz` 的路径映射 |

桌面端在没有配置在线目录时读取这份快照，并显示「随包目录」。它不是实时在线目录，也不带评分、下载量或兼容性声明。离线插件安装从包内资源取包，仍校验大小、SHA-256、tar 根目录、能力清单和内容指纹；renderer 不接触包路径。

## 在线目录（维护者）

生产目录可以由两个环境变量覆盖随包快照，两者必须同时给出：

```bash
export CAIRN_PLUGIN_MARKETPLACE_URL="https://catalog.example.com/marketplace.json"
export CAIRN_PLUGIN_MARKETPLACE_KEYS_JSON='[{"id":"release-2026","pem":"-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----\n"}]'
```

`CAIRN_PLUGIN_MARKETPLACE_URL` 必须是 HTTPS。`CAIRN_PLUGIN_MARKETPLACE_KEYS_JSON` 是公钥数组；目录 envelope 的 `keyId` 必须命中其中一把。显式配置有误时会显示不可用，**不会**悄悄退回随包目录，以免把配置错误伪装成正常服务。

在线目录的 `packageUrl` 必须是 HTTPS、默认端口，且主机名在签名目录的 `packageHosts` 白名单内。下载器另做公共地址解析、禁止重定向、大小上限与 SHA-256 核对。

## 生成与校验

私钥不入库，只从 `CAIRN_PLUGIN_MARKETPLACE_PRIVATE_KEY` 或 `--key-file` 读取：

```bash
openssl genpkey -algorithm ED25519 -out /secure/cairn-marketplace.pem
chmod 600 /secure/cairn-marketplace.pem
pnpm plugin-marketplace:build -- --key-file /secure/cairn-marketplace.pem
```

```bash
pnpm plugin-marketplace:verify
```

`--build` 会重新打包 `catalog-source.json` 指定的插件，扫描能力，计算哈希并签名，然后立即校验输出。`--check`（`pnpm plugin-marketplace:verify`）只读不写，核对签名、源定义、包哈希、货架、能力、bundle revision 与路径映射；产物不一致会非零退出。发布时把 `catalog.json` 与 `packages/*.tgz` 放到签名目录声明的 HTTPS 地址，公钥通过环境变量或发布配置分发。

## 密钥轮换

1. 生成新 Ed25519 密钥对，更新 `catalog-source.json` 的 `keyId` 和 `revision`；
2. 用新私钥重新构建并入库 `catalog.json`、`public-key.json`、包与 bundle；
3. 在线配置的公钥数组先同时包含新旧两把，待旧客户端过期后再移除旧 key；
4. 已过期或被篡改的目录显示独立状态，不会折叠成「市场为空」。

## 用户可见状态

桌面端区分 live、verified cache、stale cache、corrupt cache、unavailable、随包目录与有效空目录。只有目录状态为 ready 且未过期时才允许目录安装；更新按安装记录的来源绑定，Git 与本地目录不会被同名的官方条目替换。安装/更新/启停/卸载在会话运行中 fail-closed，提交前仍要求用户审核来源、能力、权限与风险。
