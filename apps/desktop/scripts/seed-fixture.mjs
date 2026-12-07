#!/usr/bin/env node
// seed fixture 落盘器：把 fixtures/seed-data.mjs 的内容写进**隔离**的 profile 与工作区。
//
// 用法：
//   node scripts/seed-fixture.mjs --print                 # 只看落盘计划，不写文件
//   node scripts/seed-fixture.mjs --profile P --workspace W [--memory-home M]
//   snapshot.mjs --seed                                   # 内部调用本模块
//
// 隔离口径（三条，缺一不可）：
//   ① profile 由调用方给（snapshot.mjs 用 mkdtemp + --user-data-dir），不碰真实 userData；
//   ② workspace 是**独立目录**，会话/项目记忆落在它下面，不碰真实项目；
//   ③ 用户层记忆走 M2D_MEMORY_HOME（store.ts:40 优先级最高），不写 ~/.config/cairn/memory。
//
// 可重复性：所有时间戳来自 seed-data 的固定基准；签名密钥由**固定种子**派生，
// 所以同一份 seed-data 每次产出的字节完全一致（含缓存签名）。

import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { mkdirSync, writeFileSync, utimesSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BASE_TS, FIXED_NOW, MAIN_SESSION_ID, MAIN_SESSION_EVENTS, TASK_SESSIONS,
  MEMORY_PROJECT, MEMORY_USER, MARKETPLACE_CATALOG, SETTINGS_OVERRIDES, LIVE_SCRIPT,
  PERM_SESSIONS, PERM_LONG_MODEL_ID,
  STRESS_MODELS, STRESS_LONG_SESSION_ID, STRESS_LONG_EVENTS, STRESS_HIDDEN_DIRS, STRESS_DEEP_PATH,
} from "./fixtures/seed-data.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

/* ── 固定密钥：从 32 字节常量种子派生 Ed25519 密钥对 ──────────────────────
   不提交私钥文件（避免密钥扫描误报），也不每次随机生成（会让缓存字节漂移）。
   这是**测试专用**密钥，只用于给 fixture 目录签名，没有任何真实信任含义。 */
const FIXTURE_SEED = Buffer.from("cairn-screenshot-seed-fixture-01", "utf8").subarray(0, 32);
const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const FIXTURE_KEY_ID = "fixture-key";

function fixtureKeyPair() {
  const der = Buffer.concat([PKCS8_ED25519_PREFIX, FIXTURE_SEED]);
  const privateKey = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  const publicKey = createPublicKey(privateKey);
  const pem = publicKey.export({ format: "pem", type: "spki" }).toString();
  return { privateKey, pem };
}

/** 签名信封：payload = JSON 字节的 base64，signature = ed25519(payload) 的 base64。 */
function signedCacheRecord(catalog, fetchedAtIso) {
  const { privateKey } = fixtureKeyPair();
  const payload = Buffer.from(JSON.stringify(catalog), "utf8");
  const signature = sign(null, payload, privateKey);
  return {
    schemaVersion: 1,
    fetchedAt: fetchedAtIso,
    envelope: {
      schemaVersion: 1,
      keyId: FIXTURE_KEY_ID,
      payload: payload.toString("base64"),
      signature: signature.toString("base64"),
    },
  };
}

/* ── 时间桶：按 JSONL 文件 mtime 落桶（sessions-view.ts:141 用 mtimeMs） ── */
const DAY_MS = 86_400_000;
function bucketMtime(bucket, now) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  const dayStart = d.getTime();
  switch (bucket) {
    // today 用「now 减固定偏移」而不是「今天某点」：后者会让相对时间标签
    // （「N 小时前」）随真实钟点变化。now 由调用方钉成 FIXED_NOW ⇒ 标签恒定。
    case "today": return Math.max(dayStart + 60_000, now - 2 * 3600_000);
    case "yesterday": return dayStart - 12 * 3600_000;  // 昨天 12:00
    case "past7": return dayStart - 3 * DAY_MS;         // 3 天前 00:00
    case "earlier": return dayStart - 30 * DAY_MS;      // 30 天前
    default: throw new Error(`未知时间桶: ${bucket}`);
  }
}

const jsonl = (events) => events.map((e) => JSON.stringify(e)).join("\n") + "\n";
const write = (p, text) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text, "utf8"); };

/** 记忆卡：手写 frontmatter 解析器要求以 `---\n` 开头、LF 换行（store.ts:168）。 */
function memoryFile(entry, modifiedIso) {
  return `---\ntype: ${entry.type}\nmodified: ${modifiedIso}\n---\n${entry.body}\n`;
}
function memoryIndex(entries, modifiedIso) {
  return entries.map((e) => `- ${e.topic} · ${e.type} · ${modifiedIso} · ${e.body.slice(0, 80)}`).join("\n") + "\n";
}

/**
 * 落盘。返回要合并进 Electron env 的变量。
 * @param {{profileDir:string, workspaceDir:string, memoryHome?:string, now?:number, clean?:boolean}} opts
 */
// ③c 项目注册表（2026-12-06 验收小修 4c）：当前项目 + 两个最近打开的项目。
//    projects.json 落 profileDir（userData），与产品 ProjectRegistry 同形。
//    lastOpenedAt 决定「最近环境」组顺序；当前项目不写 lastOpenedAt（它在「本机/其余」组靠勾选表示）。
export const recentProjectsSeed = (workspaceDir, now) => {
  const iso = (ms) => new Date(ms).toISOString();
  return {
    version: 1,
    projects: {
      "fixture-current": {
        id: "fixture-current", name: "当前项目",
        path: workspaceDir, defaultLocation: workspaceDir,
        createdAt: iso(now - 7 * 86_400_000), updatedAt: iso(now - 86_400_000),
      },
      "fixture-recent-a": {
        id: "fixture-recent-a", name: "最近项目甲",
        path: join(workspaceDir, "..", "recent-a"), defaultLocation: join(workspaceDir, "..", "recent-a"),
        createdAt: iso(now - 30 * 86_400_000), updatedAt: iso(now - 2 * 3600_000), lastOpenedAt: iso(now - 2 * 3600_000),
      },
      "fixture-recent-b": {
        id: "fixture-recent-b", name: "最近项目乙",
        path: join(workspaceDir, "..", "recent-b"), defaultLocation: join(workspaceDir, "..", "recent-b"),
        createdAt: iso(now - 60 * 86_400_000), updatedAt: iso(now - 26 * 3600_000), lastOpenedAt: iso(now - 26 * 3600_000),
      },
    },
  };
};

export function buildSeedFixture(opts) {
  const { profileDir, workspaceDir } = opts;
  const memoryHome = opts.memoryHome ?? join(profileDir, "fixture-memory");
  const now = opts.now ?? FIXED_NOW;
  // 记忆卡的「N 小时前」按 modified 算：钉成 now-4h ⇒ 标签恒为「4 小时前」。
  const modifiedIso = new Date(now - 4 * 3600_000).toISOString();

  if (opts.clean === true) {
    for (const d of [join(workspaceDir, ".agent"), join(profileDir, "plugin-marketplace"), memoryHome]) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  // --perm：追加三条权限取证会话（默认 seed 字节不变，旧基线仍可比）。
  const perm = opts.perm === true;
  // --stress：三种真实压力场景（2026-12-07 业主第 4 项）。与 --perm 同纪律：默认 seed 字节不变。
  const stress = opts.stress === true;
  const tasks = [
    ...TASK_SESSIONS,
    ...(perm ? PERM_SESSIONS : []),
    ...(stress ? [{ id: STRESS_LONG_SESSION_ID, title: "长对话：六段思考 + 五簇工具", bucket: "today" }] : []),
  ];
  const sessionsRoot = join(workspaceDir, ".agent", "sessions");
  const written = [];

  // ① 主对话
  const mainPath = join(sessionsRoot, `${MAIN_SESSION_ID}.jsonl`);
  write(mainPath, jsonl(MAIN_SESSION_EVENTS));
  utimesSync(mainPath, new Date(now), new Date(bucketMtime("today", now)));
  written.push(mainPath);

  // ② 侧栏任务：每个一条最小会话（user_message 首行即可被 listSessions 认出）
  for (const t of tasks) {
    const p = join(sessionsRoot, `${t.id}.jsonl`);
    const mtime = bucketMtime(t.bucket, now);
    write(p, jsonl([
      { type: "session_meta" },
      { type: "user_message", ts: mtime, content: t.title },
    ]));
    utimesSync(p, new Date(mtime), new Date(mtime));
    written.push(p);
  }

  // ③ 显示标题 sidecar（时间戳必须 toISOString 全等，毫秒 + Z）
  const meta = { version: 1, sessions: {} };
  const isoOf = (ms) => new Date(ms).toISOString();
  meta.sessions[MAIN_SESSION_ID] = {
    id: MAIN_SESSION_ID, workspaceScoped: true, title: "测试失败排查与说明整理",
    pinned: false, archived: false, createdAt: isoOf(BASE_TS), updatedAt: isoOf(BASE_TS + 60_000),
  };
  for (const t of tasks) {
    const ms = bucketMtime(t.bucket, now);
    meta.sessions[t.id] = {
      id: t.id, workspaceScoped: true, title: t.title,
      pinned: false, archived: false, createdAt: isoOf(ms), updatedAt: isoOf(ms),
    };
  }
  const metaPath = join(sessionsRoot, "session-metadata.json");
  write(metaPath, JSON.stringify(meta, null, 2) + "\n");
  written.push(metaPath);

  // ③b 权限取证：任务级偏好 sidecar（只在 --perm）。路径与产品一致：<log>.prefs.json。
  //   只写可落盘的三档；完全允许不落盘，它的取证靠运行时点选后重启。
  if (perm) {
    for (const t of PERM_SESSIONS) {
      if (t.prefs === undefined) continue;
      const p = join(sessionsRoot, `${t.id}.jsonl.prefs.json`);
      write(p, JSON.stringify({ version: 1, ...t.prefs }) + "\n");
      written.push(p);
    }
  }

  // ④ 记忆：项目层进工作区，用户层进 M2D_MEMORY_HOME
  for (const [dir, entries] of [[join(workspaceDir, ".agent", "memory"), MEMORY_PROJECT], [memoryHome, MEMORY_USER]]) {
    for (const e of entries) {
      const p = join(dir, `${e.topic}.md`);
      write(p, memoryFile(e, modifiedIso));
      written.push(p);
    }
    const idx = join(dir, "MEMORY.md");
    write(idx, memoryIndex(entries, modifiedIso));
    written.push(idx);
  }

  // ⑤ 插件市场缓存（签名信封）
  //    fetchedAt 必须 <= now（age<0 也算 stale），且签名密钥固定 ⇒ 字节可重复。
  // fetchedAt 会**显示在离线缓存横幅上**，所以必须是常量，不能用 Date.now()。
  // 钉成 now-30min：既保证 age>=0（age<0 也判 stale），又让横幅文字恒定。
  const fetchedAt = new Date(now - 30 * 60_000).toISOString();
  const cachePath = join(profileDir, "plugin-marketplace", "catalog.json");
  write(cachePath, JSON.stringify(signedCacheRecord(MARKETPLACE_CATALOG, fetchedAt), null, 2) + "\n");
  written.push(cachePath);

  // ⑥ settings：开面板 + 钉亮色主题（避免跟随系统导致基线漂移）
  const settingsPath = join(profileDir, "settings.json");
  // --perm：钉一个**不在目录里**的长 wire 名，芯片会原样吐它（真实配置同形）。
  // --perm 还多做一件事：**不默认开面板**。SETTINGS_OVERRIDES.layout.open 开着 4 个面板，
  // 375 下检查器把侧栏挤成 11px 宽、推到 x=-12 ⇒ 会话行点不到（实测），窄窗取证全废。
  // 权限面不需要面板开着；面板打开的取证另有 09-right-panel。只改 --perm 分支，默认 seed 字节不变。
  const permSettings = {
    ...SETTINGS_OVERRIDES,
    model: PERM_LONG_MODEL_ID,
    layout: { ...SETTINGS_OVERRIDES.layout, open: { approvals: false, token: false, git: false, memory: false, plugins: false, sidechat: false, agents: false, schedule: false } },
  };
  write(settingsPath, JSON.stringify(perm ? permSettings : SETTINGS_OVERRIDES, null, 2) + "\n");
  written.push(settingsPath);

  // ⑥b 项目注册表：当前项目 + 两个最近项目（下拉「最近环境」组的数据面）。
  //    最近项目目录要真实存在（listProjects 会盘点在场性），不存在会被标 missing 仍可显示；这里建空目录。
  const projectsPath = join(profileDir, "projects.json");
  write(projectsPath, JSON.stringify(recentProjectsSeed(workspaceDir, now), null, 2) + "\n");
  written.push(projectsPath);
  for (const rel of ["recent-a", "recent-b"]) {
    const dir = join(workspaceDir, "..", rel);
    mkdirSync(dir, { recursive: true });
    written.push(dir);
  }

  // 剧本文件：给「进行中」那一场真实 run 用（零网络零模型调用）
  const scriptPath = join(profileDir, "fixture-live-script.jsonl");
  write(scriptPath, jsonl(LIVE_SCRIPT));
  written.push(scriptPath);

  // ⑦ --stress：三种压力场景的数据面（默认 seed 不含 ⇒ 旧基线字节不变）。
  if (stress) {
    // ① 240 个模型的供应商：写工作区 .agent/providers.json（真实自定义供应商形制）
    const providersPath = join(workspaceDir, ".agent", "providers.json");
    write(providersPath, JSON.stringify({
      version: 1,
      providers: [{
        id: "stress", label: "压力测试供应商（240 模型）", protocol: "openai",
        baseURL: "http://127.0.0.1:9/v1", apiKeyEnv: "CAIRN_FIXTURE_KEY", allowLocalEndpoint: true,
        models: STRESS_MODELS.map((m) => ({ id: m.id, model: m.id, tier: "standard", ...m })),
      }],
    }, null, 2) + "\n");
    written.push(providersPath);

    // ② 长对话：六段思考 + 五簇工具（覆盖主 fixture 的最小会话占位）
    const longPath = join(sessionsRoot, `${STRESS_LONG_SESSION_ID}.jsonl`);
    write(longPath, jsonl(STRESS_LONG_EVENTS));
    utimesSync(longPath, new Date(now), new Date(bucketMtime("today", now)));
    written.push(longPath);

    // ③ 隐藏目录多 + 目录深：真建出来（listDir 会 stat，不存在就列不出）
    for (const d of STRESS_HIDDEN_DIRS) {
      const dir = join(workspaceDir, d);
      mkdirSync(dir, { recursive: true });
      write(join(dir, "placeholder.txt"), "fixture\n");
      written.push(dir);
    }
    let deep = workspaceDir;
    for (const seg of STRESS_DEEP_PATH) {
      deep = join(deep, seg);
      mkdirSync(deep, { recursive: true });
      written.push(deep);
    }
    write(join(deep, "leaf.ts"), "export const leaf = true;\n");
    // 深层里也放隐藏项（展开后仍应默认隐藏）
    mkdirSync(join(deep, ".hidden-deep"), { recursive: true });
    written.push(join(deep, ".hidden-deep"));
  }

  const { pem } = fixtureKeyPair();
  return {
    written,
    sessionsRoot,
    memoryHome,
    env: {
      CAIRN_DESKTOP_WORKSPACE: workspaceDir,
      M2D_MEMORY_HOME: memoryHome,
      M3A_MAIN_SCRIPT: scriptPath,
      CAIRN_PLUGIN_MARKETPLACE_URL: "https://plugins.example.com/catalog.json",
      CAIRN_PLUGIN_MARKETPLACE_KEYS_JSON: JSON.stringify([{ id: FIXTURE_KEY_ID, pem }]),
    },
  };
}

/* ── CLI ──────────────────────────────────────────────────────────────── */
if (process.argv[1] !== undefined && process.argv[1].endsWith("seed-fixture.mjs")) {
  const argv = process.argv.slice(2);
  const argOf = (n, d = null) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
  if (argv.includes("--print")) {
    console.log("seed fixture 落盘计划（--print 不写文件）：");
    console.log(`  主对话      ${MAIN_SESSION_ID}.jsonl  ${MAIN_SESSION_EVENTS.length} 条事件`);
    console.log(`  侧栏任务    ${TASK_SESSIONS.length} 条（含超长标题）`);
    console.log(`  记忆卡      项目层 ${MEMORY_PROJECT.length} + 用户层 ${MEMORY_USER.length}`);
    console.log(`  市场条目    ${MARKETPLACE_CATALOG.entries.length} 个 / ${MARKETPLACE_CATALOG.shelves.length} 个货架`);
    console.log(`  基准时刻    ${new Date(BASE_TS).toISOString()}`);
    process.exit(0);
  }
  const profileDir = argOf("--profile");
  const workspaceDir = argOf("--workspace");
  if (profileDir === null || workspaceDir === null) {
    console.error("用法：node scripts/seed-fixture.mjs --profile <dir> --workspace <dir> [--memory-home <dir>] [--clean]");
    process.exit(1);
  }
  const r = buildSeedFixture({ profileDir, workspaceDir, memoryHome: argOf("--memory-home") ?? undefined, clean: argv.includes("--clean") });
  console.log(`已写 ${r.written.length} 个文件：`);
  for (const p of r.written) console.log(`  ${p}`);
  console.log("\n要合并进 Electron env：");
  for (const [k, v] of Object.entries(r.env)) console.log(`  ${k}=${k.includes("KEYS_JSON") ? "<公钥 PEM，已省略>" : v}`);
}
