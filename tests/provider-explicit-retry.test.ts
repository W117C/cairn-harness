import { afterEach, describe, expect, it, vi } from "vitest";
import { streamOpenAI } from "../src/providers/openai";
import {
  establishStream,
  providerErrorBodyIsExplicitlyNonRetryable,
  providerErrorIsExplicitlyNonRetryable,
  retryableStreamErrorFrame,
} from "../src/providers/retry";
import type { ModelOutput, ProviderMessage } from "../src/providers";

const USER: ProviderMessage[] = [{ role: "user", content: "hi" }];
const encoder = new TextEncoder();
const base = {
  label: "TEST",
  url: "https://example.invalid/v1/chat/completions",
  init: { method: "POST" } as RequestInit,
};
const noSleep = { sleep: async (): Promise<void> => {}, rand: () => 1 };

const sse = (frames: readonly string[]): Response =>
  new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame + "\n\n"));
      controller.close();
    },
  }), { status: 200, headers: { "content-type": "text/event-stream" } });

const okStream = (): Response =>
  sse([
    "data: " + JSON.stringify({ choices: [{ delta: { content: "ok" } }] }),
    "data: [DONE]",
  ]);

function scripted(...replies: Array<Response | Error | (() => Response)>): {
  fetchImpl: typeof fetch;
  calls: () => number;
} {
  let calls = 0;
  return {
    calls: () => calls,
    fetchImpl: (async () => {
      const reply = replies[Math.min(calls, replies.length - 1)];
      calls += 1;
      if (reply instanceof Error) throw reply;
      return typeof reply === "function" ? reply() : reply;
    }) as unknown as typeof fetch,
  };
}

async function collect(iterable: AsyncIterable<ModelOutput>): Promise<ModelOutput[]> {
  const events: ModelOutput[] = [];
  for await (const event of iterable) events.push(event);
  return events;
}

const nestedNonRetryable = {
  error: {
    type: "server_error",
    code: 503,
    message: "outer transient wrapper",
    cause: {
      response: {
        error: {
          type: "invalid_request_error",
          code: "invalid_parameter_value",
          StatusCode: 400,
        },
      },
    },
    retry_policy: { retry: false },
  },
};

const embeddedNonRetryable = 'workbuddy 2: {"code":11133,"retry_policy":{"retry":false},"extError":{"code":"invalid_parameter_value","StatusCode":400}}';

afterEach(() => {
  vi.restoreAllMocks();
});

describe("供应商显式不可重试错误", () => {
  it("从常见嵌套结构识别 retry_policy=false、invalid_parameter_value 与 StatusCode 400", () => {
    expect(providerErrorIsExplicitlyNonRetryable(nestedNonRetryable)).toBe(true);
    expect(providerErrorIsExplicitlyNonRetryable({
      response: { errors: [{ detail: { code: "INVALID_PARAMETER_VALUE" } }] },
    })).toBe(true);
    expect(providerErrorIsExplicitlyNonRetryable({ error: { StatusCode: "400" } })).toBe(true);
    expect(providerErrorIsExplicitlyNonRetryable({ error: { type: "server_error", code: 503 } })).toBe(false);
  });

  it("只递归明确错误容器，metadata 中的 400 不会覆盖 error 内的瞬态错误", () => {
    expect(providerErrorIsExplicitlyNonRetryable({
      metadata: { code: 400 },
      error: { code: "overloaded_error" },
    })).toBe(false);
    expect(providerErrorIsExplicitlyNonRetryable({
      metadata: { retry_policy: { retry: false }, code: 400 },
      error: { code: "overloaded_error" },
    })).toBe(false);
    expect(providerErrorIsExplicitlyNonRetryable({
      error: { message: embeddedNonRetryable },
    })).toBe(true);
  });

  it("HTTP 503 外层包着明确 400 时只请求一次，并保留可读错误正文", async () => {
    const body = JSON.stringify(nestedNonRetryable);
    const fetched = scripted(
      () => new Response(body, { status: 503, headers: { "content-type": "application/json" } }),
      () => new Response("should not be requested", { status: 200 }),
    );
    const retries: unknown[] = [];

    await expect(establishStream({
      ...base,
      fetchImpl: fetched.fetchImpl,
      ...noSleep,
      onRetry: (info) => retries.push(info),
    })).rejects.toThrow(/invalid_parameter_value/);

    expect(fetched.calls()).toBe(1);
    expect(retries).toEqual([]);
  });

  it("HTTP 503 的 error.message 或纯文本前缀里含完整 JSON 时都不重试", async () => {
    const bodies = [
      JSON.stringify({ error: { type: "server_error", code: 503, message: embeddedNonRetryable } }),
      embeddedNonRetryable,
    ];
    for (const body of bodies) {
      const fetched = scripted(
        () => new Response(body, { status: 503 }),
        () => new Response("should not be requested", { status: 200 }),
      );
      await expect(establishStream({ ...base, fetchImpl: fetched.fetchImpl, ...noSleep }))
        .rejects.toThrow(/请求失败 HTTP 503/);
      expect(fetched.calls()).toBe(1);
    }
  });

  it("HTTP 503 与 429 没有显式否定标记时仍按瞬态错误重试", async () => {
    for (const status of [503, 429]) {
      const fetched = scripted(
        () => new Response(JSON.stringify({ error: { type: "server_error", code: status } }), { status }),
        () => new Response("ok", { status: 200 }),
      );
      const result = await establishStream({ ...base, fetchImpl: fetched.fetchImpl, ...noSleep });
      expect(result.res.ok, String(status)).toBe(true);
      expect(fetched.calls(), String(status)).toBe(2);
      result.guard.dispose();
    }
  });

  it("流内 server_error 外层包着明确 400 时只请求一次，不写重试日志", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetched = scripted(
      () => sse(["data: " + JSON.stringify({
        error: { type: "server_error", code: 503, message: embeddedNonRetryable },
      })]),
      okStream,
    );

    await expect(collect(streamOpenAI(USER, {
      apiKey: "test-key",
      baseURL: "https://example.invalid/v1",
      fetchImpl: fetched.fetchImpl,
    }))).rejects.toThrow(/流错误/);

    expect(fetched.calls()).toBe(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it("流内真正的 503/429 仍可重试并完成本轮", async () => {
    for (const status of [503, 429]) {
      const fetched = scripted(
        () => sse(["data: " + JSON.stringify({ error: { type: "server_error", code: status } })]),
        okStream,
      );
      const events = await collect(streamOpenAI(USER, {
        apiKey: "test-key",
        baseURL: "https://example.invalid/v1",
        fetchImpl: fetched.fetchImpl,
      }));
      expect(fetched.calls(), String(status)).toBe(2);
      expect(events.some((event) => event.type === "assistant_delta"), String(status)).toBe(true);
    }
  });

  it("流内 metadata 的 400 不遮蔽明确 error 容器里的 overloaded_error", async () => {
    const fetched = scripted(
      () => sse(["data: " + JSON.stringify({
        error: { metadata: { code: 400 }, error: { code: "overloaded_error" } },
      })]),
      okStream,
    );
    const events = await collect(streamOpenAI(USER, {
      apiKey: "test-key",
      baseURL: "https://example.invalid/v1",
      fetchImpl: fetched.fetchImpl,
    }));

    expect(fetched.calls()).toBe(2);
    expect(events.some((event) => event.type === "assistant_delta")).toBe(true);
  });

  it("错误正文读取仍封顶 4 KiB，并在识别完有限前缀后取消未结束的响应体", async () => {
    const payload = JSON.stringify(nestedNonRetryable);
    const firstChunk = encoder.encode(payload + " ".repeat(4_096 - payload.length));
    let canceled = false;
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(firstChunk);
      },
      pull(controller) {
        pulls += 1;
        controller.enqueue(encoder.encode("x".repeat(1_024)));
      },
      cancel() {
        canceled = true;
      },
    });
    const fetched = scripted(
      () => new Response(body, { status: 503 }),
      () => new Response("should not be requested", { status: 200 }),
    );

    await expect(establishStream({ ...base, fetchImpl: fetched.fetchImpl, ...noSleep }))
      .rejects.toThrow(/invalid_parameter_value/);
    expect(fetched.calls()).toBe(1);
    expect(pulls).toBeLessThanOrEqual(1);
    expect(canceled).toBe(true);
  });

  it("流式退避期间取消仍是用户意图，不会发起第二次请求", async () => {
    let calls = 0;
    const controller = new AbortController();
    const fetchImpl = (async () => {
      calls += 1;
      queueMicrotask(() => controller.abort(new Error("用户停止")));
      return sse(["data: " + JSON.stringify({ error: { type: "server_error", code: 503 } })]);
    }) as unknown as typeof fetch;

    await expect(collect(streamOpenAI(USER, {
      apiKey: "test-key",
      baseURL: "https://example.invalid/v1",
      fetchImpl,
    }, undefined, { signal: controller.signal }))).rejects.toThrow();
    expect(calls).toBe(1);
  });

  it("正文解析器只接受完整 JSON，不会把瞬态错误文本误判为不可重试", () => {
    expect(providerErrorBodyIsExplicitlyNonRetryable(JSON.stringify(nestedNonRetryable))).toBe(true);
    expect(providerErrorBodyIsExplicitlyNonRetryable(embeddedNonRetryable)).toBe(true);
    expect(providerErrorBodyIsExplicitlyNonRetryable("upstream 503 retry_policy=false")).toBe(false);
    expect(providerErrorBodyIsExplicitlyNonRetryable('note: {"retry_policy":{"retry":false}} trailing')).toBe(false);
    expect(providerErrorBodyIsExplicitlyNonRetryable('metadata {"code":400}')).toBe(false);
    expect(retryableStreamErrorFrame({
      names: ["server_error"],
      payload: { error: { retry_policy: { retry: false } } },
    })).toBe(false);
    expect(retryableStreamErrorFrame({
      names: ["overloaded_error"],
      payload: { metadata: { code: 400 }, error: { code: "overloaded_error" } },
    })).toBe(true);
  });
});
