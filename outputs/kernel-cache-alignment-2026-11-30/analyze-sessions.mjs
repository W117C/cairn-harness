// 真实会话的缓存读数（零依赖，只读 .agent/sessions/*.jsonl）。
// 用法：node outputs/kernel-cache-alignment-2026-11-30/analyze-sessions.mjs [sessionsDir]
//
// 口径：
// · prompt tokens = usage.inputTokens（OpenAI 形状里 prompt_tokens 已含缓存命中量）
// · 缓存命中 = usage.cacheReadInputTokens（缺字段 = 该 provider 没上报，不当 0）
// · “缓存可用的会话” = 该会话至少有一次 cacheRead > 0（否则该 provider 根本不报缓存，
//   把它算进“本可命中却没命中”是拿没量到冒充量到 0）
// · “新用户轮的潜在可缓存量” = min(上一次请求的 prompt tokens, 本次 prompt tokens)。
//   依据：历史逐轮纯追加 ⇒ 若易变块（记忆/附件）不在历史之前，上次整段就是本次的公共前缀。
import fs from "node:fs";
import path from "node:path";

const dir = process.argv[2] ?? ".agent/sessions";
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
const sum = (xs, f) => xs.reduce((n, x) => n + f(x), 0);

let calls = 0, input = 0, cacheRead = 0, output = 0, cacheSessions = 0;
const allRows = [];
for (const file of files) {
  const lines = fs.readFileSync(path.join(dir, file), "utf8").split("\n").filter(Boolean);
  let prev = null, sinceUser = false, uses = 0, reportsCache = false;
  const rows = [];
  for (const line of lines) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.type === "user_message") { sinceUser = true; continue; }
    if (e.type !== "usage") continue;
    const inp = e.inputTokens || 0, cr = e.cacheReadInputTokens || 0;
    calls++; input += inp; cacheRead += cr; output += e.outputTokens || 0;
    uses++; if (cr > 0) reportsCache = true;
    if (inp > 500 && prev !== null && sinceUser) {
      rows.push({ file, inp, cr, prev, extra: Math.max(0, Math.min(prev, inp) - cr) });
    }
    prev = inp; sinceUser = false;
  }
  if (uses > 0 && reportsCache) cacheSessions++;
  for (const r of rows) allRows.push({ ...r, cache: reportsCache });
}
const capable = allRows.filter((r) => r.cache);
console.log(`sessions=${files.length}  sessions reporting cache=${cacheSessions}`);
console.log(`calls=${calls}  input=${input}  cacheRead=${cacheRead}  output=${output}  hitShare=${(cacheRead / input * 100).toFixed(1)}%`);
const current = sum(capable, (r) => r.cr), extra = sum(capable, (r) => r.extra);
console.log(`new-user-turn rows=${capable.length}  currentCached=${current}  potential=${sum(capable, (r) => Math.min(r.prev, r.inp))}  extra=${extra}  (${(extra / current * 100).toFixed(0)}% more cacheable)`);
