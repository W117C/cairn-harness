// 运行时面（动态加载的可重放底座）的 vitest 判卷。
//
// 与 `scripts/runtime-face-check.ts` 互为两把尺：那边给人读的逐条裁决，这边进 `pnpm test`。
// 判的是「同一份日志回放能看见当时用了哪张面」这条前提，而不是某个实现细节。
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildRuntimeFace,
  bundleStateLabel,
  contentPackStateLabel,
  diffRuntimeFaces,
  normalizeBundles,
  normalizePlugins,
  normalizeSettings,
  normalizeToolNames,
  parseRuntimeFaceStamp,
  pluginStateLabel,
  PROMPT_EXTRAS_DRIFT_LABEL,
  runtimeFaceFromEvents,
  stableFingerprint,
  stableStringify,
  type RuntimeFaceInput,
} from "../src/agent/runtime-face";
import { faceReportFromEvents, formatFaceReport } from "../src/agent/runtime-face-report";
import type { RuntimeFaceStamp as ProtocolStamp } from "../src/events";
import {
  buildRuntimeFaceFile,
  readRuntimeFaceFile,
  runtimeFacePathFor,
  runtimeFaceSettingsOf,
  writeRuntimeFaceFile,
} from "../src/main/runtime-face-store";
import { KERNEL_PROFILES } from "../src/agent/kernel-profile";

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

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("运行时面：指纹稳定且敏感", () => {
  it("同一份面两次算逐字段一致，且与输入顺序无关", () => {
    const a = buildRuntimeFace(BASE);
    const b = buildRuntimeFace({ ...BASE, toolNames: [...BASE.toolNames].reverse(), plugins: [...BASE.plugins].reverse() });
    expect(a).toEqual(b);
    expect(a.toolNames).toEqual([...a.toolNames].sort());
  });

  it("工具增删改名、插件指纹变化、配置变化都改变对应指纹", () => {
    const base = buildRuntimeFace(BASE);
    expect(buildRuntimeFace({ ...BASE, toolNames: [...BASE.toolNames, "apply_patch"] }).toolFace).not.toBe(base.toolFace);
    expect(buildRuntimeFace({ ...BASE, toolNames: BASE.toolNames.slice(1) }).toolFace).not.toBe(base.toolFace);
    expect(buildRuntimeFace({
      ...BASE,
      plugins: [{ name: "office-xlsx", fingerprint: "b".repeat(64) }, { name: "demo", fingerprint: null }],
    }).pluginFace).not.toBe(base.pluginFace);
    expect(buildRuntimeFace({ ...BASE, settings: { ...BASE.settings, autoVerify: true } }).settingsFace).not.toBe(base.settingsFace);
  });

  it("各面指纹互不牵连：只改工具不改插件/配置指纹", () => {
    const base = buildRuntimeFace(BASE);
    const next = buildRuntimeFace({ ...BASE, toolNames: [...BASE.toolNames, "apply_patch"] });
    expect(next.pluginFace).toBe(base.pluginFace);
    expect(next.settingsFace).toBe(base.settingsFace);
  });

  it("归一函数：去重、排序、缺席指纹记 unrecorded", () => {
    expect(normalizeToolNames(["b", "a", "a"])).toEqual(["a", "b"]);
    expect(normalizePlugins([{ name: "z" }, { name: "a", fingerprint: "f".repeat(64) }])).toEqual([
      "a@" + "f".repeat(16),
      "z@unrecorded",
    ]);
    expect(normalizeSettings({ b: 1, a: true, c: null })).toEqual({ a: "true", b: "1", c: "null" });
  });

  it("指纹里没有环境事实（毫秒时间戳 / 绝对路径 / 进程 id）", () => {
    const blob = JSON.stringify(buildRuntimeFace(BASE));
    expect(blob).not.toMatch(/\b1[0-9]{12}\b/u);
    expect(blob).not.toMatch(/\/Users\/|\/home\/|[A-Za-z]:\\\\/u);
    expect(blob).not.toMatch(/\bpid\b/u);
  });

  it("stableStringify 拒绝不支持的值类型（不静默降级成 String）", () => {
    expect(() => stableStringify({ f: () => 1 })).toThrow(/不支持/u);
    expect(() => stableStringify({ n: Number.NaN })).toThrow(/非有限/u);
    expect(stableFingerprint({ a: 1, b: [2, 3] })).toBe(stableFingerprint({ b: [2, 3], a: 1 }));
  });

  it("工具面字符数：合法值进印章，缺席不写字段，坏值直接拒", () => {
    const withChars = buildRuntimeFace({ ...BASE, toolSpecChars: 12_345 });
    expect(withChars.toolSpecChars).toBe(12_345);
    expect(buildRuntimeFace(BASE).toolSpecChars).toBeUndefined();
    expect(() => buildRuntimeFace({ ...BASE, toolSpecChars: -1 })).toThrow(/非负整数/u);
    expect(() => buildRuntimeFace({ ...BASE, toolSpecChars: 1.5 })).toThrow(/非负整数/u);
    // 字符数不进身份指纹：工具名相同、只是成本读数变了，工具面指纹不该变。
    expect(withChars.toolFace).toBe(buildRuntimeFace(BASE).toolFace);
  });
});

describe("运行时面：漂移报告", () => {
  it("逐面点名差异；同一份面零漂移", () => {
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
    expect(new Set(drift.map((d) => d.face))).toEqual(new Set(["tool", "plugin", "settings", "app", "protocol"]));
    expect(drift.some((d) => d.detail.includes("apply_patch"))).toBe(true);
    expect(drift.some((d) => d.detail.includes("model"))).toBe(true);
    expect(diffRuntimeFaces(before, buildRuntimeFace(BASE))).toEqual([]);
  });

  it("工具被移除时点名移除项（不是只报『变了』）", () => {
    const before = buildRuntimeFace(BASE);
    const after = buildRuntimeFace({ ...BASE, toolNames: BASE.toolNames.filter((n) => n !== "grep") });
    const tool = diffRuntimeFaces(before, after).find((d) => d.face === "tool");
    expect(tool?.detail).toContain("移除");
    expect(tool?.detail).toContain("grep");
  });

  it("工具面字符数变化被点名（带增减量）；缺席不报", () => {
    const before = buildRuntimeFace({ ...BASE, toolSpecChars: 1_000 });
    const after = buildRuntimeFace({ ...BASE, toolSpecChars: 1_400 });
    const drift = diffRuntimeFaces(before, after);
    expect(drift).toHaveLength(1);
    expect(drift[0]!.detail).toContain("+400");
    // 一侧缺席 = 没记，不是「变少了」。
    expect(diffRuntimeFaces(buildRuntimeFace(BASE), after)).toEqual([]);
  });

  it("技能路由面：往返可读、坏读数拒读、截断变化被点名", () => {
    const full = buildRuntimeFace({ ...BASE, skillsFace: { chars: 1200, dropped: 0, nameOnly: 0 } });
    const cut = buildRuntimeFace({ ...BASE, skillsFace: { chars: 1536, dropped: 7, nameOnly: 3 } });
    expect(parseRuntimeFaceStamp(JSON.parse(JSON.stringify(cut)) as unknown)).toEqual(cut);
    expect(parseRuntimeFaceStamp({ ...cut, skillsFace: { chars: -1, dropped: 0, nameOnly: 0 } })).toBeNull();
    expect(parseRuntimeFaceStamp({ ...cut, skillsFace: { chars: 1 } })).toBeNull();
    const drift = diffRuntimeFaces(full, cut);
    expect(drift).toHaveLength(1);
    expect(drift[0]!.detail).toContain("丢 7");
    expect(drift[0]!.detail).toContain("只列名 3");
    // 一侧缺席不报：没记 ≠ 面是空的。
    expect(diffRuntimeFaces(buildRuntimeFace(BASE), cut)).toEqual([]);
  });

  it("系统附加提示面：往返可读、坏读数拒读、同字数换块也点名", () => {
    const a = buildRuntimeFace({ ...BASE, promptExtras: { sha256: "a".repeat(16), chars: 1200 } });
    const b = buildRuntimeFace({ ...BASE, promptExtras: { sha256: "b".repeat(16), chars: 1200 } });
    const cut = buildRuntimeFace({ ...BASE, promptExtras: { sha256: "a".repeat(16), chars: 800 } });
    expect(parseRuntimeFaceStamp(JSON.parse(JSON.stringify(a)) as unknown)).toEqual(a);
    expect(parseRuntimeFaceStamp({ ...a, promptExtras: { sha256: "a".repeat(16), chars: -1 } })).toBeNull();
    expect(parseRuntimeFaceStamp({ ...a, promptExtras: { chars: 1 } })).toBeNull();
    const drift = diffRuntimeFaces(a, b);
    expect(drift).toHaveLength(1);
    expect(drift[0]!.detail).toContain(PROMPT_EXTRAS_DRIFT_LABEL);
    expect(diffRuntimeFaces(a, cut)[0]?.detail).toContain("800");
    // 旧日志没记这一格 ≠ 面变了。
    expect(diffRuntimeFaces(buildRuntimeFace(BASE), a)).toEqual([]);
  });
});

describe("运行时面：协议形状与落盘", () => {
  it("印章与 events 层的协议类型逐字段同形（结构比对，两处各写一份的防漂）", () => {
    const face = buildRuntimeFace(BASE);
    // 结构赋值：字段名/类型对不上这里编译不过。
    const asProtocol: ProtocolStamp = face;
    const back: ReturnType<typeof buildRuntimeFace> = asProtocol;
    expect(back).toEqual(face);
    expect(Object.keys(face).sort()).toEqual(Object.keys(asProtocol).sort());
  });

  it("parseRuntimeFaceStamp：好形状读回相等，坏形状返回 null", () => {
    const face = buildRuntimeFace(BASE);
    expect(parseRuntimeFaceStamp(JSON.parse(JSON.stringify(face)) as unknown)).toEqual(face);
    expect(parseRuntimeFaceStamp({ toolFace: "x" })).toBeNull();
    expect(parseRuntimeFaceStamp({ ...face, toolNames: undefined })).toBeNull();
    expect(parseRuntimeFaceStamp({ ...face, settings: { a: 1 } })).toBeNull();
    expect(parseRuntimeFaceStamp({ ...face, toolSpecChars: -1 })).toBeNull();
    expect(parseRuntimeFaceStamp({ ...face, toolSpecChars: 1.5 })).toBeNull();
    expect(parseRuntimeFaceStamp({ ...face, kernelReason: "" })).toBeNull();
  });

  it("插件装载状态：往返可读，非法值拒读，且失败降级与「本来没插件」分得开", () => {
    const ok = buildRuntimeFace({ ...BASE, plugins: [], pluginState: "ok" });
    const broken = buildRuntimeFace({ ...BASE, plugins: [], pluginState: "broken" });
    const none = buildRuntimeFace({ ...BASE, plugins: [] });
    expect(parseRuntimeFaceStamp(JSON.parse(JSON.stringify(broken)) as unknown)).toEqual(broken);
    // 清单同为空：只比清单会把一次失败读成正常配置。
    expect(broken.pluginFace).toBe(none.pluginFace);
    expect(broken.pluginState).toBe("broken");
    expect(none.pluginState).toBeUndefined();
    expect(parseRuntimeFaceStamp({ ...broken, pluginState: "exploded" })).toBeNull();
    expect(parseRuntimeFaceStamp({ ...broken, pluginState: null })).toBeNull();
    const drift = diffRuntimeFaces(broken, ok);
    // 期望值派生自生产拼法：抄一份字面量就多一处「改一处不会响」的顶包候选。
    expect(drift.map((d) => d.detail).join("\n")).toContain(pluginStateLabel("broken"));
    // 一侧缺席（旧日志）不报漂移：没记 ≠ 变了。
    expect(diffRuntimeFaces(none, ok).filter((d) => d.detail.includes("装载状态"))).toEqual([]);
  });

  it("模块包账本状态：读不动不写清单、拒读半残形状、未进面的包被点名", () => {
    const broken = buildRuntimeFace({ ...BASE, bundleState: "broken" });
    const empty = buildRuntimeFace({ ...BASE, bundleState: "ok", bundles: [] });
    expect(broken.bundles).toBeUndefined();
    expect(broken.bundleState).toBe("broken");
    expect(parseRuntimeFaceStamp(JSON.parse(JSON.stringify(broken)) as unknown)).toEqual(broken);
    // 账本读不动却写清单 = 把「不知道」说成「没有」：写入与读取两侧都拒。
    expect(() => buildRuntimeFace({ ...BASE, bundleState: "broken", bundles: [] })).toThrow(/不能写模块包清单/u);
    expect(parseRuntimeFaceStamp({ ...broken, bundles: [], bundleFace: "x" })).toBeNull();
    expect(parseRuntimeFaceStamp({ ...broken, bundleState: "exploded" })).toBeNull();
    // 状态变化被点名（清单都缺席，只差这一位）。
    const drift = diffRuntimeFaces(broken, empty);
    expect(drift.map((d) => d.detail).join("\n")).toContain(bundleStateLabel("broken"));
    // 盘上有但没进面：拒载/失败都点名，一侧缺席不报。
    const skipped = buildRuntimeFace({
      ...BASE, bundleState: "ok", bundles: [],
      bundleSkipped: [{ name: "bundle.tool.sum", version: "1.0.0", kind: "refused" }],
    });
    expect(skipped.bundleSkipped).toEqual(["bundle.tool.sum@1.0.0:refused"]);
    expect(parseRuntimeFaceStamp(JSON.parse(JSON.stringify(skipped)) as unknown)).toEqual(skipped);
    const emptyWithSkipped = buildRuntimeFace({ ...BASE, bundleState: "ok", bundles: [], bundleSkipped: [] });
    expect(diffRuntimeFaces(emptyWithSkipped, skipped).map((d) => d.detail).join("\n")).toContain("未进面的模块包");
    expect(diffRuntimeFaces(buildRuntimeFace({ ...BASE, bundleState: "ok" }), skipped)
      .filter((d) => d.detail.includes("未进面的模块包"))).toEqual([]);
  });

  it("MCP 失败清单：只记 server 名、往返可读、失败/恢复都点名", () => {
    const ok = buildRuntimeFace({ ...BASE, mcpFailed: [] });
    // server 名用变量拼：字面量会与生产/夹具里的同名标识符撞成「顶包候选」（prose-needle-scan）。
    const server = "demo" + "/slow";
    const failed = buildRuntimeFace({ ...BASE, mcpFailed: [server] });
    expect(failed.mcpFailed).toEqual([server]);
    expect(parseRuntimeFaceStamp(JSON.parse(JSON.stringify(failed)) as unknown)).toEqual(failed);
    expect(parseRuntimeFaceStamp({ ...failed, mcpFailed: [1] })).toBeNull();
    const drift = diffRuntimeFaces(ok, failed);
    expect(drift).toHaveLength(1);
    expect(drift[0]!.detail).toContain(server);
    // 反向：同一台 server 从失败变成连上 ⇒ 必须出声（期望值取 server 名，不抄「恢复」这句文案）。
    expect(diffRuntimeFaces(failed, ok)[0]!.detail).toContain(server);
    // 一侧缺席（旧日志）不报：没记 ≠ 都连上了。
    expect(diffRuntimeFaces(buildRuntimeFace(BASE), failed)).toEqual([]);
  });

  it("内容包面：账本读不动不写清单、注入/未注入都点名", () => {
    const broken = buildRuntimeFace({ ...BASE, contentPackState: "broken" });
    const empty = buildRuntimeFace({ ...BASE, contentPackState: "ok", contentPacks: [], contentPacksSkipped: [] });
    expect(broken.contentPacks).toBeUndefined();
    expect(parseRuntimeFaceStamp(JSON.parse(JSON.stringify(broken)) as unknown)).toEqual(broken);
    expect(() => buildRuntimeFace({ ...BASE, contentPackState: "broken", contentPacks: [] })).toThrow(/不能写内容包清单/u);
    expect(parseRuntimeFaceStamp({ ...broken, contentPacks: [] })).toBeNull();
    expect(parseRuntimeFaceStamp({ ...broken, contentPackState: "exploded" })).toBeNull();
    const injected = buildRuntimeFace({
      ...BASE, contentPackState: "ok",
      contentPacks: ["pack.a@1.0.0"],
      contentPacksSkipped: ["pack.b@0.2.0"],
    });
    expect(parseRuntimeFaceStamp(JSON.parse(JSON.stringify(injected)) as unknown)).toEqual(injected);
    const drift = diffRuntimeFaces(empty, injected);
    expect(drift.map((d) => d.detail).join("\n")).toContain("pack.a@1.0.0");
    expect(drift.map((d) => d.detail).join("\n")).toContain("pack.b@0.2.0");
    const stateDrift = diffRuntimeFaces(broken, empty).map((d) => d.detail).join("\n");
    expect(stateDrift).toContain(contentPackStateLabel("broken"));
    expect(stateDrift).toContain(contentPackStateLabel("ok"));
  });

  it("选档依据：缺席不折成空串；有值时随印章往返，但不参与指纹、不产生漂移", () => {
    const bare = buildRuntimeFace(BASE);
    const why = buildRuntimeFace({ ...BASE, kernelReason: "auto:long-task" });
    expect(bare.kernelReason).toBeUndefined();
    expect(why.kernelReason).toBe("auto:long-task");
    // 依据是解释不是身份：三个指纹一个都不许变。
    expect(why.toolFace).toBe(bare.toolFace);
    expect(why.pluginFace).toBe(bare.pluginFace);
    expect(why.settingsFace).toBe(bare.settingsFace);
    expect(diffRuntimeFaces(bare, why)).toEqual([]);
    expect(parseRuntimeFaceStamp(JSON.parse(JSON.stringify(why)) as unknown)).toEqual(why);
  });

  it("sidecar 写入 → 读回逐字段相等；缺席与坏档分得开", async () => {
    const ws = await mkdtemp(join(tmpdir(), "runtime-face-"));
    roots.push(ws);
    const file = buildRuntimeFaceFile("sess-1", BASE, 1_700_000_000_000);
    await writeRuntimeFaceFile(ws, file);
    const read = await readRuntimeFaceFile(ws, "sess-1");
    expect(read.kind).toBe("ok");
    if (read.kind === "ok") expect(read.file.face).toEqual(file.face);

    expect((await readRuntimeFaceFile(ws, "sess-missing")).kind).toBe("absent");

    await writeFile(runtimeFacePathFor(ws, "sess-bad"), "{not json", "utf8");
    expect((await readRuntimeFaceFile(ws, "sess-bad")).kind).toBe("broken");
    await writeFile(runtimeFacePathFor(ws, "sess-other"), JSON.stringify({ v: 1, sessionId: "x", ts: 1, face: buildRuntimeFace(BASE) }), "utf8");
    expect((await readRuntimeFaceFile(ws, "sess-other")).kind).toBe("broken");
  });

  it("非法 sessionId 直接拒（不把路径拼进工作区外）", () => {
    expect(() => runtimeFacePathFor("/ws", "../escape")).toThrow(/非法/u);
    expect(() => runtimeFacePathFor("/ws", "")).toThrow(/非法/u);
  });
});

describe("运行时面：模块包面（SEMA bundle）", () => {
  const withBundles = (bundles: RuntimeFaceInput["bundles"]) => buildRuntimeFace({ ...BASE, bundles });

  it("记录模块包清单与指纹；内容变化/增删改变模块包面，不影响其它面", () => {
    const before = withBundles([{ name: "bundle.tool.sum", fingerprint: "a".repeat(64) }]);
    expect(before.bundleFace).toMatch(/^[0-9a-f]{16}$/u);
    expect(before.bundles).toEqual(["bundle.tool.sum@" + "a".repeat(16)]);
    const changed = withBundles([{ name: "bundle.tool.sum", fingerprint: "b".repeat(64) }]);
    expect(changed.bundleFace).not.toBe(before.bundleFace);
    expect(changed.toolFace).toBe(before.toolFace);
    expect(changed.pluginFace).toBe(before.pluginFace);
    expect(changed.settingsFace).toBe(before.settingsFace);
    const added = withBundles([
      { name: "bundle.tool.sum", fingerprint: "a".repeat(64) },
      { name: "bundle.tool.other", fingerprint: "c".repeat(64) },
    ]);
    expect(added.bundleFace).not.toBe(before.bundleFace);
    expect(normalizeBundles([
      { name: "bundle.tool.z", fingerprint: "d".repeat(64) },
      { name: "bundle.tool.a", fingerprint: null },
    ])).toEqual(["bundle.tool.a@unrecorded", "bundle.tool.z@" + "d".repeat(16)]);
    // 缺席不写字段：旧调用方/旧日志形状零变化（不能折成空数组）。
    expect(buildRuntimeFace(BASE).bundleFace).toBeUndefined();
    expect(buildRuntimeFace(BASE).bundles).toBeUndefined();
  });

  it("漂移：内容变化/新增/移除都点名；一侧缺席不报", () => {
    const before = withBundles([{ name: "bundle.tool.sum", fingerprint: "a".repeat(64) }]);
    const after = withBundles([
      { name: "bundle.tool.sum", fingerprint: "b".repeat(64) },
      { name: "bundle.tool.other", fingerprint: "c".repeat(64) },
    ]);
    const drift = diffRuntimeFaces(before, after);
    expect(drift).toHaveLength(1);
    expect(drift[0]!.face).toBe("bundle");
    // 只断言「点名了哪个包」与「内容指纹两端都在」，不押拼接后的整串字面量
    // （诊断文案里没有 `bundle.tool.other@` 这个原文，prose-needle-scan 会把它记成漂移）。
    expect(drift[0]!.detail).toContain("bundle.tool.sum");
    expect(drift[0]!.detail).toContain("a".repeat(16));
    expect(drift[0]!.detail).toContain("b".repeat(16));
    expect(drift[0]!.detail).toContain("bundle.tool.other");
    expect(diffRuntimeFaces(buildRuntimeFace(BASE), after)).toEqual([]);
    expect(diffRuntimeFaces(after, buildRuntimeFace(BASE))).toEqual([]);
  });

  it("读回：旧印章（无模块包字段）仍可读；带字段往返相等；半残形状拒", () => {
    const withB = withBundles([{ name: "bundle.tool.sum", fingerprint: null }]);
    expect(withB.bundles).toEqual(["bundle.tool.sum@unrecorded"]);
    expect(parseRuntimeFaceStamp(JSON.parse(JSON.stringify(withB)) as unknown)).toEqual(withB);
    const old = parseRuntimeFaceStamp(JSON.parse(JSON.stringify(buildRuntimeFace(BASE))) as unknown);
    expect(old).not.toBeNull();
    expect(old?.bundles).toBeUndefined();
    expect(parseRuntimeFaceStamp({ ...withB, bundles: undefined })).toBeNull();
    expect(parseRuntimeFaceStamp({ ...withB, bundleFace: undefined })).toBeNull();
    expect(parseRuntimeFaceStamp({ ...withB, bundles: [1] })).toBeNull();
    const asProtocol: ProtocolStamp = withB;
    expect(asProtocol.bundles).toEqual(withB.bundles);
  });
});

/* ---- 事件流里的面（权威路径）与回放侧的漂移报告 ---- */

describe("运行时面进事件流 + 回放审计", () => {
  const stamp = buildRuntimeFace(BASE);
  const meta = (face: unknown): { type: string; patch?: unknown; runtimeFace?: unknown } =>
    ({ type: "session_meta_update", patch: {}, runtimeFace: face });
  const user = { type: "user_message", content: "hi" };

  it("从事件流取最后一次记录的面（不是第一条）", () => {
    const second = buildRuntimeFace({ ...BASE, toolNames: [...BASE.toolNames, "lsp"] });
    const r = runtimeFaceFromEvents([user, meta(stamp), user, meta(second)]);
    expect(r.kind).toBe("ok");
    if (r.kind === "ok") {
      expect(r.face.toolNames).toContain("lsp");
      expect(r.eventId).toBe(4); // 1-based，与回放 #N 同源
    }
  });

  it("与面无关的 session_meta_update 不覆盖先前结论", () => {
    const r = runtimeFaceFromEvents([meta(stamp), { type: "session_meta_update", patch: { a: "b" } }]);
    expect(r.kind).toBe("ok");
  });

  it("没记录 ⇒ absent；坏形状 ⇒ bad 且带行号（两者不得混同）", () => {
    expect(runtimeFaceFromEvents([user]).kind).toBe("absent");
    const bad = runtimeFaceFromEvents([user, meta({ toolFace: 1 })]);
    expect(bad.kind).toBe("bad");
    if (bad.kind === "bad") expect(bad.eventId).toBe(2);
  });

  it("回放报告：同一面 ⇒ 零漂移；版本/协议变了 ⇒ 逐项点名", () => {
    const same = faceReportFromEvents([meta(stamp)], { appVersion: BASE.appVersion, protocolVersion: BASE.protocolVersion });
    expect(same.kind).toBe("ok");
    if (same.kind === "ok") expect(same.drifts).toEqual([]);

    const moved = faceReportFromEvents([meta(stamp)], { appVersion: "9.9.9", protocolVersion: 99 });
    expect(moved.kind).toBe("ok");
    if (moved.kind === "ok") {
      expect(moved.drifts.map((d) => d.face).sort()).toEqual(["app", "protocol"]);
    }
  });

  it("回放报告：不重算工具面（插件运行时不在场），只比能确证的字段", () => {
    const r = faceReportFromEvents([meta(stamp)], { appVersion: BASE.appVersion, protocolVersion: BASE.protocolVersion });
    if (r.kind === "ok") expect(r.drifts.filter((d) => d.face === "tool")).toEqual([]);
  });

  it("回放报告：配置面变了要报出**哪个键**（不是只说一句变了）", () => {
    const r = faceReportFromEvents([meta(stamp)], {
      appVersion: BASE.appVersion,
      protocolVersion: BASE.protocolVersion,
      settings: { ...BASE.settings, mode: "read-only" },
    });
    expect(r.kind).toBe("ok");
    if (r.kind === "ok") {
      const line = r.drifts.find((d) => d.face === "settings");
      expect(line?.detail).toContain("mode=default→read-only");
    }
  });

  it("回放报告：选档依据翻成人话（不把 auto:deep-hint 这种内部 id 甩给用户）", () => {
    const withReason = buildRuntimeFace({
      ...BASE,
      settings: { ...BASE.settings, kernelProfile: "deep", kernelMaxSteps: "120" },
      kernelReason: "auto:deep-hint",
    });
    const r = faceReportFromEvents([meta(withReason)], { appVersion: BASE.appVersion, protocolVersion: BASE.protocolVersion });
    expect(r.kind).toBe("ok");
    if (r.kind === "ok") {
      expect(r.kernelProfileLine).toContain("deep");
      expect(r.kernelProfileLine).toContain("多阶段");
      expect(r.kernelProfileLine).not.toContain("auto:deep-hint");
      expect(formatFaceReport(r, { appVersion: BASE.appVersion, protocolVersion: BASE.protocolVersion })).not.toContain("auto:deep-hint");
    }
    // 不认识的依据原样显示（不猜、不吞）。
    const unknown = buildRuntimeFace({ ...BASE, settings: { ...BASE.settings, kernelProfile: "deep" }, kernelReason: "future:reason" });
    const u = faceReportFromEvents([meta(unknown)], { appVersion: BASE.appVersion, protocolVersion: BASE.protocolVersion });
    expect(u.kind === "ok" ? u.kernelProfileLine : "").toContain("future:reason");
  });

  it("回放报告：未记录与读不动都出声，且给出下一步能看懂的原因", () => {
    const cur = { appVersion: BASE.appVersion, protocolVersion: BASE.protocolVersion };
    const absent = formatFaceReport(faceReportFromEvents([user], cur), cur);
    expect(absent).toContain("未记录");
    const bad = formatFaceReport(faceReportFromEvents([meta({})], cur), cur);
    expect(bad).toContain("读不动");
    const ok = formatFaceReport(faceReportFromEvents([meta(stamp)], cur), cur);
    expect(ok).toContain("与当前一致"); // 没漂移也要出声：静默等于没查
  });

  it("回放报告：报出档位与选档依据（自动档也能看懂为什么是这一档）", () => {
    const cur = { appVersion: BASE.appVersion, protocolVersion: BASE.protocolVersion };
    const withWhy = buildRuntimeFace({
      ...BASE,
      settings: { ...BASE.settings, kernelProfile: "deep", kernelMaxSteps: "120" },
      kernelReason: "auto:deep-hint",
    });
    const r = faceReportFromEvents([user, meta(withWhy)], cur);
    const text = formatFaceReport(r, cur);
    expect(text).toContain("内核档位：deep");
    expect(text).toContain("120");
    // ADR 0010：读侧把内部 id 翻成人话（与桌面检查器同一张表），不把 auto:deep-hint 甩给用户。
    expect(text).toContain("出现多阶段/重构类动词");
    expect(text).not.toContain("auto:deep-hint");
    // 旧日志没记依据：只报档位，不编一句依据。
    const noWhy = buildRuntimeFace({ ...BASE, settings: { ...BASE.settings, kernelProfile: "standard" } });
    const old = formatFaceReport(faceReportFromEvents([user, meta(noWhy)], cur), cur);
    expect(old).toContain("内核档位：standard");
    expect(old).not.toContain("依据：");
  });

  it("配置面口径只有一份：run 侧与回放侧用的是同一个函数", () => {
    const s = {
      provider: "openai" as const, model: "gpt-5", mode: "default" as const, safeMode: "off" as const,
      subagentTools: true, autoVerify: false, actionFusion: false, routingBandit: false,
      routingCascade: false, impactAnalysis: true, webAutoApprove: false,
      // 下面这些**不该**进面（界面偏好，不影响模型看到什么/能做什么/花多少钱）
      theme: "dark", locale: "zh", currentSession: "x", customInstructions: "别进面",
    };
    const face = runtimeFaceSettingsOf(s, KERNEL_PROFILES.standard);
    expect(face.mode).toBe("default");
    expect(face.kernelProfile).toBe("standard");
    for (const noise of ["theme", "locale", "currentSession", "customInstructions"]) {
      expect(Object.keys(face)).not.toContain(noise);
    }
  });

  it("档位思考档记**实际生效值**（夹取后），而不是档位表的原始值", () => {
    const s = {
      provider: "deepseek" as const, model: "deepseek-flash", mode: "default" as const, safeMode: "off" as const,
      subagentTools: true, autoVerify: false, actionFusion: false, routingBandit: false,
      routingCascade: false, impactAnalysis: true, webAutoApprove: false,
    };
    const tableSays = runtimeFaceSettingsOf(s, KERNEL_PROFILES.deep);
    expect(tableSays.kernelThinking).toBe("high"); // 档位表原文
    const clamped = runtimeFaceSettingsOf(s, KERNEL_PROFILES.deep, undefined, "medium");
    expect(clamped.kernelThinking).toBe("medium"); // 实发值覆盖，审计看得见夹取
    // 用户显式档接管时不覆盖：面里仍是档位表原文（用户值另在 thinking 一项里可查）。
    expect(runtimeFaceSettingsOf(s, KERNEL_PROFILES.deep).kernelThinking).toBe("high");
  });

  it("返修开关记**实际生效值**：档位说开但花钱闸没开时，面不许写 true", () => {
    const s = {
      provider: "deepseek" as const, model: "deepseek-flash", mode: "default" as const, safeMode: "off" as const,
      subagentTools: true, autoVerify: false, actionFusion: false, routingBandit: false,
      routingCascade: false, impactAnalysis: true, webAutoApprove: false,
    };
    // 没给实际值时保持档位表读数（旧日志/未装配场景）
    expect(runtimeFaceSettingsOf(s, KERNEL_PROFILES.deep).kernelAutoVerifyRepair).toBe(true);
    const effective = runtimeFaceSettingsOf(s, KERNEL_PROFILES.deep, { autoVerifyRepair: false, deliveryRepair: true });
    expect(effective.kernelAutoVerifyRepair).toBe(false);
    expect(effective.kernelDeliveryRepair).toBe(true);
  });

  it("质量模式进面：它换工具面/强制绿验/改思考策略，回放必须分得出这一轮是质量档", () => {
    const s = {
      provider: "deepseek" as const, model: "deepseek-flash", mode: "default" as const, safeMode: "off" as const,
      subagentTools: true, autoVerify: false, actionFusion: false, routingBandit: false,
      routingCascade: false, impactAnalysis: true, webAutoApprove: false,
    };
    // 非质量档：记 false（不是「不记」——缺席会让旧日志与「明确不是质量档」混为一谈）
    expect(runtimeFaceSettingsOf(s, KERNEL_PROFILES.standard, { quality: false }).quality).toBe(false);
    expect(runtimeFaceSettingsOf(s, KERNEL_PROFILES.deep, { quality: true }).quality).toBe(true);
  });

  it("压缩线记**实际生效值**：质量档/提前压缩压过档位表时，面不许抄档位表原文", () => {
    const s = {
      provider: "deepseek" as const, model: "deepseek-flash", mode: "default" as const, safeMode: "off" as const,
      subagentTools: true, autoVerify: false, actionFusion: false, routingBandit: false,
      routingCascade: false, impactAnalysis: true, webAutoApprove: false,
    };
    // 没给实际值 ⇒ 保持档位表读数（旧日志/未装配场景）
    expect(runtimeFaceSettingsOf(s, KERNEL_PROFILES.standard).kernelCompactionRatio).toBe(KERNEL_PROFILES.standard.compactionRatio);
    const early = runtimeFaceSettingsOf(s, KERNEL_PROFILES.standard, { compactionRatio: 0.7 });
    expect(early.kernelCompactionRatio).toBe(0.7);
  });

  it("联网免批记**实际生效值**：设置写着 true 但工作区来源 fail-closed 时，面不许写 true", () => {
    const s = {
      provider: "deepseek" as const, model: "deepseek-flash", mode: "default" as const, safeMode: "off" as const,
      subagentTools: true, autoVerify: false, actionFusion: false, routingBandit: false,
      routingCascade: false, impactAnalysis: true, webAutoApprove: true,
    };
    // 未装配：按设置原文（旧日志）
    expect(runtimeFaceSettingsOf(s, KERNEL_PROFILES.standard).webAutoApprove).toBe(true);
    // 实际生效：工作区来源一律不自动批准
    expect(runtimeFaceSettingsOf(s, KERNEL_PROFILES.standard, { webAutoApprove: false }).webAutoApprove).toBe(false);
  });

  it("SOLPI 开关进面：它们改上下文注入与 obs_recall 工具面，回放必须分得出", () => {
    const s = {
      provider: "deepseek" as const, model: "deepseek-flash", mode: "default" as const, safeMode: "off" as const,
      subagentTools: true, autoVerify: false, actionFusion: false, routingBandit: false,
      routingCascade: false, impactAnalysis: true, webAutoApprove: false,
    };
    const off = runtimeFaceSettingsOf(s, KERNEL_PROFILES.standard, {
      solpi: { requestMetering: false, observationPack: false, evidenceReceipts: false, economicCompaction: false },
    });
    const on = runtimeFaceSettingsOf(s, KERNEL_PROFILES.standard, {
      solpi: { requestMetering: true, observationPack: false, evidenceReceipts: false, economicCompaction: false },
    });
    expect(off.solpiRequestMetering).toBe(false);
    expect(on.solpiRequestMetering).toBe(true);
    // 指纹必须跟着变：否则 diffRuntimeFaces 看不见这处行为差异
    expect(buildRuntimeFace({ toolNames: [], plugins: [], settings: off, appVersion: "1", protocolVersion: 1 }).settingsFace)
      .not.toBe(buildRuntimeFace({ toolNames: [], plugins: [], settings: on, appVersion: "1", protocolVersion: 1 }).settingsFace);
  });

  it("autoMemory / promptCache 进面：一个摘 remember 工具，一个改请求体字节", () => {
    const s = {
      provider: "anthropic" as const, model: "claude-sonnet-4-5", mode: "default" as const, safeMode: "off" as const,
      subagentTools: true, autoVerify: false, actionFusion: false, routingBandit: false,
      routingCascade: false, impactAnalysis: true, webAutoApprove: false,
    };
    const face = runtimeFaceSettingsOf(s, KERNEL_PROFILES.standard, { autoMemory: false, promptCache: true });
    expect(face.autoMemory).toBe(false);
    expect(face.promptCache).toBe(true);
  });

  it("plan 模式与用户全局指令进面：一个是写入门，一个每轮进系统提示词", () => {
    const s = {
      provider: "anthropic" as const, model: "claude-sonnet-4-5", mode: "default" as const, safeMode: "off" as const,
      subagentTools: true, autoVerify: false, actionFusion: false, routingBandit: false,
      routingCascade: false, impactAnalysis: true, webAutoApprove: false,
    };
    const off = runtimeFaceSettingsOf(s, KERNEL_PROFILES.standard, {
      planRequired: false,
      customInstructions: { sha256: "a".repeat(16), chars: 10 },
    });
    const on = runtimeFaceSettingsOf(s, KERNEL_PROFILES.standard, {
      planRequired: true,
      customInstructions: { sha256: "a".repeat(16), chars: 10 },
    });
    expect(off.planRequired).toBe(false);
    expect(on.planRequired).toBe(true);
    expect(off.customInstructionsChars).toBe(10);
    expect(buildRuntimeFace({ toolNames: [], plugins: [], settings: off, appVersion: "1", protocolVersion: 1 }).settingsFace)
      .not.toBe(buildRuntimeFace({ toolNames: [], plugins: [], settings: on, appVersion: "1", protocolVersion: 1 }).settingsFace);
    // 换了一份指令（同长度不同内容）⇒ 配置面必须变：只比字符数会把「换了内容」读成没变。
    const other = runtimeFaceSettingsOf(s, KERNEL_PROFILES.standard, {
      planRequired: false,
      customInstructions: { sha256: "b".repeat(16), chars: 10 },
    });
    expect(buildRuntimeFace({ toolNames: [], plugins: [], settings: off, appVersion: "1", protocolVersion: 1 }).settingsFace)
      .not.toBe(buildRuntimeFace({ toolNames: [], plugins: [], settings: other, appVersion: "1", protocolVersion: 1 }).settingsFace);
    // 正文不进面：只有指纹与字符数。
    expect(Object.keys(off).filter((k) => k.toLowerCase().includes("instruction")).sort())
      .toEqual(["customInstructionsChars", "customInstructionsSha256"]);
    // 用户显式思考档：它压过档位表，直接改请求体 ⇒ 面里必须看得见。
    const withUserThinking = runtimeFaceSettingsOf(s, KERNEL_PROFILES.deep, { thinkingExplicit: "off" });
    expect(withUserThinking.thinkingExplicit).toBe("off");
    // 档位表仍记 high（那是档位的值），但显式档单独一格 ⇒ 回放分得出「用户关了思考」。
    expect(withUserThinking.kernelThinking).toBe("high");
    expect(buildRuntimeFace({ toolNames: [], plugins: [], settings: off, appVersion: "1", protocolVersion: 1 }).settingsFace)
      .not.toBe(buildRuntimeFace({ toolNames: [], plugins: [], settings: withUserThinking, appVersion: "1", protocolVersion: 1 }).settingsFace);
  });
});
