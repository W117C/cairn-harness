# 模块包（SEMA bundle）作者指南

模块包是 Cairn 的动态扩展面：把一段可执行代码装成一个工具，让模型能调用它。
设计裁决见 [ADR 0010](adr/0010-dynamic-runtime-face.md)。

## 最小可用的工具包

目录结构：

```
tool.demo-echo/
  manifest.json
  index.js
```

`manifest.json`：

```json
{
  "id": "tool.demo-echo",
  "version": "0.1.0",
  "kind": "tool",
  "entry": "index.js",
  "deps": [],
  "permissions": ["shell.exec"],
  "gates": ["typecheck", "tools-check"],
  "title": "Echo 工具",
  "description": "把输入原样回显，用来验证安装链路"
}
```

`index.js`：

```js
#!/usr/bin/env node
let input = "";
process.stdin.on("data", (c) => { input += c; });
process.stdin.on("end", () => {
  const payload = JSON.parse(input);
  process.stdout.write(JSON.stringify({ ok: true, output: "echo: " + JSON.stringify(payload.args) }) + "\n");
});
```

## 协议

- **stdin**：一行 JSON `{ tool, args, workspace }`
  - `tool`：模型可见名（`bundle_<id 去 tool. 前缀>`）
  - `args`：模型给的参数对象（包自己定义形状）
  - `workspace`：当前工作区绝对路径
- **stdout**：一行 JSON `{ ok, output }`
  - `ok`：布尔，表示这次调用成功还是失败
  - `output`：字符串，交给模型的回执（超 32k 截断并明说）
- **stderr**：诊断信息；协议违约时会连同原始输出一起交给模型
- **退出码**：非零不影响 `ok` 判定，但会记进 `tool_result.exitCode`

## 权限

| 权限词 | 含义 | 不声明会怎样 |
| --- | --- | --- |
| `shell.exec` | 允许执行本机代码 | **拒载**：包不进工具面 |
| `net.fetch` / `net.*` | 允许子进程出网 | 缺省断网（沙箱层拒绝） |
| `fs.write` / `fs.*` | 允许写工作区 | 工作区也按只读跑；**包自己的安装目录无论是否声明都永远只读** |

高危命名空间（`shell` / `net` / `fs`）在**安装**时要求人工确认（`approvedBy`）。
安装期批过的权限词会在**执行期**落到沙箱 profile 上：`fs.write` 不是说明文字，缺它写工作区会被 OS 拒绝。

## 执行环境

- 在**独立子进程**里跑，不在宿主进程内 `import()`——第三方代码拿不到宿主的密钥、事件流、文件句柄。
- macOS 上走 Seatbelt 沙箱（与 `run_shell` 同一条路径）；沙箱不可用时拒绝执行，不降级成裸跑。
- 环境变量按 `sanitizedEnv()` 白名单裁剪；凭据类变量一律剥离。
- 超时 120 秒；输出上限 32KB（按 UTF-8 字节计，截断不会切半个汉字）。

## 模型可见面

- 工具名：`bundle_<id 去前缀，非字母数字转下划线>`，例如 `tool.demo-echo` → `bundle_demo_echo`。
- 描述：说明它是模块包、运行在子进程 + 沙箱里，并给出包名。
- 参数 schema：`{ type: "object", properties: {}, additionalProperties: true }`——包自己定义参数，
  模型按描述传。

## 权限门

模块包工具与内建工具走**同一套四档权限**：

- 未登记工具名 ⇒ 按写处理并逐次审批（交互出卡；无人值守 fail-closed）；
- 安全模式 `gate` ⇒ 每次调用强制审批；
- 审批结果与 `gate` 留痕落进 `tool_result`，可回放。

## 生命周期

1. `submitProposal`：把包写进 `modules/staging/<id>/<version>/`，账本定格门清单与权限面；
2. 过门：`GateRunner` 跑 manifest 声明的门，全绿才可激活；
3. `installStaged`：裁决授权面 → 查账 → 搬进 `modules/installed/` → 切激活指针；
4. 下一次 run 起点：`loadExecutableBundleTools()` 把已激活且权限足够的包装进工具面；
5. run 收束：逐名摘除，零残留。

每次 run 起点还会把「真正进了模型面的模块包」连同安装目录的内容指纹写进运行时面
（`session_meta_update.runtimeFace.bundles` / `bundleFace`）：包内容换了、工具名没变，回放对比也会点名。
内容快照不完整（软链/超帽/读不到）记成 `unrecorded`，不冒充完整绑定。

桌面「设置 → 进化 → 模块包」显示同一本账的只读快照：每包的生效/回滚/待生效版本、权限、闸门
与 tool 包的 `shell.exec` 资格。「没有 modules/」「账本为空」「账本读不动」分开呈现，
读面出错不会被伪装成空列表。

该区唯一的写动作是**人工回滚**（`evolveRollbackModule`）：有 previous 位的包多一枚「回滚到 x」，
点开是确认卡（点名包、from → to、后果），确认后才调 `Installer.rollbackInstalled` 对换
active/previous 指针。三件防呆与装载面同源：目标版本必须仍在盘上（缺失拒绝，不把指针切向不存在的文件）、
`expectedPrevious` 与账本现读不一致就拒绝（期间被别人装过/回滚过，不覆盖别人的选择）、
账本读不动就抛而不降级代写。账面上的 actor 是 `desktop-human`，与 canary 的自动回退分开记。
安装与装载仍不在这个面上。

## 安装入口（CLI）

桌面不提供安装按钮：跑门要起子进程、执行 `package.json` 里的验收命令，这属于 TCB，不属于渲染层。
安装走 `scripts/evolve-install.ts`，默认只做安全的前两步：

```bash
# 只注册 + 跑门 + 落账（dry-run，不安装）
node --import tsx scripts/evolve-install.ts content-pack.demo@0.1.0 --workspace <ws>
# 人确认门全绿之后，带上审批者才安装并激活
node --import tsx scripts/evolve-install.ts content-pack.demo@0.1.0 --workspace <ws> --approve owner
# 看账上每个版本与每道门的结论
node --import tsx scripts/evolve-install.ts list --workspace <ws>
```

拒绝原因原样上屏：门红（点名哪道门与失败尾巴）、未授权（`modules/grants.json` 没覆盖）、
高危权限缺人工确认、自审批（`approvedBy` = CLI 自己的 actor `evolve-install-cli`）、
安装位已存在（版本不可变，重装请 bump version）。

## 哪些 kind 真的会生效

运行面只收 `tool` 与 `content-pack`：

- `tool`：装进工具面，模型可调用（前提是过权限门）；
- `content-pack`：提示词正文拼进系统提示词（由 `activation-host.ts` 消费）。

`desktop-panel` 能过安装管线、能进 `modules/installed/`，但**桌面渲染层目前没有加载它的入口**
——本版没有任何代码读 `LoadedDesktopPanel`。装载面因此**如实拒绝**它，原因逐字点名「还没有
加载它的入口」；桌面「模块包」区把它显示成「已装 · 不会生效」而不是绿色「已生效」。
要让它真的生效，先接上渲染层消费者，再把 `LOADABLE_KINDS` 加回来。
`service` / `plugin` 不进运行面。

## 调试

- 包没进工具面：看 stderr 的 `[bundles]` 行——拒载项会逐条点名原因。
- 协议违约：`tool_result.output` 会带上原始 stdout 与 stderr。
- 账本读不动：`[bundles] 账本读不动` 明确区分「没有包」与「账读不了」。
