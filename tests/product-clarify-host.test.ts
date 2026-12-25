import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { productClarifyAnswersComplete, productClarifyQuestions } from "../src/agent/product-clarify";
import { pendingClarifyOf } from "../src/agent/run-state";
import { replay } from "../src/events";
import { handleAgentRun, handleClarifySubmit } from "../src/main/agent-runner";
import { initSettingsStore, setSettings } from "../src/main/settings-handlers";

let root: string | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
  root = undefined;
});

it("介绍自己但没写身份时要先问，改标题和已写明身份的请求不问", () => {
  expect(productClarifyQuestions("做一页介绍自己的网页")?.map((q) => q.question)).toEqual([
    "页面上怎么称呼你？",
    "这个页面主要给谁看？",
    "最想让别人记住你的哪一点？",
  ]);
  expect(productClarifyQuestions("做个网页")).not.toBeNull();
  expect(productClarifyQuestions("把标题改成蓝色，其他不要动")).toBeNull();
  expect(productClarifyQuestions("做一页介绍自己的网页，我叫周宁")).toBeNull();
});

it("空答卷不算问清楚", async () => {
  const questions = productClarifyQuestions("做一页介绍自己的网页");
  expect(questions).not.toBeNull();
  expect(productClarifyAnswersComplete(questions ?? [], {})).toBe(false);
  expect(productClarifyAnswersComplete(questions ?? [], {
    "页面上怎么称呼你？": "周宁",
    "这个页面主要给谁看？": "发给别人",
    "最想让别人记住你的哪一点？": "做事仔细",
  })).toBe(true);
});

it("介绍自己的请求在模型开口前先出澄清卡，答完才继续", async () => {
  root = await mkdtemp(join(tmpdir(), "cairn-product-clarify-host-"));
  const workspace = join(root, "workspace");
  await mkdir(workspace, { recursive: true });
  vi.stubEnv("HOME", root);
  vi.stubEnv("DSH_APPDATA", join(root, "appdata"));
  vi.stubEnv("M2D_MEMORY_HOME", join(root, "memory"));
  const script = join(root, "after-clarify.jsonl");
  await writeFile(script, JSON.stringify({ type: "assistant_message", content: "按你的回答继续做。" }) + "\n", "utf8");
  vi.stubEnv("M3A_MAIN_SCRIPT", script);
  initSettingsStore(join(root, "settings.json"));
  await setSettings({ autoMemory: false });

  const logPath = join(root, "session.jsonl");
  let askedBeforeModel = false;
  const run = handleAgentRun(
    { message: "做一页介绍自己的网页", mode: "auto", requestId: "req-clarify-host-1" },
    {
      workspace,
      logPath,
      onEvent: (e) => {
        if (e.type === "clarify_requested") {
          askedBeforeModel = true;
          queueMicrotask(() => {
            expect(handleClarifySubmit(e.callId, {
              "页面上怎么称呼你？": "周宁",
              "这个页面主要给谁看？": "发给别人",
              "最想让别人记住你的哪一点？": "做事仔细",
            })).toBe(true);
          });
        }
      },
    },
  );
  await run;
  const events = await replay(logPath);
  expect(askedBeforeModel).toBe(true);
  expect(events.some((e) => e.type === "clarify_requested" && e.callId === "product-clarify")).toBe(true);
  expect(pendingClarifyOf(events)).toBeNull();
  const answered = events.find((e) => e.type === "tool_result" && e.callId === "product-clarify");
  expect(answered).toMatchObject({ type: "tool_result", ok: true });
  expect(answered && answered.type === "tool_result" ? answered.output : "").toContain("周宁");
  const clarifyAt = events.findIndex((e) => e.type === "clarify_requested");
  const firstModel = events.findIndex((e) => e.type === "assistant_delta" || e.type === "assistant_message" || (e.type === "tool_call" && e.id !== "product-clarify"));
  expect(clarifyAt).toBeGreaterThan(-1);
  if (firstModel >= 0) expect(clarifyAt).toBeLessThan(firstModel);
});
