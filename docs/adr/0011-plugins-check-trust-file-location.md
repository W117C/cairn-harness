# ADR 0011：判卷夹具的信任表必须位于 workspace 之外

- 状态：**已接受（本轮实现）**——2026-11-15
- 日期：2026-11-15
- 决策者：仓库所有者（「给 plugins-check 那 8 处自撞单独出裁决修掉」）
- 取代：无（不推翻 `assertTrustFileOutsideWorkspace`；本 ADR 只裁决判卷夹具怎么摆）
- 关联：`src/agent/plugins/index.ts`（`assertTrustFileOutsideWorkspace`）、`scripts/plugins-check.ts`、
  `scripts/gate-manifest.ts`（`PUBLIC_GATES` 的 `plugins-check`）

## 一、问题

`src/agent/plugins/index.ts` 于 2026-11-13 新增安全闸：显式配置的 `trustFile`
解析后若落在 `workspace` 内，fail loud 拒载。理由写在代码注释里：**项目可改写自己的
信任表 = 项目给自己签发信任**（钩子 / MCP / verify 三门共用这一份表）；静默回退
正是本仓「视图说成功、事实没发生」那一族病灶。

而 `scripts/plugins-check.ts` 从更早的版本起就把 8 处 `trustFile` 放在判卷自己
`mkdtemp` 的临时 workspace 内（`join(scratch, "trust-a.json")`、`join(wsB.ws, "trust.json")`
等）。于是 `pnpm plugins-check` 在 A 段第一格就抛「信任表文件不能位于项目控制目录内」，
整道门红；`pnpm verify` 因此稳定 30/31。这是**判卷夹具与新增安全闸自撞**，
不是产品代码回归，也不是 fixture 被污染。

## 二、裁决

**判卷夹具的临时目录，在信任表这件事上按「项目控制目录」处理，不给它开豁免。**

具体地：

1. **不改安全闸**。不给 `assertTrustFileOutsideWorkspace` 加「tmpdir 豁免」、
   不加「判卷模式」开关、不把拒载降级成警告。纯路径判据必须保持「workspace 内一律拒」，
   任何按调用方身份分叉的口子都会让真实项目有机会冒充判卷。
2. **改判卷夹具，让它遵守生产形状**：每个场景的 `trustFile` 放到 `workspace` **之外**
   的独立主机临时目录（`mkdtemp(join(tmpdir(), "m2e-check-trust-…"))`），
   `workspace` / `pluginDataRoot` 保持原样。`run()` helper 的 `M2E_TRUST_FILE`
   也改为接受该外部路径。
3. 判卷因此**更真实**：它现在覆盖的正是生产部署里「信任表在 app data（主机控制）、
   工作区在别处」这一条。A 段额外补一格反向断言：把 `trustFile` 故意放回
   workspace 内 ⇒ 必须 fail loud 拒载（安全闸本身有判卷证人）。
4. 临时目录在 `main()` 收尾统一清理；不落工作区、不改 fixtures。

### 为什么不是另两种做法

- **把 8 处 `workspace` 换成别的路径**：那会改判卷测量的对象（插件发现、
  hook 执行、MCP 连接都按 workspace 定位），等于把整道门挪走，不是修夹具。
- **给 tmpdir 加豁免**：安全闸从「路径判据」退化成「调用方自报身份」，
  而「判卷模式」这种标记在工作区里可以伪造。本仓已有的 fail-closed 纪律不允许。

## 三、验证

- `pnpm plugins-check` 全段（A–F 与暗卷）通过；
- `pnpm verify` 的 31 道公开门全绿（不再被这道自撞拖红）；
- 新增的反向断言钉住「workspace 内的 trustFile 仍被拒载」；
- 其余门与全量核心套件不受影响（本 ADR 只动 `scripts/plugins-check.ts` 一个文件）。

## 四、与同批另外两件的关系

同一轮还落地了 LSP 长驻 client 的 `AbortSignal` 取消与 MCP 跨进程返回体的
`truncation`（见 CHANGELOG 与 ADR 0010 后续）。三件互不依赖，
但共用「只加可选字段、不改既有输出字节、不削弱 fail-closed」这一条纪律。
