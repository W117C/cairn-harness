// 真 provider 装配探针：证明「稳定记忆留前缀、RECALL 后置」让历史进入公共前缀。
// 用法（仓库根）：node --import tsx outputs/kernel-cache-alignment-2026-11-30/probe-split.mjs
//
// 构造：20 轮历史（每轮 user/assistant 各 ~200 字符）+ 两个记忆主题；两次请求的问话分别命中
// 不同主题 ⇒ 两次的 RECALL 块不同。读的是 provider 真正发出去的 messages（transport 捕获），
// 不是源码形状。
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeTopic } from "../../src/agent/memory/store.ts";
import { createEventLog } from "../../src/events/index.ts";
import { createSessionProvider, sessionToolSpecs } from "../../src/agent/session-provider.ts";
import { lcpChars, serializeLayer } from "../../src/agent/prefix-churn.ts";

const root = await mkdtemp(join(tmpdir(), "cairn-cache-split-"));
process.env.M2D_MEMORY_HOME = join(root, "global");
const ws = join(root, "ws");
await mkdir(join(ws, ".agent", "memory"), { recursive: true });
await mkdir(process.env.M2D_MEMORY_HOME, { recursive: true });
await writeTopic(join(ws, ".agent", "memory"), "alpha-setup", "project", "alpha 的配置：网关 30 秒超时，重试两次，告警到值班群", "2026-11-30T00:00:00Z");
await writeTopic(join(ws, ".agent", "memory"), "beta-setup", "project", "beta 的配置：网关 60 秒超时，不重试，告警到邮件", "2026-11-30T00:00:00Z");

const logPath = join(root, "events.jsonl");
const log = createEventLog(logPath);
const captured = [];
const provider = createSessionProvider(logPath, {
  workspace: ws, system: "SYS".repeat(300), map: false,
  tools: sessionToolSpecs({ mode: "default" }).specs,
  transport: async function* (messages) { captured.push(messages); yield { type: "assistant_message", content: "ok" }; },
});

for (let i = 0; i < 20; i++) {
  await log.append({ type: "user_message", content: `question-${i} ` + "q".repeat(200) });
  await log.append({ type: "assistant_message", content: `answer-${i} ` + "a".repeat(200) });
}
await log.append({ type: "user_message", content: "alpha-setup 的网关配置是什么" });
for await (const _ of provider.stream([])) void _;
await log.append({ type: "assistant_message", content: "alpha 配置说完了" });
await log.append({ type: "user_message", content: "beta-setup 的网关配置是什么" });
for await (const _ of provider.stream([])) void _;
await log.close?.();

const kind = (m) => m.role === "system" && typeof m.content === "string"
  ? (m.content.startsWith("<memory source=") ? "stable" : m.content.startsWith("<memory-recall>") ? "recall" : "system")
  : "history";
const [r1, r2] = captured;
const a = serializeLayer(r1), b = serializeLayer(r2);
const lcp = lcpChars(a, b);
const recallAt = r1.findIndex((m) => kind(m) === "recall");
const headA = serializeLayer(r1.slice(0, recallAt));
const old = (msgs) => {
  const stable = msgs.filter((m) => kind(m) === "stable");
  const recall = msgs.filter((m) => kind(m) === "recall").map((m) => ({
    ...m,
    content: m.content.replace("<memory-recall>", '<memory source="project">').replace("</memory-recall>", "</memory>"),
  }));
  return [msgs[0], ...stable, ...recall, ...msgs.filter((m) => m.role !== "system")];
};
const oldLcp = lcpChars(serializeLayer(old(r1)), serializeLayer(old(r2)));

console.log("R1 layout:", r1.map(kind).join(" | "));
console.log("recall present:", recallAt >= 0, "| recall differs:", JSON.stringify(r1[recallAt]?.content) !== JSON.stringify(r2[r2.findIndex((m) => kind(m) === "recall")]?.content));
console.log("new LCP:", lcp, "| prefix before recall:", headA.length, "| shares full history+stable:", lcp >= headA.length);
console.log("old LCP (stable+recall kept together before history):", oldLcp, "| gain:", lcp - oldLcp);
await rm(root, { recursive: true, force: true });
