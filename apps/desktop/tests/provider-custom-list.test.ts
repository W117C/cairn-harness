// `providerCustomList` 的三态判卷（2026-12-04 业主裁决）：
//   absent / ok 不带 broken；broken（坏 JSON / 路径是目录）带 path + message 且 entries 空。
// 同时钉住保存仍 fail-closed：prepareCustomProvider 对坏文件拒绝覆盖，盘上原文不变。
//
// 用真实临时工作区 + 真文件系统；不联网、不碰真实用户数据。
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { customProviderListPayload } from "../src/main/provider-custom-list";
import { customProvidersPath, loadCustomProviders } from "../../../src/main/custom-provider-store";
import { prepareCustomProvider } from "../../../src/main/provider-setup";

const roots: string[] = [];
function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "cairn-provider-list-"));
  roots.push(dir);
  mkdirSync(join(dir, ".agent"), { recursive: true });
  return dir;
}

const VALID_PROVIDERS = {
  version: 1,
  providers: [
    {
      id: "myprovider",
      label: "我的模型",
      protocol: "openai",
      baseURL: "https://api.example.com/v1",
      apiKeyEnv: "MYPROVIDER_API_KEY",
      models: [{ id: "chat", model: "chat", contextWindow: 131072 }],
    },
  ],
};

const ENTRY = {
  id: "added",
  protocol: "openai" as const,
  baseURL: "https://api.example.com/v1",
  apiKeyEnv: "ADDED_API_KEY",
  models: [{ id: "chat", model: "chat", contextWindow: 131072 }],
};

afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

describe("providerCustomList 只读回执", () => {
  it("absent：没有 broken 字段，entries 为空", () => {
    const loaded = loadCustomProviders(workspace());
    expect(loaded.kind).toBe("absent");
    const payload = customProviderListPayload(loaded);
    expect(payload).toEqual({ ok: true, entries: [] });
    expect("broken" in payload).toBe(false);
  });

  it("ok：没有 broken 字段，entries 带派生后的模型 id", () => {
    const ws = workspace();
    writeFileSync(customProvidersPath(ws), JSON.stringify(VALID_PROVIDERS), "utf8");
    const loaded = loadCustomProviders(ws);
    expect(loaded.kind).toBe("ok");
    const payload = customProviderListPayload(loaded);
    expect(payload.ok).toBe(true);
    expect(payload.entries).toHaveLength(1);
    expect(payload.entries[0]).toMatchObject({
      id: "myprovider",
      label: "我的模型",
      protocol: "openai",
      apiKeyEnv: "MYPROVIDER_API_KEY",
      modelIds: ["myprovider-chat"],
    });
    expect("broken" in payload).toBe(false);
  });

  it("坏 JSON：带 broken.path + broken.message，entries 为空", () => {
    const ws = workspace();
    writeFileSync(customProvidersPath(ws), "{ 这不是 JSON", "utf8");
    const loaded = loadCustomProviders(ws);
    expect(loaded.kind).toBe("broken");
    const payload = customProviderListPayload(loaded);
    expect(payload.entries).toEqual([]);
    expect(payload.broken?.path).toBe(customProvidersPath(ws));
    expect(payload.broken?.message).toContain("JSON 解析失败");
  });

  it("providers.json 是目录（读不了）：同样带 broken，不伪装成 absent", () => {
    const ws = workspace();
    const path = customProvidersPath(ws);
    mkdirSync(path, { recursive: true });
    const loaded = loadCustomProviders(ws);
    expect(loaded.kind).toBe("broken");
    const payload = customProviderListPayload(loaded);
    expect(payload.entries).toEqual([]);
    expect(payload.broken?.path).toBe(path);
    expect(payload.broken?.message).toContain("读取失败");
  });
});

describe("保存 fail-closed（不因展示而改行为）", () => {
  it("坏 JSON：prepareCustomProvider 拒写，盘上原文不变", () => {
    const ws = workspace();
    const path = customProvidersPath(ws);
    const original = "{ 这不是 JSON";
    writeFileSync(path, original, "utf8");
    const result = prepareCustomProvider(ws, ENTRY);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("不覆盖");
    expect(readFileSync(path, "utf8")).toBe(original);
  });

  it("路径是目录：prepareCustomProvider 拒写，目录仍在", () => {
    const ws = workspace();
    const path = customProvidersPath(ws);
    mkdirSync(path);
    const result = prepareCustomProvider(ws, ENTRY);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("读取失败");
    expect(loadCustomProviders(ws).kind).toBe("broken");
  });
});
