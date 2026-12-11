// core 域的变异配置条目（2026-10-17 从 scripts/mutate-verify.mjs 按域拆出，见 PROGRESS 第 501 页）。
// 每条 = 一处语义突变 + 期望被它杀死的具体用例标题。追加条目时放进对应域的文件；
// **组间顺序不影响任何判据**（每条独立），同一文件内保持原顺序以便 diff。
export const MUTATIONS = [
  {
    id: "cascade-fail-closed",
    src: "src/routing/cascade.ts",
    test: "tests/cascade.test.ts",
    desc: "去掉 fail-closed：无客观判据时也升级（放行）",
    apply: (s) => s.replace("if (!opts.hasJudge)", "if (false)"),
    expectFail: "失败但无客观判据 → fail-closed 不升级、不猜",
  },
  {
    id: "cascade-max-rungs",
    src: "src/routing/cascade.ts",
    test: "tests/cascade.test.ts",
    desc: "去掉 maxRungs 上限检查（允许无限爬升）",
    apply: (s) => s.replace("if (upgrades >= maxRungs)", "if (false)"),
    expectFail: "达到 maxRungs 上限不再爬升（防无限升级）",
  },
  {
    id: "frozen-s3-9",
    src: "src/frozen.ts",
    test: "tests/frozen-drift.test.ts",
    desc: "S3-9 原 bug 复活：表里的条目不做存在性 stat ⇒ 判卷文件消失报不出来。针脚随实现搬家（普查实测：旧针脚打在 `extraFiles` 那一次 stat 上，而 `inTableNotOnDisk` 现在由下面那条**逐条 stat 循环**独立算 ⇒ 改前者已与结论等价＝空操作）。" +
      "变异方向要钉「一律不报」不是「一律报」：期望那条用例的子树里表内**唯一**条目就是缺失文件，全报＝蒙对（实测 `if (true)` 红在别的用例上）。",
    apply: (s) => s.replace(
      "    if (!(await stat(join(root, rel)).then(() => true, () => false))) missing.push(rel);",
      "    if (false) missing.push(rel);",
    ),
    expectFail: "S3-9 回归：gym/index.json 不存在时不算入盘上集合（不掩盖判卷文件消失）",
  },
  {
    // 5ed68bf 把这份实现收进 src/atomic-write.ts（原判据与三条锚点都在 secrets.ts 上，
    // 实现搬走后针脚必然失配——规则一条没少：落定靠 rename、不许裸直写、失败清 tmp）。
    id: "atomic-rename-dropped",
    src: "src/atomic-write.ts",
    test: "tests/secrets.test.ts",
    desc: "去掉 rename：tmp 写完不落定（崩溃即丢密文）",
    apply: (s) => s.replace("    await rename(tmp, path);\n", ""),
    expectFail: "原子写：经 tmp→rename 落盘，成功后无 .tmp 残留",
  },
  {
    id: "atomic-direct-write-no-tmp",
    src: "src/atomic-write.ts",
    test: "tests/secrets.test.ts",
    desc: "tmp+rename 退回裸 writeFile（写中途崩溃截断密文存储）",
    apply: (s) => s.replace("  const tmp = tmpPathFor(path);\n", "  const tmp = path;\n"),
    expectFail: "原子写：经 tmp→rename 落盘，成功后无 .tmp 残留",
  },
  {
    id: "atomic-tmp-follows-preseeded-symlink",
    src: "src/atomic-write.ts",
    test: "tests/atomic-write.test.ts",
    desc: "临时文件丢掉排他/不跟随标志 ⇒ 预先占位的软链把原子写变成任意目标覆写",
    apply: (s) => s.replace(
      "constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0)",
      "constants.O_WRONLY | constants.O_CREAT",
    ),
    expectFail: "临时名被预占为软链时 fail closed，不写穿到链接目标",
  },
  // ---- 方案门（tests/plan-gate.test.ts 此前零锚点：判据最重的一支权限门，全靠断言自己守自己）----
  {
    id: "plan-gate-unapproved-proposal-stops-blocking",
    src: "src/permissions/plan-state.ts",
    test: "tests/plan-gate.test.ts",
    desc: "判据只看用户武装的 required、不看「已提交未批准」⇒ 先批后写形同虚设（模型不提交就一路写到底）",
    apply: (s) => s.replace("  return (state.required || state.proposed) && !state.approved;", "  return state.required && !state.approved;"),
    expectFail: "①未批准：write_file/run_shell 一律 deny（连 auto 档也拦）；只读与门工具不拦",
  },
  {
    id: "plan-gate-deny-not-applied-in-check-permission",
    src: "src/permissions/index.ts",
    test: "tests/plan-gate.test.ts",
    desc: "判据算得出「该拦」却没人用它 ⇒ 唯一有强制力的门只剩一句话，auto 档照样落盘",
    apply: (s) => s.replace('  if (mode !== "full-access" && planBlocks()) return "deny";', ""),
    expectFail: "①未批准：write_file/run_shell 一律 deny（连 auto 档也拦）；只读与门工具不拦",
  },
  {
    id: "plan-gate-deny-reason-covers-readonly-tools",
    src: "src/permissions/index.ts",
    test: "tests/plan-gate.test.ts",
    desc: "拒绝原因不再按副作用工具判 ⇒ 只读工具也带一句「方案门」，读数开始说谎（该句是给人决定要不要放行看的）",
    apply: (s) => s.replace("  if (isSideEffectTool(tool) && planBlocks()) return \"方案门", "  if (planBlocks()) return \"方案门"),
    expectFail: "①未批准：write_file/run_shell 一律 deny（连 auto 档也拦）；只读与门工具不拦",
  },
  {
    id: "plan-run-scope-isolation-dropped",
    src: "src/permissions/plan-state.ts",
    test: "tests/plan-gate.test.ts",
    desc: "run 级 plan 作用域退回直接执行 ⇒ A 会话的未批准 plan 拦死 B run 的写、A 的批准解锁 B（并发串味）",
    apply: (s) => s.replace("  return planScopeALS.run({ state: { required, proposed: false, approved: false } }, fn);", "  return fn();"),
    expectFail: "run 内 propose → 批准 → run 态解锁且模块态不动；run 外模块态行为不变",
  },
  // ---- 出网停滞守卫（tests/net.test.ts 零锚点：能力 4「不卡死」与能力 5「收得到错误」的底座）----
  {
    id: "stall-guard-dispose-leaves-timer",
    src: "src/net.ts",
    test: "tests/net.test.ts",
    desc: "dispose 不再清看门狗 ⇒ 收束后定时器还在跑，一次已结束的调用仍能把后续同一 signal 判停滞（泄漏面）",
    apply: (s) => s.replace("    dispose(): void {", "    dispose(): void { return;"),
    expectFail: "dispose 后不再 abort（收束必须清掉看门狗，否则定时器泄漏）",
  },
  {
    id: "stall-guard-cannot-be-disabled",
    src: "src/net.ts",
    test: "tests/net.test.ts",
    desc: "windowMs<=0 仍上表 ⇒ 「显式关掉守卫」这条路变成「立刻判停滞」，测试与关开关两条用途一起坏",
    apply: (s) => s.replace("    if (!enabled) return;", "    if (false) return;"),
    expectFail: "windowMs <= 0 → 显式关闭守卫（测试/关闭开关用）",
  },
  {
    id: "stall-abort-reason-swallowed",
    src: "src/net.ts",
    test: "tests/net.test.ts",
    desc: "abort 不带原因 ⇒ 上层只拿到通用 AbortError，「对端挂起」与「用户取消」再也分不开",
    apply: (s) => s.replace("      controller.abort(new Error(`${label} 停滞超时：${String(windowMs)}ms 内无任何数据（对端挂起或网络黑洞）`));", "      controller.abort();"),
    expectFail: "静默到点 → signal 被 abort，且 reason 可读（fail-visible，不吞成通用 abort）",
  },
  {
    id: "stall-signal-never-reaches-fetch",
    src: "src/providers/retry.ts",
    test: "tests/net.test.ts",
    desc: "看门狗建了却不递给 fetch（两支都撤）⇒ 真 socket 上永久挂起，正是根因 4 原样复发",
    apply: (s) => s.replace("AbortSignal.any([guard.signal, o.callerSignal]) : guard.signal;", "AbortSignal.any([o.callerSignal]) : o.callerSignal;"),
    expectFail: "建连后对端不响应：fetch 被 abort（Anthropic 适配器）",
  },
  {
    id: "with-timeout-zero-window-rejects",
    src: "src/net.ts",
    test: "tests/net.test.ts",
    desc: "ms<=0 不再当「关闭超时」⇒ 一次性请求（MCP connect/listTools）直通变秒拒",
    apply: (s) => s.replace("  if (!Number.isFinite(ms) || ms <= 0) return p;", "  if (!Number.isFinite(ms)) return p;"),
    expectFail: "ms <= 0 → 关闭超时（直通）",
  },
  {
    id: "autonomy-allow-critical",
    src: "src/permissions/autonomy.ts",
    test: "tests/autonomy.test.ts",
    desc: "allow 规则可豁免 critical（任何档位强制审批被绕过）",
    apply: (s) => s.replace("    if (risk === \"critical\") {", "    if (false) {"),
    expectFail: "allow 规则也批不掉 critical（任何档位强制审批）",
  },
  {
    id: "autonomy-readonly-strip",
    src: "src/permissions/autonomy.ts",
    test: "tests/autonomy.test.ts",
    desc: "只读档不摘除写向工具（只读边界破裂，worker 可写）",
    apply: (s) => s.replace("if (mode === \"read-only\") {", "if (false) {"),
    expectFail: "read-only 档工具表不含 write_file/run_shell；其余档完整",
  },
  {
    id: "autonomy-breaker",
    src: "src/permissions/autonomy.ts",
    test: "tests/autonomy.test.ts",
    desc: "断路器不触发（连续自动放行无上限，失控自动化）",
    apply: (s) => s.replace("if (s.consecutiveAutoApprovals >= MAX_AUTO_APPROVALS) s.breakerTripped = true;", "if (false) s.breakerTripped = true;"),
    expectFail: "第 51 次降级：50 次 scope 自动放行后，下一次送审且直至会话重开",
  },
  // ---- 「因」这一维（2026-10-22）：层 12 个、出口 17 处，同层几种因结构上分不开
  // ⇒ 只钉层的判据看不见「因错而层对」。下面两条各守一个**今天才有**的因：
  //   ① 取不出补丁目标时本该 fail-closed 拒绝（层不动、把 deny 降成 ask ⇒ 旧判据全绿）
  //   ② 裸 allow 规则（「总是允许该工具」）不带走高风险路径（这一因此前零用例）
  {
    id: "gate-cause-failclosed-downgraded-to-ask",
    src: "src/permissions/autonomy.ts",
    test: "tests/gate-audit.test.ts",
    desc: "判卷面取不出目标时把 fail-closed 拒绝降成「要人批」⇒「读不到目标」被读成「大概是安全的」",
    apply: (s) => s.replace(
      'verdict: "deny",\n        layer: "L0-hard",\n        reason:\n          `判卷面冻结闸没法判',
      'verdict: "ask",\n        layer: "L0-hard",\n        reason:\n          `判卷面冻结闸没法判',
    ),
    expectFail: "判卷面取不出目标：认不出补丁写哪儿 ⇒ fail-closed 拒绝",
  },
  {
    id: "gate-cause-bare-allow-walks-highrisk-path",
    src: "src/permissions/autonomy.ts",
    test: "tests/gate-audit.test.ts",
    desc: "裸 allow 规则（「总是允许该工具」）带走高风险路径 ⇒ 一次普通 write_file 批准把 .env / .git/hooks 一起免批",
    // 2026-11-14 改指：a7a1a03c 给这条守卫加了「静态 high 风险 + web-auto-approve 前缀」两格，
    // 条件从单行变三行；旧针脚是单行前缀，搬走后必然不命中。新针脚只把第一格换成 false。
    apply: (s) => s.replace(
      '    if (risk === "high"\n        && chain.pattern === undefined\n        && !isShellFamily(tool)',
      '    if (false\n        && chain.pattern === undefined\n        && !isShellFamily(tool)',
    ),
    expectFail: "裸 allow 规则不带走高风险路径（非 shell）",
  },
  {
    id: "autonomy-network-once",
    src: "src/permissions/autonomy.ts",
    test: "tests/autonomy.test.ts",
    desc: "网络类命令吃 session scope 放行（出网审计被绕过）",
    apply: (s) => s.replace(
      "!s.breakerTripped && !isNetworkCommandCall(tool, args) && s.sessionScopes.has(key)",
      "!s.breakerTripped && s.sessionScopes.has(key)",
    ),
    expectFail: "网络类命令不吃 scope 放行（强制 once，出网审计）",
  },
  {
    id: "autonomy-critical-denial-limit",
    src: "src/permissions/autonomy.ts",
    test: "tests/autonomy.test.ts",
    desc: "critical 降档提示始终返回（拒 1 次就建议降档，误判用户意图）",
    apply: (s) => s.replace("if (s.consecutiveCriticalDenials < CRITICAL_DENIAL_LIMIT) return null;", "if (false) return null;"),
    expectFail: "critical 连拒 3 次 → 降档提示",
  },
  {
    id: "http-retry-replays-fatal-status",
    src: "src/providers/retry.ts",
    test: "tests/http-retry.test.ts",
    desc: "可重试判定变成「全部状态都重试」（400/401/404 这类请求本身的问题被反复重放，白烧预算与限流额度）",
    apply: (s) => s.replace("return status === 408 || status === 409 || status === 425 || status === 429 || (status >= 500 && status <= 599);", "return true;"),
    expectFail: "400 是请求本身的问题：一次即抛，文案与迁移前逐字一致",
  },
  {
    id: "http-retry-ignores-cancellation",
    src: "src/providers/retry.ts",
    test: "tests/http-retry.test.ts",
    desc: "重试循环不再看调用方取消信号（用户按停止后仍把剩余 attempts 跑满 = 停止键失灵）",
    apply: (s) => s.replace(" || o.callerSignal?.aborted === true", ""),
    expectFail: "调用方取消不是故障：不重试、不吞取消",
  },
  {
    id: "http-retry-drops-retry-after",
    src: "src/providers/retry.ts",
    test: "tests/http-retry.test.ts",
    desc: "忽略 Retry-After 头（对端明确要求等多久我们照打 500ms，限流窗口被二次打满）",
    apply: (s) => s.replace("const headerMs = retryAfterMs(res.headers?.get?.(\"retry-after\") ?? null, Date.now(), capMs);", "const headerMs = null;"),
    expectFail: "429 两次后成功：共 3 次请求、两次重试可查、Retry-After 被遵从",
  },
  {
    id: "session-spawn-visible-side-effect",
    src: "src/permissions/autonomy.ts",
    test: "tests/session-tools.test.ts",
    desc: "spawn_agent 从写向工具集合里摘掉（只读档会话就能派 worker：花真钱 + write 档 worker 会写盘）",
    apply: (s) => s.replace('  "spawn_agent",\n', ""),
    expectFail: "主会话模型可见面含 spawn_agent；只读档随写向工具一并摘除",
  },
  {
    id: "verify-skipped-not-in-env-cause-set",
    src: "src/events/types.ts",
    test: "tests/verify-skipped-third-outcome.test.ts",
    desc: "skipped 不进 ENV_VERIFY_CAUSE_SET ⇒ 下游（额度／证据／返修）仍把它当代码红：烧一次修复额度并注入没有红字的红",
    apply: (s) => s.replace('"pkg-manager", "env-fs", "not-run", "skipped",', '"pkg-manager", "env-fs", "not-run",'),
    expectFail: "被拒那一拍不记 failed、不烧修复额度：执行器一次未叫、attempt 停在 1,1、goal 证据是 absent 不是 failed",
  },
  // ---- 缓存分块进事件流（444fdcd）----
  {
    id: "anthropic-total-excludes-cache-buckets",
    src: "src/providers/anthropic.ts",
    test: "tests/provider-cache-usage.test.ts",
    desc: "总输入退回只报 input_tokens（Anthropic 的该字段**不含**缓存读写量 → 长会话输入少算一个量级，底栏 1.5k 而模型实吃 300k）",
    // 2026-12-11 重指：d16f69d0 把发事件条件收成 input/output 双必填才发，
    // 这里的加总随之从 `(inputTokens ?? 0) + …` 改成非空分支下的必填加总 `inputTokens + …`。
    // 变异意图不变——仍只报 input_tokens 本身（总量排除 cache 分块），分块另列照旧。
    apply: (s) => s.replace("inputTokens: inputTokens + (cacheRead ?? 0) + (cacheWrite ?? 0),", "inputTokens,"),
    expectFail: "input_tokens 不含缓存 ⇒ 事件 inputTokens 补成含缓存总输入，分块另列",
  },
  {
    id: "anthropic-start-cache-frame-ignored",
    src: "src/providers/anthropic.ts",
    test: "tests/provider-cache-usage.test.ts",
    desc: "只认 message_delta 的缓存字段（对端在 message_start 起报、delta 不再回时，整次命中被判成零）",
    apply: (s) => s.replace("          if (event.message?.usage?.cache_read_input_tokens !== undefined) cacheRead = event.message.usage.cache_read_input_tokens;\n          if (event.message?.usage?.cache_creation_input_tokens !== undefined) cacheWrite = event.message.usage.cache_creation_input_tokens;\n", ""),
    expectFail: "缓存量只出现在 message_start（delta 不回缓存字段）时同样要认",
  },
  {
    id: "anthropic-delta-cache-frame-ignored",
    src: "src/providers/anthropic.ts",
    test: "tests/provider-cache-usage.test.ts",
    desc: "不认累计帧 message_delta 里的缓存字段（末帧才是权威累计值，漏读即分块恒缺）",
    apply: (s) => s.replace("          if (event.usage?.cache_read_input_tokens !== undefined) cacheRead = event.usage.cache_read_input_tokens;\n          if (event.usage?.cache_creation_input_tokens !== undefined) cacheWrite = event.usage.cache_creation_input_tokens;\n", ""),
    expectFail: "缓存量只出现在 message_delta（累计帧）时也认，且不跨帧累加",
  },
  {
    id: "openai-cache-read-not-forwarded",
    src: "src/providers/openai.ts",
    test: "tests/provider-cache-usage.test.ts",
    desc: "命中量只进 metering 不进事件（UI/账本/回放/bandit 代价面看不见缓存，A1 开不开没有分母）",
    apply: (s) => s.replace("    ...(read !== null ? { cacheReadInputTokens: read } : {}),\n", ""),
    expectFail: "prompt_tokens_details.cached_tokens 透出为 cacheReadInputTokens（inputTokens 保持含缓存口径）",
  },
  {
    id: "openai-invents-zero-for-write-bucket",
    src: "src/providers/openai.ts",
    test: "tests/provider-cache-usage.test.ts",
    desc: "对端没报写桶时凭空补 0（「缺报」被冒充「写缓存零命中」，meteredCost 的 fail-closed 前提被拆掉）",
    apply: (s) => s.replace("...(write !== null ? { cacheWriteInputTokens: write } : {}),", "cacheWriteInputTokens: write ?? 0,"),
    expectFail: "prompt_tokens_details.cached_tokens 透出为 cacheReadInputTokens（inputTokens 保持含缓存口径）",
  },
  // ---- A1 写侧断点与缓存价（27cadba）----
  {
    id: "anthropic-prompt-cache-default-on",
    src: "src/providers/anthropic.ts",
    test: "tests/prompt-cache-breakpoints.test.ts",
    desc: "断点开关缺省变开（未经用户同意就改写请求体形状：system 从整串变块数组，且每次缓存重写多付 25%）",
    apply: (s) => s.replace("body.system = opts.promptCache === true", "body.system = true"),
    expectFail: "缺省与显式 false ⇒ system 仍是整串、全站零 cache_control（逐字旧行为）",
  },
  {
    id: "anthropic-breakpoint-on-last-system-block",
    src: "src/providers/anthropic.ts",
    test: "tests/prompt-cache-breakpoints.test.ts",
    desc: "断点从首块挪到末块（把逐轮变化的记忆/地图圈进缓存条目 = 每轮重写一段大前缀，比不打点更贵）",
    apply: (s) => s.replace("...(i === 0 ? { cache_control: { type: \"ephemeral\" } } : {})", "...(i === systemParts.length - 1 ? { cache_control: { type: \"ephemeral\" } } : {})"),
    expectFail: "开启 ⇒ 断点只落在静态段：末个 tool + system 首块（易变的记忆/地图留在断点之后）",
  },
  {
    id: "anthropic-breakpoint-on-every-tool",
    src: "src/providers/anthropic.ts",
    test: "tests/prompt-cache-breakpoints.test.ts",
    desc: "每个 tool 都打断点（Anthropic 上限 4 个断点，工具一多直接 400；且重复条目只会多付写价）",
    apply: (s) => s.replace("...(opts.promptCache === true && i === last ? { cache_control: { type: \"ephemeral\" } } : {}),", "...(opts.promptCache === true ? { cache_control: { type: \"ephemeral\" } } : {}),"),
    expectFail: "开启 ⇒ 断点只落在静态段：末个 tool + system 首块（易变的记忆/地图留在断点之后）",
  },
  {
    id: "pricing-cache-null-priced-as-zero",
    src: "src/routing/pricing.ts",
    test: "tests/prompt-cache-breakpoints.test.ts",
    desc: "缓存价未标定当成 0（把「不知道多少钱」冒充「命中免费」，bandit 会为了虚假的省钱信号涌向缓存档）",
    apply: (s) => s.replace("const readRate = p.cacheReadPerMTok ?? p.inputPerMTok;", "const readRate = p.cacheReadPerMTok ?? 0;"),
    expectFail: "未标定档位 ⇒ 带缓存分块与不带的成本逐字同值（上界口径，零回归）",
  },
  {
    id: "pricing-cache-buckets-unclamped",
    src: "src/routing/pricing.ts",
    test: "tests/prompt-cache-breakpoints.test.ts",
    desc: "分块不夹进总输入区间（对端报数不一致时未命中段变负数，成本能被缓存量抵成负的）",
    apply: (s) => s.replace("const read = Math.max(0, Math.min(usage.cacheReadInputTokens ?? 0, usage.inputTokens));", "const read = Math.max(0, usage.cacheReadInputTokens ?? 0);"),
    expectFail: "分块大于总输入（对端报数不一致）⇒ 夹到区间内，不出现负数输入",
  },
  {
    id: "round-marker-marker-ignored",
    src: "src/providers/round-marker.ts",
    test: "tests/gym-script.test.ts",
    desc: "共享切轮函数不再在哨兵处收轮（哨兵被当成模型输出吐给 loop：落进 JSONL 就是一条假事件）",
    apply: (s) => s.replace("    if (isRoundEnd(item)) {", "    if (false) {"),
    expectFail: "中间那个纯文本轮单独成轮",
  },
  {
    id: "pricing-unpriced-audit-always-empty",
    src: "src/routing/pricing.ts",
    test: "tests/prompt-cache-breakpoints.test.ts",
    desc: "占位价审计清单恒空（未标定行被当成实测喂进 bandit 代价项）",
    apply: (s) => s.replace(
      "  return Object.keys(table).filter((id) => table[id].calibrated !== true).sort();\n",
      "  return [];\n",
    ),
    expectFail: "GLM 已标定 ⇒ 不再列入未标定；合成未标定行仍可查",
  },
  {
    id: "pricing-cache-write-bucket-priced-as-zero",
    src: "src/routing/pricing.ts",
    test: "tests/prompt-cache-breakpoints.test.ts",
    desc: "缓存写入段按 0 计（Anthropic 建缓存那一笔实测是输入的 ×1.25，抹成免费 ⇒ 首次请求的成本被系统性低估，路由会被「看起来便宜」的档吸走）",
    apply: (s) => s.replace("const writeRate = p.cacheWritePerMTok ?? p.inputPerMTok;", "const writeRate = p.cacheWritePerMTok ?? 0;"),
    expectFail: "未标定档位 ⇒ 带缓存分块与不带的成本逐字同值（上界口径，零回归）",
  },
  {
    id: "glm-default-name-ignores-env",
    src: "src/providers/glm.ts",
    test: "tests/worker-spent-usd.test.ts",
    desc: "glmDefaultModelName 不读 CAIRN_MODEL ⇒ 与实际拨号名各算一份（本仓点名的「与 X 对齐」只是注释）",
    apply: (s) => s.replace("  return process.env.CAIRN_MODEL ?? GLM_DEFAULT_MODEL;", "  return GLM_DEFAULT_MODEL;"),
    expectFail: "glmDefaultModelName 与 streamGlm 真实拨号用的模型名逐字相等（防第四份 env 副本漂移）",
  },
  // ---- tool_stream 关闭位（第三方中转拒收未知字段）：开关有效性 / 零回归 / 拼错不当关，各一条 ----
  {
    id: "glm-tool-stream-switch-ignored",
    src: "src/providers/glm.ts",
    test: "tests/glm-tool-stream-switch.test.ts",
    desc: "关位被无视、永远发 tool_stream ⇒ 严格代理上 provider:check 与每个 worker spawn 第一跳 400（能力有、路径堵）",
    apply: (s) => s.replace("  return off ? undefined : { tool_stream: true };", "  return { tool_stream: true };"),
    expectFail: "CAIRN_GLM_TOOL_STREAM=0：body 不再带该字段，其余字段逐字不变",
  },
  {
    id: "glm-tool-stream-default-flipped-off",
    src: "src/providers/glm.ts",
    test: "tests/glm-tool-stream-switch.test.ts",
    desc: "缺省翻成「不发」⇒ 官方智谱的工具调用流式静默退化（该开关本意是 opt-out，不是改缺省）",
    apply: (s) => s.replace("  return off ? undefined : { tool_stream: true };", "  return off ? { tool_stream: true } : undefined;"),
    expectFail: "缺省：body 里带 tool_stream:true —— 关掉这断言的变异必须红",
  },
  {
    id: "glm-tool-stream-garbage-turns-it-off",
    src: "src/providers/glm.ts",
    test: "tests/glm-tool-stream-switch.test.ts",
    desc: "任意字符串都当「关」⇒ 把 0 打成 oh/false1 时人以为开关生效、实际还在 400，比直接报错更难查",
    apply: (s) => s.replace("  const off = typeof raw === \"string\" && [\"0\", \"false\", \"off\"].includes(raw.trim().toLowerCase());", "  const off = typeof raw === \"string\";"),
    expectFail: "缺省与垃圾值都照旧开（零回归：官方 GLM 要这个字段）",
  },
  // ---- §11.7.2「MCP 工具」那一行（2026-09-20 补）：注解这条通道的每一跳都要有锚 ----
  //   少任何一跳，这一行都退回原状：MCP 工具体在只读/默认/自主三档全部免批。
  {
    id: "mcp-grade-not-derived-from-name",
    src: "src/permissions/autonomy.ts",
    test: "tests/plugins-mcp.test.ts",
    desc: "MCP 身份不再由工具名派生 ⇒ 调用方漏传注解被读成「这不是 MCP」，洞换个形状原地复现（fail-closed 变成 fail-open）",
    apply: (s) => s.replace("  const grade: McpGrade | undefined = isMcpScopedName(tool) ? (mcp ?? { annotated: false }) : undefined;", "  const grade: McpGrade | undefined = isMcpScopedName(tool) ? mcp : undefined;"),
    expectFail: "§11.7.2 三档矩阵：只读注解放行 / 写注解与无注解逐次 / destructive 连自主档也送审",
  },
  {
    id: "mcp-unannotated-auto-exempted",
    src: "src/permissions/autonomy.ts",
    test: "tests/plugins-mcp.test.ts",
    desc: "自主档不再对无注解工具体逐次 ⇒ 沉默的 server 比自报家门的 server 拿到更少审批，等于奖励不写注解",
    apply: (s) => s.replace("    if (grade !== undefined && !grade.annotated) {", "    if (false && grade !== undefined && !grade.annotated) {"),
    expectFail: "§11.7.2 三档矩阵：只读注解放行 / 写注解与无注解逐次 / destructive 连自主档也送审",
  },
  {
    id: "mcp-destructive-annotation-ignored",
    src: "src/permissions/autonomy.ts",
    test: "tests/plugins-mcp.test.ts",
    desc: "server 自标 destructiveHint 却不进风险通道 ⇒ 它明说「我会破坏远端状态」的那句话在权限层是静音的",
    apply: (s) => s.replace("  return mcp?.destructive === true ? { level: \"high\", reason: \"MCP destructiveHint=true（注解通道）\" } : null;", "  return mcp?.destructive === true && false ? { level: \"high\", reason: \"MCP destructiveHint=true（注解通道）\" } : null;"),
    expectFail: "§11.7.2 三档矩阵：只读注解放行 / 写注解与无注解逐次 / destructive 连自主档也送审",
  },
  {
    id: "mcp-plan-gate-split-standard",
    src: "src/permissions/autonomy.ts",
    test: "tests/plugins-mcp.test.ts",
    desc: "方案门仍只看静态写向表 ⇒ 同一轮里 MCP 写在只读档算写、在未批 plan 时算读，一条 allow 规则就能复活它",
    apply: (s) => s.replace("  if (s.planBlocked() && isWriteCall(tool, grade)) {", "  if (s.planBlocked() && isSideEffectTool(tool)) {"),
    expectFail: "方案门按统一写向口径判：未批 plan 时 allow 规则复活不了 MCP 写调用，只读注解仍可跑",
  },
  {
    id: "mcp-readonly-whitelist-dropped",
    src: "src/permissions/autonomy.ts",
    test: "tests/mcp-grade-gate.test.ts",
    desc: "只读档不再按注解放行 ⇒ 白名单退化成「读档一律禁 MCP」，插件的只读检索工具在读代码时全废",
    apply: (s) => s.replace("  if (s.mode === \"read-only\" && isWriteCall(tool, grade)) {", "  if (s.mode === \"read-only\" && isSideEffectTool(tool)) {"),
    expectFail: "只读档：带 readOnlyHint 的照常放行，无注解的按白名单依据拒",
  },
  {
    id: "cascade-ladder-includes-start-tier",
    src: "src/routing/cascade.ts",
    test: "tests/cascade.test.ts",
    desc: "阶梯从起始档自己开始 ⇒ 把刚被客观判据判没过的同一档再跑一遍（白烧一次预算，永远升不动）",
    apply: (s) => s.replace("for (const t of TIER_ORDER.slice(idx + 1, idx + 1 + maxUpgrades)) {", "for (const t of TIER_ORDER.slice(idx, idx + maxUpgrades)) {"),
    expectFail: "从上一档起取，起始档自己不进来（重跑已判没过的同一档 = 再花一遍钱得同一结果）",
  },
  {
    id: "plan-gate-required-clause-dropped",
    src: "src/permissions/plan-state.ts",
    test: "tests/plan-required.test.ts",
    desc: "摘掉用户武装项 ⇒ 方案门退回「模型自愿交方案才生效」，设置页那个开关成为摆设",
    apply: (s) => s.replace('(state.required || state.proposed) && !state.approved', 'state.proposed && !state.approved'),
    expectFail: "武装即写禁：连 auto 档也拦写向，只读与门工具不受影响",
  },
  {
    id: "plan-gate-required-anded-not-ored",
    src: "src/permissions/plan-state.ts",
    test: "tests/plan-required.test.ts",
    desc: "required 与 proposed 由「或」变「与」⇒ 用户武装但模型还没交方案时不拦，恰好漏掉本功能唯一要拦的那一格",
    apply: (s) => s.replace('state.required || state.proposed', 'state.required && state.proposed'),
    expectFail: "武装即写禁：连 auto 档也拦写向，只读与门工具不受影响",
  },
  {
    id: "plan-run-scope-swallows-required",
    src: "src/permissions/plan-state.ts",
    test: "tests/plan-required.test.ts",
    desc: "run 入口吞掉 required ⇒ 生产路径的武装整条失效（runWithPlanScope 那条只有判卷在用，两条入口必须分别钉住）",
    apply: (s) => s.replace('planScopeALS.enterWith({ state: { required, proposed: false, approved: false } })', 'planScopeALS.enterWith({ state: { required: false, proposed: false, approved: false } })'),
    expectFail: "enterPlanRunScope(true) 武装当前 run；缺省调用回到未武装",
  },
  {
    id: "plan-propose-clears-user-arm",
    src: "src/permissions/plan-state.ts",
    test: "tests/plan-required.test.ts",
    desc: "模型交方案时把 required 一并抹掉 ⇒ 用户的闸能被模型的自愿动作解除",
    apply: (s) => s.replace("  // 保留 required：武装态下模型提交方案不该顺手把用户那道闸关掉。\n  setPlanState({ ...currentPlanState(), proposed: true, approved: false });", "  // 保留 required：武装态下模型提交方案不该顺手把用户那道闸关掉。\n  setPlanState({ required: false, proposed: true, approved: false });"),
    expectFail: "模型自己提交方案不得顺手把用户的闸关掉（required 在 markPlanProposed 后保留）",
  },
  {
    id: "plan-live-delegate-default-lost",
    src: "src/permissions/autonomy.ts",
    test: "tests/plan-required.test.ts",
    desc: "构造器缺省从活委托退回常量 false ⇒ worker / 级联那份权限会话又回到「调用方不刷就永不拦」，#52 那条「派生即提权」的旁路复活",
    apply: (s) => s.replace("planBlocked: init.planBlocked ?? planGateLive,", "planBlocked: init.planBlocked ?? (() => false),"),
    expectFail: "worker 用的权限会话默认就带活判据：生产构造器不再需要调用方刷新镜像（#52 旁路的回归闸）",
  },
  // ---- 残留工作树从盘上到屏上（39d76bc）----
          // ---- 原子写收口（5ed68bf）：临时名唯一性 = 同进程并发写不撞名 ----
  {
    id: "atomic-tmp-name-not-unique-per-process",
    src: "src/atomic-write.ts",
    test: "tests/bandit-runtime.test.ts",
    desc: "退回「pid + 毫秒」：同进程同一毫秒的两笔写算出同一个临时名，先 rename 的搬走文件、后 rename 的抛 ENOENT（学习面静默丢）",
    apply: (s) => s.replace("  seq += 1;\n", ""),
    expectFail: "同一毫秒 24 笔 saveBanditState",
  },
  {
    id: "atomic-write-leaves-tmp-on-failure",
    src: "src/atomic-write.ts",
    test: "tests/secrets.test.ts",
    desc: "rename 失败不清理临时文件 ⇒ 崩溃残留堆在插件数据目录里，且下一次「写入中断自愈」清的是别人的名字",
    apply: (s) => s.replace("    if (created) await unlink(tmp).catch(() => {});\n", ""),
    expectFail: "写失败时 tmp 被清理，且不截断既有密文存储",
  },
    /* ── 辅助对话面板（§10.8，10fece3）：形状由 vm 切片判，八条各钉一个「看得见但说谎」的落点 ── */
                  // ---- 停止原因第一次有读者（§3.3 / outputs/stop-reason-blindspot-2026-09-21.md）----
  {
    id: "stop-reason-keeps-wire-text",
    src: "src/providers/stop-reason.ts",
    test: "tests/turn-truncated.test.ts",
    desc: "存线上原文而不是归一 token ⇒ 网关给 '  max_tokens \\n' 就原样进模型可见上下文",
    apply: (s) => s.replace('stop_reason: raw.trim(),', 'stop_reason: raw,'),
    expectFail: "turnTruncatedEvent：正常收尾返回 null；截断时存归一 token 而非线上原文",
  },
  {
    id: "stop-reason-emits-on-benign-reason",
    src: "src/providers/stop-reason.ts",
    test: "tests/turn-truncated.test.ts",
    desc: "摘掉「只给 outcome 非 null 才落」这道闸 ⇒ 答完的轮也落证据，既有转录被污染",
    apply: (s) => s.replace('if (outcome === null || typeof raw !== "string") return null;', 'if (typeof raw !== "string") return null;'),
    expectFail: "turnTruncatedEvent：正常收尾返回 null；截断时存归一 token 而非线上原文",
  },
  {
    id: "stop-reason-drops-case-fold",
    src: "src/providers/stop-reason.ts",
    test: "tests/turn-truncated.test.ts",
    desc: "去掉 toLowerCase ⇒ Gemini 的 MAX_TOKENS/SAFETY 全落 unknown，这一族静默失明",
    apply: (s) => s.replace('const key = raw.trim().toLowerCase();', 'const key = raw.trim();'),
    expectFail: "三家各自的「篇幅用尽」都归一到 output_budget",
  },
  {
    id: "stop-reason-hides-zero-output-tokens",
    src: "src/providers/stop-reason.ts",
    test: "tests/turn-truncated.test.ts",
    desc: "真值判断代替 != null ⇒ output_tokens=0 被折成「provider 没上报」（0 也是读数）",
    apply: (s) => s.replace("    stop_reason: raw.trim(),\n    ...(tokens !== null ? { output_tokens: tokens } : {}),", "    stop_reason: raw.trim(),\n    ...(tokens ? { output_tokens: tokens } : {}),"),
    expectFail: "output_tokens：0 要如实留（0 也是读数），null/undefined 才不落字段",
  },
  // ---- 第 471 页：第三种收尾证据（流结束而一个停止原因都没上报）。四枚针各钉一跳：
  //      机制的「该落时落」与「不该落时不落」，加三家适配器的接线（各一行）。
  {
    id: "stop-missing-never-fires",
    src: "src/providers/stop-reason.ts",
    test: "tests/turn-truncated.test.ts",
    desc: "缺席不再落证据（恒 null）⇒「模型自己收尾」与「上游静默掐流」重新变得不可分——" +
      "第 469 页那两条「叙述后停住」的归因缺口原样回来",
    apply: (s) => s.replace('  if (typeof raw === "string" && raw.trim() !== "") return null;\n', '  return null;\n'),
    expectFail: "openai（glm 即其预设）：流结束而全程没有 finish_reason ⇒ 落一条 turn_stop_missing",
  },
  {
    id: "stop-missing-fires-on-reported-reason",
    src: "src/providers/stop-reason.ts",
    test: "tests/turn-truncated.test.ts",
    desc: "守卫失效 ⇒ 报了 stop 的轮也落一条「停止原因缺席」（把正常收尾写成缺失＝自造证据），" +
      "而正控照绿——这一格只有负控抓得住",
    apply: (s) => s.replace('  if (typeof raw === "string" && raw.trim() !== "") return null;\n', '  if (false) return null;\n'),
    expectFail: "openai 负控：正常 stop ⇒ 零新事件（这一族只在该出声时出声）",
  },
  {
    id: "openai-never-emits-stop-missing",
    src: "src/providers/openai.ts",
    test: "tests/turn-truncated.test.ts",
    desc: "流式分支摘掉发射 ⇒ GLM/OpenRouter 这一路（基准面板与产品 CLI 的主路）失明",
    apply: (s) => s.replace("        const stopMissing = turnStopMissingEvent(callId2, finishReason2, usage2?.outputTokens ?? null);\n        if (stopMissing) yield stopMissing;\n", ""),
    expectFail: "openai（glm 即其预设）：流结束而全程没有 finish_reason ⇒ 落一条 turn_stop_missing",
  },
  {
    id: "anthropic-never-emits-stop-missing",
    src: "src/providers/anthropic.ts",
    test: "tests/turn-truncated.test.ts",
    desc: "Anthropic 这一路摘掉发射 ⇒ 它单独回到「缺失与正常不可分」",
    apply: (s) => s.replace("      const stopMissing = turnStopMissingEvent(callId, stopReason, outputTokens);\n      if (stopMissing) yield stopMissing;\n", ""),
    expectFail: "anthropic：流结束而 message_delta 没带 stop_reason ⇒ 落一条 turn_stop_missing",
  },
  {
    id: "gemini-never-emits-stop-missing",
    src: "src/providers/gemini.ts",
    test: "tests/turn-truncated.test.ts",
    desc: "Gemini 这一路摘掉发射 ⇒ 它单独回到「缺失与正常不可分」",
    apply: (s) => s.replace("        const stopMissing = turnStopMissingEvent(callId, finishReason ?? blockReason, outputTokens);\n        if (stopMissing) yield stopMissing;\n", ""),
    expectFail: "gemini：流结束而 finishReason 缺席 ⇒ 落一条 turn_stop_missing",
  },
  {
    id: "anthropic-never-reads-stop-reason",
    src: "src/providers/anthropic.ts",
    test: "tests/turn-truncated.test.ts",
    desc: "摘掉 message_delta 里那句读取 ⇒ 退回本轮动手前的原状（字段在、零读者）",
    apply: (s) => s.replace('if (typeof event.delta?.stop_reason === "string") stopReason = event.delta.stop_reason;\n', ''),
    expectFail: "anthropic：message_delta 带 max_tokens ⇒ 流尾多出一条 turn_truncated",
  },
  {
    id: "openai-never-reads-finish-reason",
    src: "src/providers/openai.ts",
    test: "tests/turn-truncated.test.ts",
    desc: "摘掉 finish_reason 的记值 ⇒ GLM 跟着失明（它整文件委托本适配器，没有自己的读取点）",
    // 针脚改指（2026-10-02 修）：`e76ed13`（P2 流内 5xx 可重试）重写了流式解析 ⇒
    // 记值点从 `if (fr) finishReason = fr;` 搬到 `openai.ts:298` 的 `finishReason2`（同名变量也改了）。
    // 意图一字不变：摘掉记值 ⇒ `turnTruncatedEvent` 拿不到 finish_reason ⇒ turn_truncated 不落。
    apply: (s) => s.replace('            if (fr) finishReason2 = fr;\n', '            if (fr) { /* 锚点：摘掉记值 */ }\n'),
    expectFail: "openai（glm 即其预设）：finish_reason=length ⇒ turn_truncated",
  },
  {
    id: "gemini-never-reads-finish-reason",
    src: "src/providers/gemini.ts",
    test: "tests/turn-truncated.test.ts",
    desc: "摘掉 candidates[0].finishReason 的记值 ⇒ 这一家单独回到「截断＝成功」",
    apply: (s) => s.replace('        if (cand?.finishReason) finishReason = cand.finishReason;\n', ''),
    expectFail: "gemini：finishReason=MAX_TOKENS ⇒ turn_truncated（大小写不同，表要认）",
  },
  {
    id: "mock-script-cannot-express-truncation",
    src: "src/providers/mock.ts",
    test: "tests/turn-truncated.test.ts",
    desc: "剧本拒收 turn_truncated ⇒ 截断只能在测试里手写 provider 造，端到端那一跳没有观测者",
    apply: (s) => s.replace('e.type === "tool_call" || e.type === "usage" || e.type === "turn_truncated"', 'e.type === "tool_call" || e.type === "usage"'),
    expectFail: "剧本可以带 turn_truncated，并按序原样产出（不折进正文、不丢）",
  },
  {
    id: "anthropic-null-frame-clobbers-stop-reason",
    src: "src/providers/anthropic.ts",
    test: "tests/turn-truncated.test.ts",
    desc: "无条件赋值（只看 !== undefined 或干脆不判）⇒ 后到的 stop_reason:null 帧抹掉已拿到的 max_tokens",
    apply: (s) => s.replace('if (typeof event.delta?.stop_reason === "string") stopReason = event.delta.stop_reason;', 'stopReason = event.delta?.stop_reason;'),
    expectFail: "anthropic：后到的 stop_reason:null 帧不得抹掉已拿到的 max_tokens",
  },
  {
    id: "token-count-coercion-lost",
    src: "src/providers/stop-reason.ts",
    test: "tests/turn-truncated.test.ts",
    desc: "去掉 Number.isFinite 这道界 ⇒ NaN/Infinity 当作读数存进来，而它会被拼进滚动摘要的散文行",
    apply: (s) => s.replace('if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return null;', 'if (typeof v !== "number" || v < 0) return null;'),
    expectFail: "output_tokens 只收有限非负数：字符串/NaN/Infinity 一律落缺席，不进散文行",
  },
  // ---- 事件类型清单三面一致闸（tests/event-type-coverage.test.ts，2026-09-21）----
  // 这张闸本身也是「按类型白名单取料」的东西：没有锚点看着，它一样会静默塌成恒真。
        // ---- 停止原因的另外两支读数：非流式分支与 prompt 级拦截（2026-09-21 第二次实测）----
  {
    id: "openai-nonstream-blind",
    src: "src/providers/openai.ts",
    test: "tests/turn-truncated.test.ts",
    desc: "非流式分支不读 finish_reason ⇒ 压缩摘要被砍断时账面上是「写完了」",
    apply: (s) => s.replace("turnTruncatedEvent(callId, data.choices?.[0]?.finish_reason,", "turnTruncatedEvent(callId, null,"),
    expectFail: "openai 非流式（摘要器走的那一支）：finish_reason=length ⇒ 事件照落",
  },
  {
    id: "gemini-blind-to-prompt-feedback",
    src: "src/providers/gemini.ts",
    test: "tests/turn-truncated.test.ts",
    desc: "只读 candidates[0].finishReason ⇒ prompt 级拦截那一帧根本没有 candidates，SAFETY 永远看不见",
    apply: (s) => s.replace('        if (chunk.promptFeedback?.blockReason) blockReason = chunk.promptFeedback.blockReason;\n', ''),
    expectFail: "gemini：candidates 缺席、只有 promptFeedback.blockReason ⇒ SAFETY 看得见",
  },
  {
    id: "shape-payload-recursion-disabled",
    src: "src/permissions/command-shape.ts",
    test: "tests/shell-bypass-composition.test.ts",
    desc: "`shell -c` 载荷不再递归 ⇒ `bash -c 'sudo -u root git push --force'` 停在 bash 这一层，worker 静态闸与 deny 规则同时看不见里面的 git 命令",
    apply: (s) => s.replace("if (depth >= MAX_PAYLOAD_DEPTH) continue;", "if (depth >= 0) continue;"),
    expectFail: "非只读一律拦：包装、链段、值选项、`shell -c` 载荷、`command -p` 都不给缝",
  },
  {
    id: "shape-git-force-short-alias-lost",
    src: "src/permissions/command-shape.ts",
    test: "tests/shell-bypass-composition.test.ts",
    desc: "不再把 git push 的 -f/--f 归一成 --force ⇒ 显式 deny git push --force 被短选项绕过，而 --force-with-lease 的负控仍须保持放行",
    apply: (s) => s.replace("const alias = gitPushForceAliasForm(flat);", "const alias = null;"),
    expectFail: "漏判侧已修：`git push -f` / `--f` 在规则层与组合层都按强推 deny",
  },
  {
    id: "shape-downstream-option-forms-lost",
    src: "src/permissions/command-shape.ts",
    test: "tests/command-shape.test.ts",
    desc: "不再产出「剥掉下游全局选项」的后缀形 ⇒ `git -C /tmp push --force` 那一族在前缀匹配里整个看不见（09-22 探针 ⑤ 段实测五支全漏，修前红 5）。" +
      "**这条原先挂在端到端那条 deny 判据上，09-23 全表跑实测存活**：⑩（同日补的按序面）把同一件事也守住了 ⇒ 单废这一支结论仍对，锚点白挂。" +
      "现改挂在**这一支自己的观测者**上（形态面产不产那一形），端到端那半交给下面那条配对锚点",
    apply: (s) => s.replace("for (const form of [[inv.bin, ...inv.args].join(\" \"), ...suffixForms(inv)]) {", "for (const form of [[inv.bin, ...inv.args].join(\" \")]) {"),
    expectFail: "五类写法都产得出「git push --force」那一形",
  },
  {
    id: "shape-downstream-option-both-faces-lost",
    src: "src/permissions/rules.ts",
    test: "tests/shell-bypass-composition.test.ts",
    desc: "上面那条的端到端半边：⑤ 的下游选项族如今由**两支**共同守住（形态面 `commandForms` 的后缀形 + ⑩ 的 `invocations` token 候选）。" +
      "只废一支必然存活（记忆第 72 条：不变量由 N 支取料面共同成立 ⇒ 变异要一次废 N 支），所以这条在同一个消费点上把两道面一起摘掉，" +
      "剩下裸前缀匹配 ⇒ 五支写法回到 approve@L4-pass，那才是「用户手写的 deny 白写」的形状",
    apply: (s) => s.replace("forms ??= commandForms(segment);", "forms ??= [segment];").replace(
      "[tokenize(segment), ...invocations(segment).map((i) => [i.bin, ...i.args])]",
      "[tokenize(segment)]",
    ),
    expectFail: "九支写法两支面都拦（含叠套 `sudo time xargs git …` 与引号载荷）",
  },
  {
    id: "shape-suffix-forms-also-for-wrappers",
    src: "src/permissions/command-shape.ts",
    test: "tests/command-shape.test.ts",
    desc: "后缀形也对包装器那一支生成 ⇒ 产出 `sudo git status` / `sudo root git status` 这类假候选，deny/ask 过覆盖、审批卡变多（与漏判方向相反的那条界）",
    apply: (s) => s.replace("if (EXEC_WRAPPERS.has(inv.bin)) return out;", "if (false) return out;"),
    expectFail: "负控：包装器那一支不产假形（多余候选 = 审批卡变多，方向与「静默漏过」相反也要守住）",
  },
  {
    id: "shape-eval-script-payload-lost",
    src: "src/permissions/command-shape.ts",
    test: "tests/shell-bypass-composition.test.ts",
    desc: "`eval` 不再被当成「余下参数即脚本」⇒ `eval \"git push --force\"` 停在 eval 这一层，规则层与 worker 闸同时看不见里面的命令（09-22 扫写法时实测漏判）",
    apply: (s) => s.replace("if (SCRIPT_WRAPPERS.has(bin)) return args.join(\" \");", "if (false) return null;"),
    expectFail: "九支写法两支面都拦（含叠套 `sudo time xargs git …` 与引号载荷）",
  },
  {
    id: "shape-exec-wrappers-drop-time-xargs",
    src: "src/permissions/command-shape.ts",
    test: "tests/shell-bypass-composition.test.ts",
    desc: "包装器表里去掉 `time` / `xargs` ⇒ 这两个词自己不动执行、余下的才是真命令，漏判面与 ① 那族同形",
    apply: (s) => s.replace("\"command\", \"env\", \"exec\", \"nice\", \"nohup\", \"sudo\", \"timeout\", \"time\", \"xargs\",", "\"command\", \"env\", \"exec\", \"nice\", \"nohup\", \"sudo\", \"timeout\","),
    expectFail: "九支写法两支面都拦（含叠套 `sudo time xargs git …` 与引号载荷）",
  },
  {
    id: "shape-time-p-misregistered-as-value-opt",
    src: "src/permissions/command-shape.ts",
    test: "tests/shell-bypass-composition.test.ts",
    desc: "把布尔开关 `-p` 登记成带值选项 ⇒ 它会把后面的二进制当值一起吞掉（`time -p git push --force` 实测两支一起放行）。本条钉的就是本轮自己犯过的这个错",
    apply: (s) => s.replace("time: new Set([\"-o\", \"--output\"", "time: new Set([\"-p\", \"-o\", \"--output\""),
    expectFail: "`time -p` 的 `-p` 是布尔开关：登记成带值就会把 git 当值吞掉（实测两支一起放行）",
  },
  {
    id: "risk-shell-family-drops-shell-rw",
    src: "src/permissions/risk.ts",
    test: "tests/shell-bypass-composition.test.ts",
    desc: "shell 能力域互通表里去掉 `shell_rw` ⇒ 用户为 run_shell 写的 deny 不再约束 worker 的 shell 面（「按能力设防」退成「按名字设防」，本仓 C9 的老根因）",
    apply: (s) => s.replace("new Set([\"run_shell\", \"shell_rw\", \"shell_ro\"])", "new Set([\"run_shell\", \"shell_ro\"])"),
    expectFail: "worker 的 shell_rw 与主会话 run_shell 在四道面上逐条同判（SHELL_FAMILY 互通）",
  },
  {
    id: "rule-matcher-deny-ignores-wrappers",
    src: "src/permissions/rules.ts",
    test: "tests/permissions.test.ts",
    desc: "deny/ask 退回裸文本前缀（不看有效二进制）⇒ 用户手写的 deny 被 /usr/bin/git、env、nohup、timeout、command、bash -c 六类写法静默击穿。**09-22 起要同时废掉两条面**：形态面（`commandForms`）与 ⑩ 按序面里的 `invocations` 候选——⑩ 之后两条都守得住这件事，只改一条会变异存活（这就是「冗余守护」的代价：锚点得指全）",
    apply: (s) => s.replace("forms ??= commandForms(segment);", "forms ??= [segment];").replace(
      "[tokenize(segment), ...invocations(segment).map((i) => [i.bin, ...i.args])]",
      "[tokenize(segment)]",
    ),
    expectFail: "包装写法躲不过 deny",
  },
  {
    id: "rule-matcher-unknown-head-stays-silent",
    src: "src/permissions/rules.ts",
    test: "tests/shell-bypass-composition.test.ts",
    desc: "⑦ 的降级判据拿掉（按序命中但首词不认识也不再出卡）⇒ setsid / ionice / pkexec 那一族 15 支回到静默放行，用户手写的 deny 白写",
    apply: (s) => s.replace(
      "        beyond = starts.length > 0 && Math.min(...starts) > 0;",
      "        beyond = false;",
    ),
    expectFail: "⑦ 那 15 支：不再静默放行，改由 L2 出卡（deny 命中但首词不认识）",
  },
  {
    id: "rule-matcher-downgrades-known-head-too",
    src: "src/permissions/rules.ts",
    test: "tests/shell-bypass-composition.test.ts",
    desc: "降级不看下标（凡是按序命中一律降 ask）⇒ `git push origin --force` 这类首词就是 git 的真强推被降成「问一句」，用户手写的 deny 不再绝对",
    apply: (s) => s.replace(
      "        beyond = starts.length > 0 && Math.min(...starts) > 0;",
      "        beyond = starts.length > 0;",
    ),
    expectFail: "⑧ 那三支真强推：首词就是 git ⇒ 按序命中也照原样 deny，不降级",
  },
  {
    id: "shape-token-subseq-becomes-contiguous",
    src: "src/permissions/command-shape.ts",
    test: "tests/command-shape.test.ts",
    desc: "按序面退成「必须紧邻」⇒ 中间插了参数的写法（`git push origin --force`）看不见；本仓唯一一份解析，规则层与 worker 闸一起瞎",
    apply: (s) => s.replace(
      "      k = tokens.indexOf(w, k);\n      if (k < 0) break;",
      "      if (tokens[k] !== w) { k = -1; break; }\n      if (k < 0) break;",
    ),
    expectFail: "开头命中记 0（规则照原样生效），中间插词也算",
  },
  {
    id: "rule-matcher-token-boundary-dropped",
    src: "src/permissions/rules.ts",
    test: "tests/shell-bypass-composition.test.ts",
    desc: "把 token 边界判据退回整串前缀 ⇒ `deny git push --force` 又顺带禁掉**更安全**的 `--force-with-lease`（09-22 已裁掉的那侧过覆盖复活）",
    apply: (s) => s.replace(
      "  return text.length === pat.length || /\\s/.test(text.charAt(pat.length)) ? pat.length : -1;",
      "  return pat.length;",
    ),
    expectFail: "过覆盖侧保持：`git push --force-with-lease` 不再被这条 deny 命中",
  },
  {
    id: "rule-matcher-allow-ignores-token-boundary",
    src: "src/permissions/rules.ts",
    test: "tests/shell-bypass-composition.test.ts",
    desc: "只给 deny 侧讲边界、allow 侧退回整串前缀 ⇒ 用户点过的「总是允许 git status」覆盖到 `git status-bar`（不对称的是**形态面**，不是边界）",
    apply: (s) => s.replace(
      "      len = prefixLenAtBoundary(segment, pattern);",
      "      len = segment.startsWith(pattern) ? pattern.length : -1;",
    ),
    expectFail: "allow 侧同样讲边界（不对称的是形态面，不是边界）：「allow git status」不覆盖 `git status-bar`",
  },
  {
    id: "rule-matcher-allow-widens-to-wrappers",
    src: "src/permissions/rules.ts",
    test: "tests/permissions.test.ts",
    desc: "把 allow 也接进形态面 ⇒ 用户点过一次「总是允许 echo hi」的同意被顺带扩大到 `env FOO=1 echo hi`、`nohup echo hi`、`/usr/bin/echo hi`（收紧与放宽的不对称是刻意的，丢掉它等于替他扩大同意范围）",
    apply: (s) => s.replace('else if (rule.behavior === "allow") {', 'else if (rule.behavior === "__never__") {'),
    expectFail: "allow 只认原形：点过一次「总是允许」不顺着包装器扩大同意范围",
  },
  {
    id: "rule-allow-consent-gap-removed",
    src: "src/permissions/rules.ts",
    test: "tests/permissions.test.ts",
    desc: "丢掉「命中前缀之后还剩载荷」的同意范围检查 ⇒ `echo hi` 的一次点击重新覆盖 `echo hi > /tmp/pwned`、`echo hi $(rm -rf …)`（09-21 探针 ② 段原缺陷复活）",
    apply: (s) => s.replace("      if (len >= 0) gap = ALLOW_PAYLOAD.test(segment.slice(len));", "      gap = false;"),
    expectFail: "命中前缀后还剩载荷 ⇒ 降为问一次（consentGap 留痕可审计）",
  },
  {
    id: "threat-pipe-into-shell-downgraded",
    src: "src/permissions/risk.ts",
    test: "tests/permissions.test.ts",
    desc: "「管道进 shell」从 high 降成 medium ⇒ 自主档对 `echo hi | sh` 不再出卡（② 段第五支靠的是这条威胁表条目，不是 allow 判据）",
    apply: (s) => s.replace('level: "high", category: "远程代码执行", note: "管道进 shell（把上游当脚本执行）"', 'level: "medium", category: "远程代码执行", note: "管道进 shell（把上游当脚本执行）"'),
    expectFail: "`echo hi | sh` 走的是另一条判据：链上一段无规则 ⇒ 威胁表兜住管道进 shell",
  },
  {
    id: "shape-leading-env-assignment-not-skipped",
    src: "src/permissions/command-shape.ts",
    test: "tests/command-shape.test.ts",
    desc: "不跳前导环境赋值 ⇒ `GIT_PAGER=cat git push --force` 的有效二进制看不见（这条是 09-22 建共用件时**自己踩到并被测出来**的一支）",
    apply: (s) => s.replace("while (i < tokens.length && ASSIGN_RE.test(tokens[i]!)) i++;", "while (false && i < tokens.length && ASSIGN_RE.test(tokens[i]!)) i++;"),
    expectFail: "前导环境赋值不吞掉危险命令",
  },
  {
    id: "shape-wrapper-value-opt-not-swallowed",
    src: "src/permissions/command-shape.ts",
    test: "tests/command-shape.test.ts",
    desc: "跳过包装器时不吞带值选项的值 ⇒ `sudo -u root git …` 里的 `root` 冒充二进制，真正那条形再也不出现（worker 支那道半截循环的本体就在这里）",
    apply: (s) => s.replace('        if (!t.includes("=") && vopts.has(flag)) { i++; ateValue = true; }', "        if (false && !t.includes(\"=\") && vopts.has(flag)) { i++; ateValue = true; }"),
    expectFail: "选项值不冒充二进制：root / 30 / -n 都不在 bin 位",
  },
  {
    id: "threat-redirect-system-path-downgraded",
    src: "src/permissions/risk.ts",
    test: "tests/permissions.test.ts",
    desc: "「重定向写入系统路径」从 high 降成 medium ⇒ 自主档 `echo x > /etc/hosts` 不再出卡（④ 段原缺陷以另一种方式复活：条目在，分级不在）",
    apply: (s) => s.replace('level: "high", category: "系统修改", note: "重定向写入系统路径"', 'level: "medium", category: "系统修改", note: "重定向写入系统路径"'),
    expectFail: "写进 shell 启动文件 / 系统路径 / git 钩子 = high（自主档必出卡）",
  },
  {
    id: "threat-redirect-devnull-exclusion-lost",
    src: "src/permissions/risk.ts",
    test: "tests/permissions.test.ts",
    desc: "丢掉 `>&1` 与 `/dev/null` 的负向前瞻 ⇒ 丢弃输出也被当成「往文件里写」，反例那条必须红（这条锚点盯的是判据自己变宽）",
    apply: (s) => s.replace("(?!&|/dev/null)\\\\S", "\\\\S"),
    expectFail: "反例：描述符复制与丢弃到 /dev/null 不是写入",
  },
  {
    id: "threat-redirect-fd-prefix-missed",
    src: "src/permissions/risk.ts",
    test: "tests/permissions.test.ts",
    desc: "重定向正则不吃 fd 数字前缀 ⇒ `build 2>>err.log` 这类真实写面看不见（`2>` 前一个是词字符，前缀类挡住）",
    apply: (s) => s.replace("[^\\\\w>])\\\\d*>>", "[^\\\\w>])>>"),
    expectFail: "工作区普通落盘只到 medium（分级不是一律 high）",
  },
  {
    id: "byok-offered-checked-against-wrong-face",
    src: "src/providers/byok.ts",
    test: "tests/providers.test.ts",
    desc: "设置面越界那格拿 env 表当对照面（env 表四家全含）⇒「UI 给了个存不进 key 的选项」这条永不成立，正是本仓点名的「只在一面对账」",
    apply: (s) => s.replace("offeredNotStorable: setDiff(f.offered.filter((p) => p !== DEMO_PROVIDER), f.storable),", "offeredNotStorable: setDiff(f.offered.filter((p) => p !== DEMO_PROVIDER), f.envKeyed),"),
    expectFail: "逐格破坏：每支取料面失效只点亮它自己那一格",
  },
  {
    id: "byok-storable-injection-checked-against-table",
    src: "src/providers/byok.ts",
    test: "tests/providers.test.ts",
    desc: "「可存 key ⇒ 被注入」那格改成查 env 表而不是看注入面的实际结果 ⇒ 判据退化成自己跟自己比（表里有就算覆盖），跑真函数那一半失去观测者",
    apply: (s) => s.replace("storableNotInjected: setDiff(f.storable, f.injected),", "storableNotInjected: setDiff(f.storable, f.envKeyed),"),
    expectFail: "逐格破坏：每支取料面失效只点亮它自己那一格",
  },

  // ── 权限档位唯一事实源（两格：表外值不许拿宽权限 / 抄本漂移必须被对账抓住）
  {
    id: "permission-mode-unknown-fallthrough-blind",
    src: "src/permissions/index.ts",
    test: "tests/permission-mode-single-source.test.ts",
    desc: "去掉表外档位的 ask 兜底 ⇒ 未知 mode 拿到 undefined/宽松路径（旧写法是以 return allow 收尾：加一档或持久化冒出陌生值时静默全放行，正是本仓最忌的「少一档没人被编译器叫住」）",
    apply: (s) => s.replace('SIDE_EFFECT_DECISION[mode] ?? "ask"', "(SIDE_EFFECT_DECISION[mode] as Decision)"),
    expectFail: "表外档位 ⇒ ask（不是 allow）；非交互时 gate() 再把它收成 deny（fail-closed）",
  },
  {
    id: "permission-mode-events-copy-drift-blind",
    src: "src/events/types.ts",
    test: "tests/permission-mode-single-source.test.ts",
    desc: "events 那份抄本少一档 ⇒ 对账判卷若测不出来，「唯一事实源」就是假的：permissions 加了档、events/IPC/worker 侧仍按旧集走，且没人报错",
    apply: (s) => s.replace('export const AGENT_PERMISSION_MODES = ["read-only", "default", "guided", "auto", "full-access"] as const;', 'export const AGENT_PERMISSION_MODES = ["read-only", "default", "guided", "auto"] as const;'),
    expectFail: "events 的抄本与 permissions 的事实源逐位相同（顺序=松紧序，clampTier 依赖它）",
  },
  {
    id: "gatebase-mode-dropped",
    src: "src/permissions/autonomy.ts",
    test: "tests/gate-audit.test.ts",
    // `mode` 为容纳 `X-distill` 从必填放宽成可选 ⇒ 编译期不再拦"evaluate 侧漏填档位"，
    // 这一格换由判卷守着：构造口少 mode = 全部出口的档位一起没了，按档算的免批率/ECE 会静默失真。
    desc: "gateBase 少写 mode ⇒ 放宽成可选之后没人知道档位丢了（按档算的读数会整体失真而不报错）",
    apply: (s) => s.replace("    layer: d.layer,\n    mode,", "    layer: d.layer,"),
    expectFail: "gateBase 的产物必带 mode（`X-` 面才允许缺）",
  },

  // ── 落盘时钟戳 + 复跑面 latency（延迟第一次可测；两半各自的失效方式不同）
  {
    id: "event-stamp-dropped",
    src: "src/events/log.ts",
    test: "tests/events.test.ts",
    desc: "append 不再盖 ts ⇒ 每条事件的 `ts` 又变成「生产者记得才有」，工具耗时整个面消失（而测试面之外无人知）。针脚随 14d2736 搬家：那次把「另造一份只存在于盘上的副本」改成盖在事件本身上（副本会让 ipc:check / schedule-check 的 live≡盘 恒红）",
    apply: (s) => s.replace(
      "      if (holder.ts === undefined) holder.ts = Date.now();",
      "      if (false) holder.ts = Date.now();",
    ),
    expectFail: "producer 没写 ts 也要有：每条落盘事件都带数字 ts",
  },
  {
    id: "event-stamp-overwrites-producer-ts",
    src: "src/events/log.ts",
    test: "tests/events.test.ts",
    desc: "无条件盖 now() ⇒ 把 automation 那批自己定的时间洗成本机时间（它们语义是「计划/发生时刻」，不是「落盘时刻」）。针脚同上一条一起搬家",
    apply: (s) => s.replace(
      "      if (holder.ts === undefined) holder.ts = Date.now();",
      "      holder.ts = Date.now();",
    ),
    expectFail: "producer 自带的 ts 不被改写（automation 那批本来就自己盖，覆盖会把它们的语义洗掉）",
  },
      // ---- 判卷面硬闸（L0）：一条闸有四格装配，每格都得有人守 ----
  // 立闸时只留了一句「变异锚点候选 judge-frozen-wiring-dropped」在注释里（`agent-runner.ts:1150`），
  // 四天没人补 ⇒ 本轮补五条：判定本体 / 会话工厂 / 主会话装配 / worker 两面装配。
  {
    id: "judge-deny-bypassed",
    src: "src/permissions/autonomy.ts",
    test: "tests/judge-frozen-gate.test.ts",
    desc: "摘掉 L0 那段 ⇒ 判卷文件回到「靠提示词自觉」（真模型评测实测 8 格里 3 格改写了 tests/todo.test.ts）",
    // 2026-11-14 改指：6c82de60 把 run_shell 也纳进冻结闸，条件多了一层括号；旧针脚不再命中。
    apply: (s) => s.replace("  if (s.frozenJudgePaths.size > 0 && (isWriteCall(tool, grade) || tool === \"run_shell\")) {", "  if (false) {"),
    expectFail: "① 写向工具命中冻结表 ⇒ deny，理由指明「写 BLOCKED.md 换判据」而不是改文件",
  },
  {
    id: "judge-factory-ignores-injected-set",
    src: "src/permissions/autonomy.ts",
    test: "tests/judge-frozen-gate.test.ts",
    desc: "会话工厂恒用空集（收了实参不用）⇒ 所有装配点看起来都「传了」，实际整套 L0 判据只在单测里活过",
    apply: (s) => s.replace("    frozenJudgePaths: init.frozenJudgePaths ?? NO_JUDGE_SURFACE,", "    frozenJudgePaths: NO_JUDGE_SURFACE,"),
    expectFail: "② 闸在 L0：一条 allow 规则 / 自主档都不能复活被冻住的写",
  },
  // 上一条锚点的前提：剧本能说出「第 2 轮」。丢掉哨兵 ⇒ 产品入口退回一次请求吐完整条，
  // 而**旧剧本（不写哨兵的）逐字照绿**——退化只会在这条上露头，所以它得单独钉。
  {
    id: "mock-round-marker-dropped",
    src: "src/providers/mock.ts",
    test: "tests/mock-provider-rounds.test.ts",
    desc: "装载器丢掉 round_end ⇒ 哨兵形同虚设：返修那一拍再次结构不可达，而 e2e/gate-check 那些不写哨兵的剧本全绿，看不出这是一次退化",
    apply: (s) => s.replace("        out.push({ type: ROUND_END }); // 只用来收轮，切轮时吃掉（见 ROUND_END 的注释）\n", ""),
    expectFail: "哨兵把中间那个「没调工具的一轮」表达出来",
  },
  {
    id: "worker-selfname-not-stamped",
    src: "src/providers/worker-adapters.ts",
    test: "tests/usage-attribution.test.ts",
    desc: "适配器不盖自述名 ⇒ 四支 provider 全落 harness 缺省档，而归因键与折价同一个变量，" +
      "所以两者一起偏、永不互相打脸（#22 的盲区形状）。盖章点必须在包装函数里，四支各写一遍＝第五族「只硬化一支」",
    apply: (s) => s.replace("  model.usageName = spec.model;\n  return model;", "  return model;"),
    expectFail: "表里每一档都带自述名，且四个 provider 都被枚举到（漏一支＝那一支静默错档）",
  },
  {
    id: "verify-cause-not-run-not-environmental",
    src: "src/events/types.ts",
    test: "tests/verify-cause.test.ts",
    desc: "从 ENV 集合里摘掉 not-run ⇒ 三处出口（修复额度／升档与 bandit／沉淀）同时开始记模型的账。" +
      "这一格名字叫 ENV 却进表，是因为消费者要的那句语义是「别照它改代码」，不是「是环境问题」——" +
      "集合是唯一事实源，写死的第三份表就是本仓点名的形状",
    apply: (s) => s.replace("\"pkg-manager\", \"env-fs\", \"not-run\",", "\"pkg-manager\", \"env-fs\","),
    expectFail: "六类不记在模型账上的成因",
  },
  {
    id: "events-block-reason-enum-drift",
    src: "src/events/types.ts",
    test: "tests/tool-block-witness.test.ts",
    desc: "枚举少一格而出口一个没少 ⇒ 那一列照样印得出来，只有分母证人知道名单和实跑不是一套。" +
      "少一个成员在类型上才叫得醒，而判卷跑 tsx 不做类型检查（规则 259「突变不可观察」那一族的新入口）",
    apply: (s) => s.replace("\"verify-unwired\", \"hook\", \"permission\"", "\"verify-unwired\", \"permission\""),
    expectFail: "分母证人：出口名单与",
  },
  {
    id: "events-hold-reason-enum-drift",
    src: "src/events/types.ts",
    test: "tests/orchestrator-hold.test.ts",
    desc: "枚举少一格而落点一个没少 ⇒ 那一列照样印得出来，只有名单对账知道实跑与事实源不是一套。" +
      "少成员在类型上叫得醒，但判卷跑 tsx 不做类型检查（与 `events-block-reason-enum-drift` 同族同因）",
    apply: (s) => s.replace('"cancelled", "dependency-failed"', '"dependency-failed"'),
    expectFail: "编排里印出的每个取值都在枚举里，且枚举里没有白写的成员",
  },
  {
    id: "webfetch-risk-downgraded-to-medium",
    src: "src/permissions/risk.ts",
    test: "tests/web-fetch.test.ts",
    desc: "web_fetch 的 risk 从 high 降成 medium（与 `run_shell` 跑 curl 同级）⇒ **只读档与默认档不再出卡**：" +
      "那两档的 `riskAskAt` 就是 high，medium 够不着；而 `L4-network` 那条出口长在 `if (!policy.writeAsk)` 里，" +
      "这两档 `writeAsk: true` 永远走不到 ⇒ 出网在两档里变成无声放行。这条钉的是「分级本身就是判据」，" +
      "不是「有没有接权限层」——接了但分级错了，形状上与没接一模一样",
    apply: (s) => s.replace('return { level: "high", reason: "出网取内容（外部不可信输入，SSRF 面）" };', 'return { level: "medium", reason: "出网取内容（外部不可信输入，SSRF 面）" };'),
    // 2026-11-03：用例标题随四档合并改写（完全允许档已免卡），针脚跟着改；变异的杀点仍是
    // 「只读/默认两档不再出卡」——它们的 riskAskAt 是 high，medium 够不着。
    expectFail: "只读/需要审批/引导/智能审批逐档 verdict=ask",
  },
  {
    id: "webfetch-network-scope-memory-dropped",
    src: "src/permissions/autonomy.ts",
    test: "tests/gated-tools.test.ts",
    desc: "网络类的 scope 不钉 `once`（`isNetworkCommandCall` 对 web_fetch 返回 false）⇒ 用户在审批卡上点一次" +
      "「总是允许」就落一条 allow 规则，而 `L3-rule` 那条出口对任何 risk < critical 直接 approve " +
      "⇒「出网永不免批」退化成「出网点一次就永久免批」。**实测过这条洞是真的**：反向对照里把这一支翻成 false，" +
      "第二轮会话的审批次数读数是 0（一次都没问就直接出网了）。判卷是跨会话的——规则库在 runAgent 开头只 load 一次，" +
      "同一轮里测不出来（那样写是空绿，本轮踩过一次）",
    // 针脚改指（2026-11-06）：浏览器驾驶三件把 `browser_navigate` 也并入出网家族，
    // 改法仍是把整支翻成 false；新名字不进针脚会让「点一次总是允许就永久出网」漏测。
    apply: (s) => s.replace('  if ((tool as string) === "web_fetch" || (tool as string) === "web_search") return true;', '  if ((tool as string) === "web_fetch" || (tool as string) === "web_search") return false;'),
    expectFail: "点了「总是允许」也不落永久规则",
  },
  {
    id: "autonomy-consent-gap-reason-arm-inverted",
    src: "src/permissions/autonomy.ts",
    test: "tests/permissions.test.ts",
    desc: "把 consentGap 那一支的判断翻过来 ⇒ 载荷剩下了却报「ask 规则命中」，"
      + "操作者看到的是「本来就要问」，而真原因是「你批的范围没盖住这段载荷」——同意范围这格的可审计前提没了",
    apply: (s) => s.replace("chain.consentGap === true", "chain.consentGap === false"),
    expectFail: "自主档真出卡，且理由说的是「同意范围」不是「ask 规则命中」",
  },
  // 第 322 页：CLI 的两道用法闸（goal/log 互斥、workspace 重复）与规格里那句文件数帽。
  // 一道闸的两半各有各的锚点：拒因（理由＋出路）与「不许吃掉合法形状」是两件事，摘掉任何一件都只红一条用例。
  {
    id: "cli-goal-log-reject-loses-remedy",
    src: "src/cli.ts",
    test: "tests/cli-surface.test.ts",
    desc: "摘掉拒因里的理由与出路（只剩「不能同时给」）⇒ 模型不知道两份日志为什么分叉、也不知道该去掉哪一个；"
      + "「设了但不生效的目标」这一形状就回来了——goal_set 写在会话日志里，而 --log 让 run 落到别处",
    apply: (s) => s.replace("：目标只能挂在会话上（去掉 --log，日志落在 <ws>/.agent/sessions/）", "！"),
    expectFail: "拒 --goal 与 --log 同行时，理由与出路要跟着拒一起给（后半句是给模型的下一步）",
  },
  {
    id: "cli-goal-log-guard-widened-to-any-goal",
    src: "src/cli.ts",
    test: "tests/cli-surface.test.ts",
    desc: "条件从「两个都给」放宽成「给了 goal 就拒」⇒ goal 这一档整个不可用，"
      + "而只钉「同时给要拒」的那条用例照旧绿（它从不喂单边形状）——这条闸的反面没有观测者时，收紧它是无声的",
    apply: (s) => s.replace("if (flagLog !== null && goal !== null) {", "if (goal !== null) {"),
    expectFail: "那道 goal/log 闸不许吃掉单边写法：只给 --goal 或只给 --log 都要放行到后面那道闸",
  },
  {
    id: "cli-workspace-dup-guard-dropped",
    src: "src/cli.ts",
    test: "tests/cli-surface.test.ts",
    desc: "摘掉工作区重复闸 ⇒ --workspace 与位置参数各指一处时静默取 flag 那个值："
      + "模型以为在 A 目录改代码，实际写进了 B（本仓点名的「申报了却没生效」在入口那一侧的形状）",
    apply: (s) => s.replace("if (flagWorkspace !== null && positional.length === 2) {", "if (false) {"),
    expectFail: "--workspace 与位置参数同时给 ⇒ 拒，拒因说清「二者只能取一」",
  },
  {
    id: "cli-workspace-dup-guard-eats-legal-shapes",
    src: "src/cli.ts",
    test: "tests/cli-surface.test.ts",
    desc: "条件从「flag 与位置参数都给了」放宽成「只要两个位置参数就拒」⇒ help 首行那条主路 "
      + "`cairn <目录> <任务>` 直接不能用，而只钉「同时给要拒」那条照旧绿。放行臂读的是「哪道闸先喊」，"
      + "所以两条合法形状各跑一次真进程，而不是比文案",
    apply: (s) => s.replace("if (flagWorkspace !== null && positional.length === 2) {", "if (positional.length === 2) {"),
    expectFail: "工作区的两种合法形状各自放行（无条件拒会把 `cairn <目录> <任务>` 这条主路杀掉）",
  },
  {
    id: "lsp-risk-level-dropped",
    src: "src/permissions/risk.ts",
    test: "tests/lsp-permission-gate.test.ts",
    desc: "摘掉 lsp 的风险定级 ⇒ 它拿默认 none，引导/自主两档直接放行 —— 而 lsp 会 spawn"
      + "工作区配置里的命令（.agent/lsp.json，属外部输入）。#58 的原形状",
    apply: (s) => s.replace('if ((tool as string) === "lsp") {', "if (false) {"),
    expectFail: "staticRisk('lsp') ⇒ high（且不是走默认的 none 出口）",
  },
  // ---- 2026-10-05：三适配器缓存口径一致性随判卷同笔配的锚点 ----
  {
    id: "gemini-cache-block-dropped-again",
    src: "src/providers/gemini.ts",
    test: "tests/provider-cache-usage.test.ts",
    desc: "Gemini 的缓存命中分块又不透出 ⇒ 命中段被按**全价输入**计入本地成本，而 Google 实际是"
      + "打折收的（隐式缓存对 2.5+ 默认开着）。第 387 页的原形状：这条判卷当时只覆盖 2/3 适配器",
    apply: (s) => s.replace("        ...(cacheRead !== null ? { cacheReadInputTokens: cacheRead } : {}),\n", ""),
    expectFail: "cachedContentTokenCount 透出为 cacheReadInputTokens，且 inputTokens **不加**缓存量",
  },
  {
    id: "cli-verify-beat-charged-before-cause",
    src: "src/cli.ts",
    test: "tests/verify-count-by-cause.test.ts",
    desc: "事件那一站又不看归因、把每一拍红着的 verify 一律塞进代码红档 ⇒ 环境拍与拒拍一起算在模型头上，"
      + "收尾那句「红 X」重新变成假数（#102 的原始缺陷形状）",
    apply: (s) => s.replace(`if (e.type === "verify_result" && !e.ok) tallyVerifyBeat(verifyBeats, e.cause);`,
      `if (e.type === "verify_result" && !e.ok) tallyVerifyBeat(verifyBeats, "code");`),
    expectFail: "CLI 事件那一站的调用点把 cause **原样透传**（写死任何一枚都算接线断了）",
  },
  {
    id: "cli-cause-classification-rehardcoded",
    src: "src/cli.ts",
    test: "tests/verify-count-by-cause.test.ts",
    desc: "分档谓词从共用的 `isEnvVerifyCause` 换成自抄的「cause 等于 code」⇒ 未归因（cause 缺席）被读成环境拍，"
      + "而 `src/events` 那张表以后多一枚环境 cause 也不会被这里认到（两份真值，规则 236 的形状）",
    apply: (s) => s.replace(`  if (!isEnvVerifyCause(cause)) {`, `  if (cause === "code") {`),
    expectFail: "未归因（cause 缺席）按 code 算——两处都不许把它当成环境拍",
  },
  /* 第 417 页（能力 7）：判卷面冻结闸的批量形态。原先只读 `args.path`，而 apply_patch 的路径躺在
   * `args.patch` 正文里 ⇒ 同一张冻结表下 write_file 写不动判卷文件、apply_patch 写得动。
   * 三根针各盯这一格的一个死法：不接（算出来不并）、只判第一条（第二位整笔溜过）、读不到折成读得到。 */
  {
    id: "judge-patch-targets-not-merged",
    src: "src/permissions/autonomy.ts",
    test: "tests/judge-frozen-gate.test.ts",
    desc: "算出来不接：补丁正文解析出的目标清单有了，返回的那格却不并入 ⇒ 批量目标对这条闸整条不可见"
      + "（就是 2026-10-08 修掉的那个洞本身）。针脚只钉「合并」那一位，不钉整条分支——分支还在、值不接才是这格的形状",
    apply: (s) => s.replace(`      targets: [...targets, ...parsed.targets],`, `      targets,`),
    expectFail: "⑩ 多文件补丁里有一条命中冻结表 ⇒ deny，理由点名的就是那一条路径",
  },
  {
    id: "judge-patch-second-target-not-judged",
    src: "src/permissions/autonomy.ts",
    test: "tests/judge-frozen-gate.test.ts",
    desc: "批量形态退回「只判第一条」⇒ 冻结文件排在补丁第二位就整笔落盘（多文件补丁正是绕过单路径取料的天然形状）。"
      + "与上一根各红一条：那根摘料、这根截断循环，同一个 ⑩ 对两种死法都不分辨的话这格就是恒真",
    apply: (s) => s.replace(`    for (const target of targets.targets) {`, `    for (const target of targets.targets.slice(0, 1)) {`),
    expectFail: "⑫ 冻结文件排在补丁第二位（后面还有）与中间位 ⇒ 仍逐条判到它并 deny",
  },
  {
    id: "judge-patch-unreadable-folds-to-safe",
    src: "src/permissions/autonomy.ts",
    test: "tests/judge-frozen-gate.test.ts",
    desc: "「读不到要写哪些文件」折成「要写的文件都安全」⇒ 畸形补丁不用交代目标就能写判卷面，"
      + "等于给同一道绕过留第二道门。这一格摘掉后 ⑩／⑫ 照样绿（它们本来就走可读那条路），只有出声 deny 那两条红",
    apply: (s) => s.replace(`    if (targets.unreadable) {`, `    if (false && targets.unreadable) {`),
    expectFail: "⑬ 畸形补丁：读不出要写哪些文件 ⇒ 出声 deny，不许静默放行",
  },
  {
    id: "plugin-cli-face-rebuilds-runtime-opts",
    src: "src/cli.ts",
    test: "tests/plugin-cli-face.test.ts",
    desc: "CLI 自己拼一份运行时配置 ⇒ 它列出的面与一次真 run 扫到的面可以不是同一份，照着列表批准就是批准错对象",
    apply: (s) => s.replace(
      "  const runtimeOpts = pluginRuntimeOpts(workspace);",
      '  const runtimeOpts = { workspace, pluginDataRoot: "/tmp/dsh-anchor-438" };',
    ),
    expectFail: "扫面吃装配面那一份配置：取来的 opts 既喂 load 也喂信任表路径（不是各拼一遍）",
  },
  {
    id: "plugin-cli-decide-name-counted-as-positional",
    src: "src/cli.ts",
    test: "tests/plugin-cli-face.test.ts",
    desc: "取值型旗标表漏了这两枚 ⇒ `--trust-plugin demo` 把 demo 读成任务描述，决议落错地方还报成功",
    apply: (s) => s.replace(`  "--trust-plugin", "--decline-plugin",\n`, ""),
    expectFail: "批准后信任表里那条是「绝对路径@内容指纹」，再列一次就成了 trusted",
  },
  {
    id: "plugin-cli-task-message-swallowed",
    src: "src/cli.ts",
    test: "tests/plugin-cli-face.test.ts",
    desc: "插件面抢跑而不拒任务描述 ⇒ 用户交代的任务没跑、退码还是 0（静默吞任务）",
    apply: (s) => s.replace(
      '  if (plugins !== null && message !== undefined && message !== "") {',
      "  if (false) {",
    ),
    expectFail: "带着任务描述就拒跑（退 2）——不能让插件面抢跑把任务悄悄吃掉还报 0",
  },
  {
    id: "bandit-posterior-guard-stripped",
    src: "src/routing/bandit.ts",
    test: "tests/bandit-primitives.test.ts",
    desc: "逐条 posterior 校验失效（退回浅守卫）⇒ 畸形条目流进采样器就是那次实测的挂死；入口守卫是唯一挡它的东西",
    apply: (s) => s.replace("if (!isValidPosterior(val)) {", "if (false) {"),
    expectFail: "告警正文点名是哪一条坏（否则用户只知道「坏了」不知道坏在哪）",
  },
  {
    id: "capabilities-image-evidence-dropped",
    src: "src/providers/capabilities.ts",
    test: "tests/provider-capabilities.test.ts",
    desc: "识图能力不再要证据（缺席也报 true）⇒ 选择器会把「上游没说支持」的模型当能收图，用户贴图就炸在上游",
    apply: (s) => s.replace("const image = spec?.inputModalities?.includes(\"image\") === true;", "const image = true;"),
    expectFail: "lists a capability for every registered model without inventing thinking support",
  },
  {
    id: "capabilities-thinking-evidence-dropped",
    src: "src/providers/capabilities.ts",
    test: "tests/provider-capabilities.test.ts",
    desc: "思考档位不再要证据（`可能支持` 直接报 true）⇒ 与文件头「不能只因模型可能支持就报 true」那条纪律相抵",
    apply: (s) => s.replace("const supported = declared.length > 0;", "const supported = true;"),
    expectFail: "lists a capability for every registered model without inventing thinking support",
  },
  {
    id: "capabilities-thinking-enforcement-dead",
    src: "src/providers/capabilities.ts",
    test: "tests/provider-capabilities.test.ts",
    desc: "校验点失效 ⇒ 表里没证据的档位也能把 thinking=high 拨出去，参数在 wire 上被静默丢弃（花了钱没生效）",
    apply: (s) => s.replace("if (!cap.thinking.values.includes(value)) {", "if (false) {"),
    expectFail: "rejects a non-off thinking value while the adapter wire support is absent",
  },
  {
    id: "read-batch-paths-invisible-to-risk-surface",
    src: "src/permissions/risk.ts",
    test: "tests/autonomy.test.ts",
    desc: "路径风险面只读 `args.path` ⇒ 一次多读里夹一条 `.env`／`.git/config` 整条绕过路径通道"
      + "（既有的 `apply_patch` 批量形态就是靠同一个函数扫正文兜住的，这一支是同一个口子的新入口）",
    apply: (s) => s.replace("  if (Array.isArray(args.paths)) {", "  if (false) {"),
    expectFail: "一次多读（paths）逐条进路径面：夹一条敏感路径同样抬到 high，普通批量仍是 none",
  },
  // ---- ADR 0005 的 fail-closed 面：控制记录投影 / 指针分叉 / 游标（此前这几支零锚点）----
  // 背景：ADR 0005 把「回退 / 元数据 / 分叉 / 游标」四条能力都定成**响亮地失败**——
  // 坏控制记录抛错、坏游标抛错、父链越界抛错。抛出面没有反向验证时，它只是一段注释；
  // 变异表才是「改坏它必红」的常驻证人。这几支此前**一条锚点都没有**（2026-11-29 实测：
  // `src/events/projection.ts` / `src/events/session.ts` / `src/events/verify-declaration.ts`
  // 在变异表里零命中），即「把 fail-closed 改成 fail-open」当时不会让任何常驻门变红。
  {
    id: "rewind-out-of-range-not-checked",
    src: "src/events/projection.ts",
    test: "tests/event-semantics.test.ts",
    desc: "回退越界不抛（`to_event_id` 越过当前边界也照收）⇒ 一条坏控制记录让整份历史变得不可判读，"
      + "而读侧照样给出一份看着没事、其实算错的历史（ADR 0005 §5「坏控制记录一律抛」）",
    // 2026-12-11 重指：校验抽成了 rewindTargetOf（`effectiveBoundary` 为省掉全量投影也走它），
    // 缩进从 6 格变 4 格。变异意图不变——越界检查被拆掉，坏控制记录照收。
    apply: (s) => s.replace("  if (target > boundary) {", "  if (false) {"),
    expectFail: "回退指向末尾之后 → 抛（rewind-out-of-range）",
  },
  {
    id: "rewind-truncation-dropped",
    src: "src/events/projection.ts",
    test: "tests/event-semantics.test.ts",
    desc: "回退不截断历史（kept 不砍后缀）⇒ 「回退」退化成一条不生效的记录：回退标记之后的事件"
      + "照旧进模型上下文，用户以为退了，其实什么都没退",
    apply: (s) => s.replace(
      "      while (kept.length > 0 && kept[kept.length - 1]!.id > target) kept.pop();",
      "      void target;",
    ),
    expectFail: "session_rewind 把有效历史截断到 to_event_id（含）",
  },
  {
    id: "fork-boundary-range-not-checked",
    src: "src/events/session.ts",
    test: "tests/session-semantics.test.ts",
    desc: "分叉边界不校验（越界/负数/非整数一律放行）⇒ 子会话继承一段不存在的前缀，"
      + "血缘树整个歪掉却无人出声（ADR 0005 §6「解析器 fail-closed」）",
    apply: (s) => s.replace(
      "  if (!Number.isSafeInteger(boundary) || boundary < 0 || boundary > count) {",
      "  if (false) {",
    ),
    expectFail: "父缺失 / 边界越界 / 非整数 / 负数全都拒绝且不创建子文件",
  },
  {
    id: "fork-parent-outside-root-not-checked",
    src: "src/events/session.ts",
    test: "tests/session-semantics.test.ts",
    desc: "父链不校验 allowedRoot（软链/相对路径能把读取引到会话根之外）⇒ 父链解析器变成"
      + "一根任意文件读取的通道（ADR 0005 §6「父会话文件缺失、边界越界、父链成环 ⇒ 抛」）",
    apply: (s) => s.replace(
      '    if (child === ".." || child.startsWith(".." + sep) || isAbsolute(child)) {',
      "    if (false) {",
    ),
    expectFail: "allowedRoot把父链读限制在真实路径下，软链不能绕过",
  },
  {
    id: "verify-declaration-bad-falls-back-to-earlier",
    src: "src/events/verify-declaration.ts",
    test: "tests/task-acceptance-contract.test.ts",
    desc: "坏声明退回更早一条合法声明（`found` 不清空）⇒ fail-closed 变成 fail-open："
      + "宿主刚写坏判据，模型却拿着上一条已被作废的验收命令继续干",
    apply: (s) => s.replace(
      "    found = declaration === null\n      ? null\n      : { declaration, origin: event.type, eventId, anchorEventId: taskStartIdx + 1 };",
      "    found = declaration === null\n      ? found\n      : { declaration, origin: event.type, eventId, anchorEventId: taskStartIdx + 1 };",
    ),
    expectFail: "坏声明 fail-closed：不退回更早一条合法声明",
  },
];
