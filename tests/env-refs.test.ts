// $VAR 间接引用（roadmap 2026-11-10）：expandEnvRefs 纯函数 + providers.json baseURL 接线。
// 边界（src/env-refs.ts 头注释同源）：只认全大写 ${VAR}；缺变量不编值（原样保留 + 报 missing）；
// 接线面收窄在用户私有配置——随仓分发的 .agent/config.json 刻意不接（克隆配置读 env = 渗漏通道）。
import { describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expandEnvRefs, hasEnvRef } from "../src/env-refs";
import { commitCustomProvider, prepareCustomProvider } from "../src/main/provider-setup";
import { parseCustomProviders } from "../src/providers/provider-config";

describe("expandEnvRefs", () => {
  it("展开存在的变量；内嵌段也展开", () => {
    expect(expandEnvRefs("https://${GW_HOST}/v1", { GW_HOST: "gw.corp" }).value).toBe("https://gw.corp/v1");
    expect(expandEnvRefs("${A}-x-${B}", { A: "1", B: "2" }).value).toBe("1-x-2");
  });

  it("缺变量原样保留 + 报 missing（不编空值）；重复名去重", () => {
    const r = expandEnvRefs("https://${GW_HOST}/v1/${GW_HOST}", {});
    expect(r.value).toBe("https://${GW_HOST}/v1/${GW_HOST}");
    expect(r.missing).toEqual(["GW_HOST"]);
  });

  it("空串变量按缺处理（「没配」不许伪装成「配了空值」）", () => {
    const r = expandEnvRefs("${EMPTY}/x", { EMPTY: "" });
    expect(r.value).toBe("${EMPTY}/x");
    expect(r.missing).toEqual(["EMPTY"]);
  });

  it("只认全大写名：小写与混合不展开（不抢别的模板语法的语义）", () => {
    expect(expandEnvRefs("${path}", {}).value).toBe("${path}");
    expect(expandEnvRefs("${Path}", {}).value).toBe("${Path}");
    expect(expandEnvRefs("${Gw_Host}", {}).value).toBe("${Gw_Host}");
  });

  it("连续检测相同引用不依赖正则上次的位置", () => {
    expect([hasEnvRef("${NAME}"), hasEnvRef("${NAME}")]).toEqual([true, true]);
  });
});

describe("providers.json baseURL 的 $VAR 接线", () => {
  const validModel = { id: "m1", model: "model-one" };
  const ref = "${CAIRN_PROVIDER_URL_CORP}";
  const endpoint = "https://gw.corp.example/v1";

  it("完整的端点引用先解析，再验证 URL 和 https", () => {
    const r = parseCustomProviders(
      { version: 1, providers: [{ id: "corp", protocol: "openai", baseURL: ref, apiKeyEnv: "CORP_KEY", models: [validModel] }] },
      { CAIRN_PROVIDER_URL_CORP: endpoint },
    );
    expect(r.ok).toBe(true);
    expect(r.ok ? r.file.providers[0]?.baseURL : "").toBe(endpoint);
  });

  it("缺变量 = 配置问题 fail-loud（不把字面 ${VAR} 交给拨号面）", () => {
    const r = parseCustomProviders(
      { version: 1, providers: [{ id: "corp", protocol: "openai", baseURL: ref, apiKeyEnv: "CORP_KEY", models: [validModel] }] },
      {},
    );
    expect(r.ok ? false : r.problems.some((p) => p.kind === "base-url" && p.message.includes("CAIRN_PROVIDER_URL_CORP"))).toBe(true);
  });

  it.each(["${OTHER_ENV}", "https://gw.example/${CAIRN_PROVIDER_URL_CORP}"])("不接受非整值端点引用 %s", (baseURL) => {
    const result = parseCustomProviders({ version: 1, providers: [{
      id: "corp", protocol: "openai", baseURL, apiKeyEnv: "CORP_KEY", models: [validModel],
    }] }, { OTHER_ENV: endpoint, CAIRN_PROVIDER_URL_CORP: "route" });
    expect(result.ok).toBe(false);
  });

  it("配置保存与其他 provider 的更新保留引用，运行期拿到展开值", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "provider-env-"));
    vi.stubEnv("CAIRN_PROVIDER_URL_CORP", endpoint);
    try {
      const provider = { protocol: "openai" as const, apiKeyEnv: "CORP_KEY", models: [validModel] };
      const first = prepareCustomProvider(workspace, { ...provider, id: "corp", baseURL: ref });
      if (!first.ok) throw new Error(first.error);
      expect(first.derived[0]?.baseURL).toBe(endpoint);
      expect(await commitCustomProvider(first)).toEqual({ ok: true });
      const next = prepareCustomProvider(workspace, { ...provider, id: "other", baseURL: "https://other.example/v1" });
      if (!next.ok) throw new Error(next.error);
      expect(await commitCustomProvider(next)).toEqual({ ok: true });
      const stored = JSON.parse(await readFile(next.path, "utf8")) as { providers: { id: string; baseURL: string }[] };
      expect(stored.providers.find((entry) => entry.id === "corp")?.baseURL).toBe(ref);
    } finally {
      vi.unstubAllEnvs();
      await rm(workspace, { recursive: true, force: true });
    }
  });
});
