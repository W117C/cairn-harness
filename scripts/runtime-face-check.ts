// runtime-face-check —— 运行时面（动态加载的可重放底座）的判卷门。
//
// 判什么：
//   RF1 指纹稳定：同一份面两次算，逐字段一致（含排序无关）。
//   RF2 指纹敏感：工具增/删/改名、插件指纹变化、配置变化、版本变化，都必须改变对应指纹。
//   RF3 无环境泄漏：指纹里不得出现毫秒时间戳、绝对路径、进程 id（与 reproducibility 同一条纪律）。
//   RF4 落盘/读回：sidecar 写入 → 读回逐字段相等；「没有」与「读不动」分得开。
//   RF5 漂移报告：两份面不同时必须点名差异（工具名、插件名、配置键）。
//   RF6 协议形状：`RuntimeFaceStamp`（events 层）与 `src/agent/runtime-face.ts` 的印章逐字段同形。
//   RF8 内核档位：选档确定性、standard=产品缺省、档位进指纹且漂移逐项点名。
//   RF9 事件流可审计：面进 `session_meta_update`（不是 `session_meta`，不抢首行）、回放取最后一次、
//       未记录/读不动/漂移三态分得开、且**不重算工具面**（回放器没有当时的插件运行时，重算必误报）。
//   RF10 模块包面：已进模型面的 SEMA tool 包带内容指纹进印章；内容变了/增删都点名；
//       旧日志（没记模块包面）不折成空数组、不报假的「移除了模块包」。
//   RF11 插件装载状态：`broken`（装载失败、零插件降级）与「本来没插件」都是空清单，
//       必须靠状态位分开；非法值拒读；一侧缺席不报漂移（没记 ≠ 变了）。
//   RF12 模块包账本状态：账本读不动时不写清单（「不知道」≠「没有」）；拒载/失败的包被点名；
//       半残形状（broken + 清单）写入与读取两侧都拒。
//   RF13 MCP 失败面：只记 server 名（错误文本可能带 URL/密钥）；失败与恢复都点名；一侧缺席不报。
//   RF14 内容包注入面：账本读不动不写清单；注入/未注入的包都点名（它改系统提示词正文）。
//   RF15 技能路由面：实际交付字符数与截断读数（丢/只列名）进面；坏读数拒读；一侧缺席不报。
//   RF16 系统附加提示面：自进化/经验注记与 hooks 上下文每轮拼进系统提示词，只记指纹与字数；
//        同字数换块也点名；坏读数拒读；一侧缺席不报；不牵连工具/插件/配置指纹。
//
// 为什么要有这道门：动态加载的前提是「同一份日志回放能看见当时用了哪张面」。指纹不稳、
// 或者把环境事实编进身份，这条前提就静默失效——功能测试全绿，审计面开始说谎。
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildRuntimeFace,
  contentPackStateLabel,
  diffRuntimeFaces,
  parseRuntimeFaceStamp,
  runtimeFaceFromEvents,
  stableFingerprint,
  type RuntimeFaceInput,
} from "../src/agent/runtime-face";
import { faceReportFromEvents, formatFaceReport } from "../src/agent/runtime-face-report";
import { DEFAULT_COMPACTION_CONFIG } from "../src/agent/compaction";
import { buildRuntimeFaceFile, readRuntimeFaceFile, runtimeFaceSettingsOf, writeRuntimeFaceFile } from "../src/main/runtime-face-store";
import {
  KERNEL_PROFILES,
  KERNEL_PROFILE_IDS,
  DEEP_TASK_CHARS,
  kernelProfileFace,
  selectKernelProfile,
  selectKernelProfileDecision,
} from "../src/agent/kernel-profile";

let failures = 0;
let checks = 0;
function check(label: string, cond: boolean, detail = ""): void {
  checks++;
  if (!cond) failures++;
  console.log(`  ${cond ? "✅" : "❌"} ${label}${detail ? " — " + detail : ""}`);
}

const BASE: RuntimeFaceInput = {
  toolNames: ["read_file", "write_file", "run_shell", "grep"],
  plugins: [
    { name: "office-xlsx", fingerprint: "a".repeat(64) },
    { name: "demo", fingerprint: null },
  ],
  settings: { provider: "openai", model: "gpt-5", mode: "default", autoVerify: false },
  appVersion: "0.2.0",
  protocolVersion: 57,
};
const BASE_FACE = buildRuntimeFace(BASE);
/** 事件流里的一条面记录（字面量多带 `runtimeFace` 会撞 `{ type: string }` 的过量属性检查）。 */
const faceEvent = (face: unknown): { type: string; patch: Record<string, never>; runtimeFace: unknown } =>
  ({ type: "session_meta_update", patch: {}, runtimeFace: face });

console.log("[runtime-face-check] 运行时面指纹");

// RF1：稳定
{
  const a = buildRuntimeFace(BASE);
  const b = buildRuntimeFace(BASE);
  check("RF1 同一份面两次算逐字段一致", JSON.stringify(a) === JSON.stringify(b));
  const shuffled: RuntimeFaceInput = {
    ...BASE,
    toolNames: [...BASE.toolNames].reverse(),
    plugins: [...BASE.plugins].reverse(),
  };
  const c = buildRuntimeFace(shuffled);
  check("RF1 输入顺序不影响指纹（工具/插件均排序）", a.toolFace === c.toolFace && a.pluginFace === c.pluginFace);
  check("RF1 工具名清单已排序", JSON.stringify(a.toolNames) === JSON.stringify([...a.toolNames].sort()));
}

// RF2：敏感
{
  const base = buildRuntimeFace(BASE);
  const addTool = buildRuntimeFace({ ...BASE, toolNames: [...BASE.toolNames, "apply_patch"] });
  check("RF2 新增工具 ⇒ 工具面指纹变化", base.toolFace !== addTool.toolFace);
  const dropTool = buildRuntimeFace({ ...BASE, toolNames: BASE.toolNames.slice(1) });
  check("RF2 移除工具 ⇒ 工具面指纹变化", base.toolFace !== dropTool.toolFace);
  const renameTool = buildRuntimeFace({ ...BASE, toolNames: ["read_file", "write_file", "run_shell", "grep2"] });
  check("RF2 改名工具 ⇒ 工具面指纹变化", base.toolFace !== renameTool.toolFace);
  const pluginFp = buildRuntimeFace({
    ...BASE,
    plugins: [{ name: "office-xlsx", fingerprint: "b".repeat(64) }, { name: "demo", fingerprint: null }],
  });
  check("RF2 插件内容指纹变化 ⇒ 插件面指纹变化", base.pluginFace !== pluginFp.pluginFace);
  const pluginName = buildRuntimeFace({
    ...BASE,
    plugins: [{ name: "office-docx", fingerprint: "a".repeat(64) }, { name: "demo", fingerprint: null }],
  });
  check("RF2 插件改名 ⇒ 插件面指纹变化", base.pluginFace !== pluginName.pluginFace);
  const setting = buildRuntimeFace({ ...BASE, settings: { ...BASE.settings, autoVerify: true } });
  check("RF2 配置变化 ⇒ 配置面指纹变化", base.settingsFace !== setting.settingsFace);
  check("RF2 工具变化不牵连插件/配置指纹", base.pluginFace === addTool.pluginFace && base.settingsFace === addTool.settingsFace);
}

// RF3：无环境泄漏
{
  const face = buildRuntimeFace(BASE);
  const blob = JSON.stringify(face);
  check("RF3 不含 13 位毫秒时间戳", !/\b1[0-9]{12}\b/u.test(blob));
  check("RF3 不含绝对路径（/Users、/home、C:\\）", !/(\/Users\/|\/home\/|[A-Za-z]:\\\\)/u.test(blob));
  check("RF3 不含进程 id 形态的键", !/\bpid\b/u.test(blob));
  check("RF3 指纹长度 = 16 位十六进制", /^[0-9a-f]{16}$/u.test(face.toolFace));
  check("RF3 配置值全部是字符串（数字/布尔已归一）", Object.values(face.settings).every((v) => typeof v === "string"));
}

// RF4：落盘/读回
{
  const ws = await mkdtemp(join(tmpdir(), "runtime-face-check-"));
  try {
    const file = buildRuntimeFaceFile("sess-1", BASE, 1_700_000_000_000);
    await writeRuntimeFaceFile(ws, file);
    const read = await readRuntimeFaceFile(ws, "sess-1");
    check("RF4 写入后读回为 ok", read.kind === "ok");
    if (read.kind === "ok") {
      check("RF4 读回面逐字段相等", JSON.stringify(read.file.face) === JSON.stringify(file.face));
    }
    const absent = await readRuntimeFaceFile(ws, "sess-missing");
    check("RF4 没有 sidecar ⇒ absent（不折成空面）", absent.kind === "absent");
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
}

// RF5：漂移报告
{
  const before = buildRuntimeFace(BASE);
  const after = buildRuntimeFace({
    ...BASE,
    toolNames: [...BASE.toolNames, "apply_patch"],
    plugins: [{ name: "office-xlsx", fingerprint: "c".repeat(64) }, { name: "demo", fingerprint: null }],
    settings: { ...BASE.settings, model: "gpt-5-mini" },
    appVersion: "0.2.1",
    protocolVersion: 58,
  });
  const drift = diffRuntimeFaces(before, after);
  const faces = new Set(drift.map((d) => d.face));
  check("RF5 工具差异被点名", faces.has("tool") && drift.some((d) => d.detail.includes("apply_patch")));
  check("RF5 插件差异被点名", faces.has("plugin"));
  check("RF5 配置差异被点名", faces.has("settings") && drift.some((d) => d.detail.includes("model")));
  check("RF5 版本差异被点名", faces.has("app"));
  check("RF5 协议差异被点名", faces.has("protocol"));
  check("RF5 同一份面 ⇒ 零漂移", diffRuntimeFaces(before, buildRuntimeFace(BASE)).length === 0);
}

// RF6：协议形状
{
  const face = buildRuntimeFace(BASE);
  const parsed = parseRuntimeFaceStamp(JSON.parse(JSON.stringify(face)) as unknown);
  check("RF6 印章可被 parseRuntimeFaceStamp 读回", parsed !== null);
  check("RF6 读回后逐字段相等", JSON.stringify(parsed) === JSON.stringify(face));
  check("RF6 坏形状返回 null（不猜）", parseRuntimeFaceStamp({ toolFace: "x" }) === null);
  check("RF6 缺字段返回 null", parseRuntimeFaceStamp({ ...face, toolNames: undefined }) === null);
  check("RF6 stableFingerprint 对同一输入稳定", stableFingerprint({ a: 1, b: [2, 3] }) === stableFingerprint({ b: [2, 3], a: 1 }));
}

// RF7：工具面成本读数（「最省 token」必须可测量）
{
  const withChars = buildRuntimeFace({ ...BASE, toolSpecChars: 12_345 });
  check("RF7 工具面字符数进印章", withChars.toolSpecChars === 12_345);
  check("RF7 字符数不进身份指纹（成本读数 ≠ 身份）", withChars.toolFace === buildRuntimeFace(BASE).toolFace);
  check("RF7 缺席不写字段（不折成 0）", buildRuntimeFace(BASE).toolSpecChars === undefined);
  const drift = diffRuntimeFaces(
    buildRuntimeFace({ ...BASE, toolSpecChars: 1_000 }),
    buildRuntimeFace({ ...BASE, toolSpecChars: 1_400 }),
  );
  check("RF7 字符数变化被点名且带增减量", drift.length === 1 && drift[0]!.detail.includes("+400"));
  check(
    "RF7 一侧缺席不报漂移（没记 ≠ 变少了）",
    diffRuntimeFaces(buildRuntimeFace(BASE), buildRuntimeFace({ ...BASE, toolSpecChars: 1_400 })).length === 0,
  );
}

// RF8：内核档位（运行起点选版）
{
  const task = "把 src/a.ts 的常量改成配置项";
  check("RF8 同一输入两次选档一致", JSON.stringify(selectKernelProfile({ task, mode: "default" })) ===
    JSON.stringify(selectKernelProfile({ task, mode: "default" })));
  const standard = selectKernelProfile({ task, mode: "default" });
  check("RF8 普通任务 ⇒ standard", standard.id === "standard");
  check("RF8 standard 与产品缺省逐项相同（50 步 / 不返修 / 压缩线与缺省同源）",
    standard.maxSteps === 50 && !standard.autoVerifyRepair && !standard.deliveryRepair &&
    standard.compactionRatio === DEFAULT_COMPACTION_CONFIG.ratio);
  check("RF8 显式档位优先于判据", selectKernelProfile({ task, mode: "default", requested: "deep" }).id === "deep");
  check("RF8 质量档固定 deep", selectKernelProfile({ task, mode: "default", quality: true }).id === "deep");
  const autoLean = selectKernelProfile({ task: "解释一下这个函数", mode: "read-only" });
  check("RF8 只读短问答 ⇒ lean，但自动档不收窄工具面", autoLean.id === "lean" && autoLean.toolAllowlist === undefined);
  check("RF8 显式 lean 才收窄工具面",
    (selectKernelProfile({ task, mode: "read-only", requested: "lean" }).toolAllowlist?.length ?? 0) > 0);
  check("RF8 档位里没有 autoVerify 键（收束闸只认用户开关）",
    KERNEL_PROFILE_IDS.every((id) => !Object.hasOwn(KERNEL_PROFILES[id], "autoVerify")));
  const faceOf = (id: "lean" | "standard" | "deep") => buildRuntimeFace({
    ...BASE,
    settings: { ...BASE.settings, ...kernelProfileFace(KERNEL_PROFILES[id]) },
  });
  const drift = diffRuntimeFaces(faceOf("lean"), faceOf("deep"));
  check("RF8 换档 ⇒ 配置面漂移且逐项点名", drift.length === 1 && drift[0]!.detail.includes("kernelMaxSteps"));
  check("RF8 同档两次算 ⇒ 零漂移", diffRuntimeFaces(faceOf("standard"), faceOf("standard")).length === 0);
  // 选档依据：自动档必须能说清「为什么是这一档」，且依据本身不改变任何指纹。
  check("RF8 自动档带依据（普通任务 ⇒ auto:default）",
    selectKernelProfileDecision({ task, mode: "default" }).reason === "auto:default");
  check("RF8 长任务依据是 long-task 而不是 deep-hint（两条判据分得开）",
    selectKernelProfileDecision({ task: "x".repeat(DEEP_TASK_CHARS), mode: "default" }).reason === "auto:long-task");
  check("RF8 显式档位的依据是 explicit",
    selectKernelProfileDecision({ task, mode: "default", requested: "lean" }).reason === "explicit");
  const why = buildRuntimeFace({ ...BASE, kernelReason: "auto:default" });
  check("RF8 选档依据不参与指纹（三个指纹一个不变）",
    why.toolFace === BASE_FACE.toolFace && why.pluginFace === BASE_FACE.pluginFace && why.settingsFace === BASE_FACE.settingsFace);
  check("RF8 选档依据缺席不折成空串", BASE_FACE.kernelReason === undefined);
  check("RF8 选档依据随印章往返", parseRuntimeFaceStamp(JSON.parse(JSON.stringify(why)) as unknown)?.kernelReason === "auto:default");
  // 面里记的是**实发**思考档：模型只收低档时，档位写 high 也必须被夹下来并如实记。
  const s = {
    provider: "deepseek" as const, model: "deepseek-flash", mode: "default" as const, safeMode: "off" as const,
    subagentTools: true, autoVerify: false, actionFusion: false, routingBandit: false,
    routingCascade: false, impactAnalysis: true, webAutoApprove: false,
  };
  check("RF8 面里记档位表原文（没有夹取时）",
    runtimeFaceSettingsOf(s, KERNEL_PROFILES.deep).kernelThinking === "high");
  check("RF8 夹取后记实发值（日志与请求体不分叉）",
    runtimeFaceSettingsOf(s, KERNEL_PROFILES.deep, undefined, "medium").kernelThinking === "medium");
  // 返修开关同一条纪律：面记实际生效值。deep 档在 autoVerify 未开时不得把验证返修写成 true。
  check("RF8 返修开关记实际生效值（档位不能伪造已开的花钱闸）",
    runtimeFaceSettingsOf(s, KERNEL_PROFILES.deep, { autoVerifyRepair: false, deliveryRepair: true })
      .kernelAutoVerifyRepair === false &&
    runtimeFaceSettingsOf(s, KERNEL_PROFILES.deep, { autoVerifyRepair: false, deliveryRepair: true })
      .kernelDeliveryRepair === true);
  check("RF8 质量模式进面（换工具面/强制绿验是一级行为开关，回放要分得出）",
    runtimeFaceSettingsOf(s, KERNEL_PROFILES.deep, { quality: true }).quality === true &&
    runtimeFaceSettingsOf(s, KERNEL_PROFILES.deep, { quality: false }).quality === false);
  check("RF8 压缩线记实际生效值（提前压缩 0.7 压过 standard 缺省时不抄档位表）",
    runtimeFaceSettingsOf(s, KERNEL_PROFILES.standard, { compactionRatio: 0.7 }).kernelCompactionRatio === 0.7);
  check("RF8 联网免批记实际生效值（工作区来源 fail-closed 时面不写 true）",
    runtimeFaceSettingsOf({ ...s, webAutoApprove: true }, KERNEL_PROFILES.standard, { webAutoApprove: false }).webAutoApprove === false);
  check("RF8 plan 模式进面（写入门：开了这一轮改不了盘）",
    runtimeFaceSettingsOf(s, KERNEL_PROFILES.standard, { planRequired: true }).planRequired === true);
  const instrA = runtimeFaceSettingsOf(s, KERNEL_PROFILES.standard, {
    customInstructions: { sha256: "a".repeat(16), chars: 10 },
  });
  const instrB = runtimeFaceSettingsOf(s, KERNEL_PROFILES.standard, {
    customInstructions: { sha256: "b".repeat(16), chars: 10 },
  });
  check("RF8 用户全局指令只记指纹与字符数（正文不进日志）",
    instrA.customInstructionsSha256 === "a".repeat(16) && instrA.customInstructionsChars === 10 &&
    !Object.keys(instrA).some((k) => k.toLowerCase().includes("instruction") && !k.includes("Sha256") && !k.includes("Chars")));
  check("RF8 同长度换指令 ⇒ 配置面变化（只比字符数会把换了内容读成没变）",
    buildRuntimeFace({ toolNames: [], plugins: [], settings: instrA, appVersion: "1", protocolVersion: 1 }).settingsFace !==
    buildRuntimeFace({ toolNames: [], plugins: [], settings: instrB, appVersion: "1", protocolVersion: 1 }).settingsFace);
  // 用户显式思考档：它压过档位表与模型缺省、直接改请求体 ⇒ 面里必须看得见，
  // 否则「同一档位、同一工具面」的两次 run 分不出一次是 high、一次是用户关掉的。
  const userOff = runtimeFaceSettingsOf(s, KERNEL_PROFILES.deep, { thinkingExplicit: "off" });
  check("RF8 用户显式思考档进面（档位表仍记 high，显式档单独一格）",
    userOff.thinkingExplicit === "off" && userOff.kernelThinking === "high");
  check("RF8 显式思考档改变配置面指纹（回放分得出用户关掉了思考）",
    buildRuntimeFace({ toolNames: [], plugins: [], settings: userOff, appVersion: "1", protocolVersion: 1 }).settingsFace !==
    buildRuntimeFace({ toolNames: [], plugins: [], settings: runtimeFaceSettingsOf(s, KERNEL_PROFILES.deep), appVersion: "1", protocolVersion: 1 }).settingsFace);
}

// RF9：面进事件流 + 回放审计（「记了面」必须真的有人读，否则审计能力等于没发货）
{
  const stamp = buildRuntimeFace(BASE);
  const meta = (face: unknown) => ({ type: "session_meta_update", patch: {}, runtimeFace: face });
  const task = { type: "user_message", content: "把常量改成配置项" };
  // 首行必须是任务：面排在它之后（`tests/cli-surface.test.ts` 钉的是同一条产品口径）。
  const log = [task, meta(stamp)];
  const got = runtimeFaceFromEvents(log);
  check("RF9 面写在任务行之后（不抢首行）", log[0]!.type === "user_message" && got.kind === "ok");
  check("RF9 回放取最后一次记录（不是第一条）", (() => {
    const second = buildRuntimeFace({ ...BASE, toolNames: [...BASE.toolNames, "lsp"] });
    const r = runtimeFaceFromEvents([meta(stamp), task, meta(second)]);
    return r.kind === "ok" && r.face.toolNames.includes("lsp") && r.eventId === 3;
  })());
  const cur = { appVersion: BASE.appVersion, protocolVersion: BASE.protocolVersion };
  const same = faceReportFromEvents(log, cur);
  check("RF9 同一面 ⇒ 零漂移，但仍出声（静默等于没查）",
    same.kind === "ok" && same.drifts.length === 0 && formatFaceReport(same, cur).includes("与当前一致"));
  const moved = faceReportFromEvents(log, { appVersion: "9.9.9", protocolVersion: 99 });
  check("RF9 版本/协议变了 ⇒ 逐项点名",
    moved.kind === "ok" && moved.drifts.map((d) => d.face).sort().join(",") === "app,protocol");
  const cfg = faceReportFromEvents(log, { ...cur, settings: { ...BASE.settings, mode: "read-only" } });
  check("RF9 配置面变了 ⇒ 报出哪个键（不是只说一句变了）",
    cfg.kind === "ok" && (cfg.drifts.find((d) => d.face === "settings")?.detail ?? "").includes("mode=default→read-only"));
  check("RF9 不重算工具面（回放器缺当时的插件运行时 ⇒ 重算必误报）",
    faceReportFromEvents(log, cur).kind === "ok" &&
    (faceReportFromEvents(log, cur) as { drifts: { face: string }[] }).drifts.every((d) => d.face !== "tool"));
  check("RF9 未记录 ⇒ absent（不折成空面）", runtimeFaceFromEvents([task]).kind === "absent");
  const bad = runtimeFaceFromEvents([task, meta({ toolFace: 1 })]);
  check("RF9 读不动 ⇒ bad 且带行号", bad.kind === "bad" && bad.eventId === 2);
}

// RF10：模块包面（SEMA bundle 与插件/散装 skill 同样是动态能力，也必须可回放）
{
  const bare = buildRuntimeFace(BASE);
  check("RF10 未传模块包面 ⇒ 不写字段（旧调用方/旧日志零变化）",
    bare.bundleFace === undefined && bare.bundles === undefined);
  const withBundles = (bundles: readonly { name: string; fingerprint?: string | null }[]) =>
    buildRuntimeFace({ ...BASE, bundles });
  const a = withBundles([{ name: "bundle.tool.sum", fingerprint: "a".repeat(64) }]);
  const b = withBundles([{ name: "bundle.tool.sum", fingerprint: "b".repeat(64) }]);
  const order = withBundles([
    { name: "bundle.tool.zeta", fingerprint: "c".repeat(64) },
    { name: "bundle.tool.sum", fingerprint: "a".repeat(64) },
  ]);
  check("RF10 模块包指纹进印章（bundle.<id>@指纹前 16 位）",
    a.bundleFace !== undefined && /^[0-9a-f]{16}$/u.test(a.bundleFace ?? "") &&
    a.bundles?.length === 1 && a.bundles[0] === "bundle.tool.sum@" + "a".repeat(16));
  check("RF10 内容指纹变化 ⇒ 模块包面指纹变化（工具名没变也看得见）",
    a.bundleFace !== b.bundleFace);
  check("RF10 模块包面不牵连工具/插件/配置指纹",
    b.toolFace === a.toolFace && b.pluginFace === a.pluginFace && b.settingsFace === a.settingsFace);
  check("RF10 输入顺序不影响模块包面（清单已排序）",
    JSON.stringify(order.bundles) === JSON.stringify([...order.bundles ?? []].sort()));
  // 同时覆盖内容指纹变化（sum@a→sum@b）与新增（zeta@c）。
  const drift = diffRuntimeFaces(b, order);
  const bundleDrift = drift.find((d) => d.face === "bundle");
  check("RF10 漂移逐条点名：新增与内容变化都带模块包名",
    drift.length === 1 && bundleDrift !== undefined &&
    bundleDrift.detail.includes("bundle.tool.zeta@") &&
    bundleDrift.detail.includes("bundle.tool.sum@" + "a".repeat(16)) &&
    bundleDrift.detail.includes("bundle.tool.sum@" + "b".repeat(16)));
  check("RF10 一侧缺席不报漂移（没记 ≠ 清空）",
    diffRuntimeFaces(bare, a).length === 0 && diffRuntimeFaces(a, bare).length === 0);
  const parsed = parseRuntimeFaceStamp(JSON.parse(JSON.stringify(a)) as unknown);
  check("RF10 带模块包面的印章可读回且逐字段相等",
    parsed !== null && JSON.stringify(parsed) === JSON.stringify(a));
  check("RF10 只有指纹没清单（或反之）拒读（半残形状不猜）",
    parseRuntimeFaceStamp({ ...a, bundles: undefined }) === null &&
    parseRuntimeFaceStamp({ ...a, bundleFace: undefined }) === null);
  check("RF10 缺席指纹按 unrecorded 记（不冒充空串指纹）",
    withBundles([{ name: "bundle.tool.sum", fingerprint: null }]).bundles?.[0] === "bundle.tool.sum@unrecorded");
}

// RF11：插件装载状态
{
  const none = buildRuntimeFace({ ...BASE, plugins: [] });
  const broken = buildRuntimeFace({ ...BASE, plugins: [], pluginState: "broken" });
  const ok = buildRuntimeFace({ ...BASE, plugins: [], pluginState: "ok" });
  check("RF11 失败降级与「本来没插件」清单同为空，但状态位分得开",
    broken.plugins.length === 0 && none.plugins.length === 0 &&
    broken.pluginFace === none.pluginFace && broken.pluginState === "broken" && none.pluginState === undefined);
  check("RF11 状态位往返可读", (() => {
    const parsed = parseRuntimeFaceStamp(JSON.parse(JSON.stringify(broken)) as unknown);
    return parsed !== null && JSON.stringify(parsed) === JSON.stringify(broken);
  })());
  check("RF11 非法状态值拒读（不猜）",
    parseRuntimeFaceStamp({ ...broken, pluginState: "exploded" }) === null &&
    parseRuntimeFaceStamp({ ...broken, pluginState: 1 }) === null);
  const drift = diffRuntimeFaces(broken, ok);
  check("RF11 状态变化被点名（清单没变也看得见）",
    drift.length === 1 && drift[0]!.face === "plugin" && drift[0]!.detail.includes("装载失败"));
  check("RF11 一侧缺席不报漂移（旧日志没记 ≠ 变了）",
    diffRuntimeFaces(none, ok).length === 0 && diffRuntimeFaces(ok, none).length === 0);
  // 回放报告的人读行：装载失败要单独出声，成功时不刷屏。
  const cur = { appVersion: BASE.appVersion, protocolVersion: BASE.protocolVersion };
  const brokenText = formatFaceReport(
    faceReportFromEvents([faceEvent(broken)], cur), cur);
  const okText = formatFaceReport(
    faceReportFromEvents([faceEvent(ok)], cur), cur);
  check("RF11 回放报告在装载失败时点名「零插件降级」",
    brokenText.includes("插件面：装载失败") && brokenText.includes("零插件降级"));
  check("RF11 回放报告在装载正常时不加插件行", !okText.includes("插件面："));
}

// RF12：模块包账本状态与未进面的包
{
  const broken = buildRuntimeFace({ ...BASE, bundleState: "broken" });
  const empty = buildRuntimeFace({ ...BASE, bundleState: "ok", bundles: [] });
  check("RF12 账本读不动 ⇒ 不写清单、状态可读回",
    broken.bundles === undefined && broken.bundleState === "broken" &&
    JSON.stringify(parseRuntimeFaceStamp(JSON.parse(JSON.stringify(broken)) as unknown)) === JSON.stringify(broken));
  check("RF12 账本读不动却写清单 ⇒ 写入拒（不把「不知道」说成「没有」）", (() => {
    try {
      buildRuntimeFace({ ...BASE, bundleState: "broken", bundles: [] });
      return false;
    } catch {
      return true;
    }
  })());
  check("RF12 半残形状读取拒（broken + 清单）",
    parseRuntimeFaceStamp({ ...broken, bundles: [], bundleFace: "x" }) === null &&
    parseRuntimeFaceStamp({ ...broken, bundleState: "exploded" }) === null);
  const skipped = buildRuntimeFace({
    ...BASE, bundleState: "ok", bundles: [],
    bundleSkipped: [
      { name: "bundle.tool.sum", version: "1.0.0", kind: "refused" },
      { name: "bundle.tool.bad", version: "0.2.0", kind: "failed" },
    ],
  });
  check("RF12 未进面的包归一为 id@version:kind（排序）",
    JSON.stringify(skipped.bundleSkipped) === JSON.stringify([
      "bundle.tool.bad@0.2.0:failed",
      "bundle.tool.sum@1.0.0:refused",
    ]));
  const withEmptySkipped = buildRuntimeFace({ ...BASE, bundleState: "ok", bundles: [], bundleSkipped: [] });
  const drift = diffRuntimeFaces(withEmptySkipped, skipped);
  check("RF12 拒载/失败被逐条点名", drift.length === 1 && drift[0]!.detail.includes("bundle.tool.sum@1.0.0:refused") &&
    drift[0]!.detail.includes("bundle.tool.bad@0.2.0:failed"));
  check("RF12 账本状态变化被点名（清单都缺席）",
    diffRuntimeFaces(broken, empty).some((d) => d.detail.includes("账本读不动")));
  const cur = { appVersion: BASE.appVersion, protocolVersion: BASE.protocolVersion };
  const text = formatFaceReport(faceReportFromEvents([faceEvent(broken)], cur), cur);
  check("RF12 回放报告点名「账本读不动」", text.includes("模块包面：账本读不动"));
}

// RF13：MCP 失败面
{
  const ok = buildRuntimeFace({ ...BASE, mcpFailed: [] });
  const failed = buildRuntimeFace({ ...BASE, mcpFailed: ["office/xlsx", "demo/slow"] });
  check("RF13 MCP 失败清单排序去重且往返可读",
    JSON.stringify(failed.mcpFailed) === JSON.stringify(["demo/slow", "office/xlsx"]) &&
    JSON.stringify(parseRuntimeFaceStamp(JSON.parse(JSON.stringify(failed)) as unknown)) === JSON.stringify(failed));
  check("RF13 坏形状拒读（不是字符串数组）", parseRuntimeFaceStamp({ ...failed, mcpFailed: [1] }) === null);
  const drift = diffRuntimeFaces(ok, failed);
  check("RF13 新增失败被点名", drift.length === 1 && drift[0]!.face === "plugin" && drift[0]!.detail.includes("demo/slow"));
  check("RF13 恢复也被点名", diffRuntimeFaces(failed, ok)[0]?.detail.includes("office/xlsx") === true);
  check("RF13 一侧缺席不报（旧日志没记 ≠ 都连上了）", diffRuntimeFaces(buildRuntimeFace(BASE), failed).length === 0);
  const cur = { appVersion: BASE.appVersion, protocolVersion: BASE.protocolVersion };
  const text = formatFaceReport(faceReportFromEvents([faceEvent(failed)], cur), cur);
  check("RF13 回放报告点名连不上的 MCP", text.includes("MCP：连不上") && text.includes("demo/slow"));
}

// RF14：内容包注入面
{
  const broken = buildRuntimeFace({ ...BASE, contentPackState: "broken" });
  const empty = buildRuntimeFace({ ...BASE, contentPackState: "ok", contentPacks: [], contentPacksSkipped: [] });
  check("RF14 账本读不动 ⇒ 不写内容包清单、状态可读回",
    broken.contentPacks === undefined && broken.contentPackState === "broken" &&
    JSON.stringify(parseRuntimeFaceStamp(JSON.parse(JSON.stringify(broken)) as unknown)) === JSON.stringify(broken));
  check("RF14 账本读不动却写清单 ⇒ 写入与读取两侧都拒", (() => {
    let threw = false;
    try { buildRuntimeFace({ ...BASE, contentPackState: "broken", contentPacks: [] }); } catch { threw = true; }
    return threw && parseRuntimeFaceStamp({ ...broken, contentPacks: [] }) === null;
  })());
  const injected = buildRuntimeFace({
    ...BASE, contentPackState: "ok",
    contentPacks: ["pack.a@1.0.0"],
    contentPacksSkipped: ["pack.b@0.2.0"],
  });
  const drift = diffRuntimeFaces(empty, injected).map((d) => d.detail).join("\n");
  check("RF14 注入与未注入的包都被点名", drift.includes("pack.a@1.0.0") && drift.includes("pack.b@0.2.0"));
  check("RF14 账本状态变化被点名（清单都缺席）",
    diffRuntimeFaces(broken, empty).some((d) => d.detail.includes(contentPackStateLabel("broken"))));
  const cur = { appVersion: BASE.appVersion, protocolVersion: BASE.protocolVersion };
  const text = formatFaceReport(faceReportFromEvents([faceEvent(broken)], cur), cur);
  check("RF14 回放报告点名内容包账本读不动", text.includes("内容包：账本读不动"));
}

// RF15：技能路由面（渐进披露的实际交付读数）
{
  const full = buildRuntimeFace({ ...BASE, skillsFace: { chars: 1200, dropped: 0, nameOnly: 0 } });
  const cut = buildRuntimeFace({ ...BASE, skillsFace: { chars: 1536, dropped: 7, nameOnly: 3 } });
  check("RF15 技能路由面往返可读",
    JSON.stringify(parseRuntimeFaceStamp(JSON.parse(JSON.stringify(cut)) as unknown)) === JSON.stringify(cut));
  check("RF15 坏读数拒读（负数 / 缺字段）",
    parseRuntimeFaceStamp({ ...cut, skillsFace: { chars: -1, dropped: 0, nameOnly: 0 } }) === null &&
    parseRuntimeFaceStamp({ ...cut, skillsFace: { chars: 1 } }) === null);
  const drift = diffRuntimeFaces(full, cut);
  check("RF15 截断变化被点名（丢 7 / 只列名 3）",
    drift.length === 1 && drift[0]!.detail.includes("丢 7") && drift[0]!.detail.includes("只列名 3"));
  check("RF15 一侧缺席不报（没记 ≠ 面是空的）", diffRuntimeFaces(buildRuntimeFace(BASE), cut).length === 0);
  check("RF15 技能路由面不牵连工具/插件/配置指纹",
    cut.toolFace === buildRuntimeFace(BASE).toolFace && cut.pluginFace === buildRuntimeFace(BASE).pluginFace &&
    cut.settingsFace === buildRuntimeFace(BASE).settingsFace);
}

// RF16：系统附加提示面（自进化/经验注记 + hooks 上下文）
{
  const a = buildRuntimeFace({ ...BASE, promptExtras: { sha256: "a".repeat(16), chars: 1200 } });
  const b = buildRuntimeFace({ ...BASE, promptExtras: { sha256: "b".repeat(16), chars: 1200 } });
  const cut = buildRuntimeFace({ ...BASE, promptExtras: { sha256: "a".repeat(16), chars: 800 } });
  check("RF16 系统附加提示面往返可读",
    JSON.stringify(parseRuntimeFaceStamp(JSON.parse(JSON.stringify(a)) as unknown)) === JSON.stringify(a));
  check("RF16 坏读数拒读（负字数 / 缺指纹 / 非整数）",
    parseRuntimeFaceStamp({ ...a, promptExtras: { sha256: "a".repeat(16), chars: -1 } }) === null &&
    parseRuntimeFaceStamp({ ...a, promptExtras: { chars: 1 } }) === null &&
    parseRuntimeFaceStamp({ ...a, promptExtras: { sha256: "a".repeat(16), chars: 1.5 } }) === null);
  const sameChars = diffRuntimeFaces(a, b);
  check("RF16 同字数换内容 ⇒ 指纹变化被点名",
    sameChars.length === 1 && sameChars[0]!.detail.includes("系统附加提示") &&
    sameChars[0]!.detail.includes("1200") && sameChars[0]!.detail.includes("a".repeat(16)));
  const shorter = diffRuntimeFaces(a, cut);
  check("RF16 字数变化被点名（1200 → 800）",
    shorter.length === 1 && shorter[0]!.detail.includes("1200") && shorter[0]!.detail.includes("800"));
  check("RF16 一侧缺席不报（旧日志没记 ≠ 变了）", diffRuntimeFaces(buildRuntimeFace(BASE), a).length === 0);
  check("RF16 不牵连工具/插件/配置指纹",
    a.toolFace === BASE_FACE.toolFace && a.pluginFace === BASE_FACE.pluginFace && a.settingsFace === BASE_FACE.settingsFace);
}

console.log(`\n[runtime-face-check] ${String(checks - failures)}/${String(checks)} 通过`);
if (failures > 0) {
  console.error(`[runtime-face-check] ${String(failures)} 条失败`);
  process.exitCode = 1;
}
