import { describe, expect, it } from "vitest";
import { createSendQueues, type SendJob } from "../src/im/send-queue";
import type { ImChat } from "../src/im/types";

const CHAT: ImChat = { kind: "direct", key: "chat1", title: "" };

function jobOf(text: string, extra: Partial<SendJob> = {}): SendJob {
  return { chat: CHAT, text, attempts: 0, ...extra };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("IM send queue concurrency & idempotency hardening", () => {
  it("re-entrant kick/enqueue during in-flight delivery never double-sends the head job", async () => {
    const delivered: string[] = [];
    let releaseFirst!: () => void;
    const firstInFlight = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let firstBlocked = true;

    const q = createSendQueues({
      deliver: async (_connId, job) => {
        delivered.push(job.text);
        if (job.text === "a" && firstBlocked) {
          firstBlocked = false;
          await firstInFlight;
        }
        return {};
      },
      ready: () => true,
      onExhausted: () => {},
      retryMs: 5,
    });

    q.enqueue("c1", "chat1", jobOf("a", { key: "k-a" }));
    await sleep(10);
    // While "a" is awaiting delivery, trigger concurrent kick + second enqueue + duplicate-key enqueue
    q.kick("c1");
    q.enqueue("c1", "chat1", jobOf("b", { key: "k-b" }));
    q.enqueue("c1", "chat1", jobOf("a-dup", { key: "k-a" }));
    q.kick("c1");
    await sleep(10);
    expect(delivered).toEqual(["a"]);

    releaseFirst();
    for (let i = 0; i < 100 && delivered.length < 2; i += 1) await sleep(5);
    expect(delivered).toEqual(["a", "b"]);
  });

  it("enqueue deduplicates identical non-empty idempotency keys while queued", async () => {
    const delivered: string[] = [];
    let readyNow = false;
    const q = createSendQueues({
      deliver: async (_connId, job) => {
        delivered.push(job.text);
        return {};
      },
      ready: () => readyNow,
      onExhausted: () => {},
      retryMs: 5,
    });

    q.enqueue("c1", "chat1", jobOf("first", { key: "msg-1" }));
    q.enqueue("c1", "chat1", jobOf("duplicate", { key: "msg-1" }));
    q.enqueue("c1", "chat1", jobOf("second", { key: "msg-2" }));
    readyNow = true;
    q.kick("c1");

    for (let i = 0; i < 100 && delivered.length < 2; i += 1) await sleep(5);
    expect(delivered).toEqual(["first", "second"]);
  });

  it("park during in-flight delivery hands off remaining items only after adopt + kick", async () => {
    const delivered: string[] = [];
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => { releaseFirst = resolve; });

    const q = createSendQueues({
      deliver: async (_connId, job) => {
        delivered.push(job.text);
        if (job.text === "a") await gate;
        return {};
      },
      ready: () => true,
      onExhausted: () => {},
      retryMs: 5,
    });

    q.enqueue("c1", "chat1", jobOf("a", { key: "k-a" }));
    q.enqueue("c1", "chat1", jobOf("b", { key: "k-b" }));
    await sleep(10);
    q.park("c1");
    releaseFirst();
    await sleep(15);
    expect(delivered).toEqual(["a"]);

    q.adopt("c1");
    q.kick("c1");
    for (let i = 0; i < 100 && delivered.length < 2; i += 1) await sleep(5);
    expect(delivered).toEqual(["a", "b"]);
  });
});
