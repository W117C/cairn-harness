import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { collectDoctorChecks, readCapabilities, runDoctor } from "../src/main/doctor";
import { formatSearchTestError, testSearchSettings } from "../src/main/search-settings";
import { initSettingsStore, setSettings } from "../src/main/settings-handlers";
import type { SearchSettingsInput } from "../src/main/ipc-protocol";

let dir: string;
let settingsPath: string;

const draft = (patch: Partial<SearchSettingsInput> = {}): SearchSettingsInput => ({
  enabled: true,
  provider: "searxng",
  endpoint: "http://127.0.0.1:8080",
  allowLocalEndpoint: false,
  ...patch,
});

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "cairn-f6-closure-"));
  settingsPath = join(dir, "user-data", "settings.json");
  await mkdir(join(dir, "user-data"), { recursive: true });
  initSettingsStore(settingsPath);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("F6 SearXNG 自托管闭环：诊断与测试提示", () => {
  it("formatSearchTestError 保留基础文案并追加 allowLocalEndpoint 与 SearXNG 格式提示", () => {
    const localMsg = formatSearchTestError(
      { provider: "searxng", endpoint: "http://127.0.0.1:8080" },
      "web_search: 阻断回环地址 127.0.0.1",
    );
    expect(localMsg).toContain("阻断回环地址");
    expect(localMsg).toContain("allowLocalEndpoint");

    const searxJsonMsg = formatSearchTestError(
      { provider: "searxng", endpoint: "https://search.example", allowLocalEndpoint: false },
      "web_search: 服务未返回有效的检索结果 JSON 或 HTML 结果",
    );
    expect(searxJsonMsg).toContain("有效的检索结果 JSON");
    expect(searxJsonMsg).toContain("search.formats");

    const searx403Msg = formatSearchTestError(
      { provider: "searxng", endpoint: "https://search.example", allowLocalEndpoint: true },
      "web_search: https://search.example/search 返回 HTTP 403 Forbidden",
    );
    expect(searx403Msg).toContain("HTTP 403");
    expect(searx403Msg).toContain("search.formats");
    expect(searx403Msg).not.toContain("allowLocalEndpoint");
  });

  it("testSearchSettings 回环端点未开 allowLocalEndpoint 时提示开启，403 时保留 JSON/limiter 提示并读取 allowProxyFakeIp", async () => {
    const blocked = await testSearchSettings(dir, draft({ allowLocalEndpoint: false }), {
      resolveHost: async () => ["127.0.0.1"],
      fetchImpl: async () => new Response('{"results":[]}'),
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toContain("allowLocalEndpoint");

    const forbidden = await testSearchSettings(dir, draft({ allowLocalEndpoint: true }), {
      resolveHost: async () => ["127.0.0.1"],
      fetchImpl: async () => new Response("Forbidden", { status: 403, statusText: "Forbidden" }),
    });
    expect(forbidden.ok).toBe(false);
    expect(forbidden.error).toContain("403");
    expect(forbidden.error).toContain("search.formats");

    await setSettings({ allowProxyFakeIp: true });
    let seenFakeIp = false;
    const proxied = await testSearchSettings(dir, {
      enabled: true,
      provider: "searxng",
      endpoint: "https://search.example",
      allowLocalEndpoint: false,
    }, {
      resolveHost: async () => ["198.18.0.10"],
      fetchImpl: async () => {
        seenFakeIp = true;
        return new Response(JSON.stringify({ results: [{ title: "Proxy OK", url: "https://example.org" }] }));
      },
    });
    expect(seenFakeIp).toBe(true);
    expect(proxied).toMatchObject({ ok: true, resultCount: 1 });
  });

  it("doctor 与 readCapabilities 在本机端点未开 allowLocalEndpoint 时给出可行动 hint", async () => {
    await writeFile(settingsPath, JSON.stringify({
      search: {
        enabled: true,
        provider: "searxng",
        endpoint: "http://127.0.0.1:8080",
        allowLocalEndpoint: false,
      },
    }));
    const capBlocked = await readCapabilities(dir, settingsPath);
    expect(capBlocked.search).toEqual({ kind: "ok", localBlocked: true });
    const checksBlocked = collectDoctorChecks({
      nodeVersion: process.version,
      engines: ">=20.11.0 <25",
      keyPresence: {},
      sandbox: { available: true },
      workspaceWritable: true,
      settingsFace: { kind: "absent", path: join(dir, ".agent", "settings.json") },
      sessionsFace: { kind: "absent", path: join(dir, ".agent", "sessions", "session-metadata.json") },
      search: capBlocked.search,
      tierCounts: { total: 1, cheap: 1, standard: 0, strong: 0 },
      trust: { root: dir, source: "default", dirState: "absent", dirMode: null, storeState: "absent", entries: null },
    });
    const searchCheck = checksBlocked.find((c) => c.id === "search")!;
    expect(searchCheck.ok).toBe(true);
    expect(searchCheck.hint).toContain("allowLocalEndpoint");

    await mkdir(join(dir, ".agent"), { recursive: true });
    await writeFile(join(dir, ".agent", "config.json"), JSON.stringify({
      search: { provider: "searxng", endpoint: "http://127.0.0.1:8080", allowLocalEndpoint: true },
    }));
    const reportAllowed = await runDoctor(dir, { sandbox: { available: true } });
    const searchAllowed = reportAllowed.checks.find((c) => c.id === "search")!;
    expect(searchAllowed.ok).toBe(true);
    expect(searchAllowed.hint).toBeUndefined();
  });

  it("仓库内 SearXNG Compose 与 settings 模板仅绑回环并开启 json/html 格式", async () => {
    const compose = await readFile(fileURLToPath(new URL("../docs/searxng/docker-compose.yml", import.meta.url)), "utf8");
    const settings = await readFile(fileURLToPath(new URL("../docs/searxng/settings.yml", import.meta.url)), "utf8");
    expect(compose).toContain("127.0.0.1:8080:8080");
    expect(compose).not.toContain("0.0.0.0:8080");
    expect(settings).toContain("- html");
    expect(settings).toContain("- json");
    expect(settings).toContain("replace-with-random-hex-before-use");
  });
});
