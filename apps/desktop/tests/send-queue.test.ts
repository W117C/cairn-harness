// v2.17 运行中可沟通：发送队列的纯函数判卷。
// 队列语义都在这里钉住——FIFO 出队、入队（队尾/队首）、把某条提到队首（「打断并发送」用）、按位移除。
// 组件与 App 只消费这几个出口，不各算一份。
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { askBelongsToSession, composerLockReason, composerLocked, continueAfterRun, drainQueue, dropQueued, editQueued, enqueueQueued, fromSessionQueueEntries, interruptAfterSend, moveQueued, promoteQueued, queueSnapshotAdoptable, shouldHealStaleRun, steerAccepted, steerRouteOf, takeQueued, toSessionQueueEntries, type QueuedSend, type SendDisposition } from "../src/renderer/send-queue";
import { readAppSurface } from "./helpers/app-surface";

const item = (id: number): QueuedSend => ({ id, text: `消息${String(id)}`, attachments: [] });

describe("发送队列纯函数", () => {
  it("takeQueued：取队首、其余原序；空队列给 null", () => {
    const { head, rest } = takeQueued([item(1), item(2), item(3)]);
    expect(head?.id).toBe(1);
    expect(rest.map((i) => i.id)).toEqual([2, 3]);
    expect(takeQueued([]).head).toBeNull();
    expect(takeQueued([]).rest).toEqual([]);
  });

  it("takeQueued：队首是 /goal 占位（blocked）时不给、也不出队——收束链停一拍，等目标落定", () => {
    const blocked: QueuedSend = { ...item(1), blocked: true };
    const { head, rest } = takeQueued([blocked, item(2)]);
    expect(head).toBeNull();
    // 占位仍留在表里（等 sendWithGoal 清旗后由它显式续派），老消息不许抢先出队。
    expect(rest.map((i) => i.id)).toEqual([1, 2]);
  });

  it("promoteQueued：把指定项提到队首，其余相对次序不变", () => {
    expect(promoteQueued([item(1), item(2), item(3)], 2).map((i) => i.id)).toEqual([3, 1, 2]);
  });

  it("enqueueQueued：缺省排队尾；front=true 插队首（⌘↩ 打断并发送：现在发的是这一条）", () => {
    expect(enqueueQueued([item(1), item(2)], item(3)).map((i) => i.id)).toEqual([1, 2, 3]);
    expect(enqueueQueued([item(1), item(2)], item(3), true).map((i) => i.id)).toEqual([3, 1, 2]);
    expect(enqueueQueued([], item(1), true).map((i) => i.id)).toEqual([1]);
    // 不改入参（调用方可能正持有同一份快照）
    const before = [item(1)];
    enqueueQueued(before, item(2), true);
    expect(before.map((i) => i.id)).toEqual([1]);
  });

  it("dropQueued：删除指定项，其余次序不变", () => {
    expect(dropQueued([item(1), item(2), item(3)], 1).map((i) => i.id)).toEqual([1, 3]);
  });

  it("promoteQueued / dropQueued：越界原样返回（不抛、不吞）", () => {
    expect(promoteQueued([item(1)], 5).map((i) => i.id)).toEqual([1]);
    expect(promoteQueued([item(1)], -1).map((i) => i.id)).toEqual([1]);
    expect(dropQueued([item(1)], 5).map((i) => i.id)).toEqual([1]);
    expect(dropQueued([item(1)], -1).map((i) => i.id)).toEqual([1]);
  });

  it("editQueued：只换目标项正文（去首尾空白），id/引用/次序不动", () => {
    const before = [item(1), item(2), item(3)];
    const after = editQueued(before, 1, "  改好的第二句  ");
    expect(after.map((i) => i.id)).toEqual([1, 2, 3]);
    expect(after[1]?.text).toBe("改好的第二句");
    expect(after[1]?.attachments).toBe(before[1]?.attachments);
    expect(after[0]).toBe(before[0]);
    expect(after[2]).toBe(before[2]);
  });

  it("moveQueued：上/下移只换位置；两端/越界原样返回", () => {
    const before = [item(1), item(2), item(3)];
    expect(moveQueued(before, 0, 1).map((i) => i.id)).toEqual([2, 1, 3]);
    expect(moveQueued(before, 2, -1).map((i) => i.id)).toEqual([1, 3, 2]);
    expect(moveQueued(before, 0, -1).map((i) => i.id)).toEqual([1, 2, 3]);
    expect(moveQueued(before, 2, 1).map((i) => i.id)).toEqual([1, 2, 3]);
    expect(moveQueued(before, 5, -1).map((i) => i.id)).toEqual([1, 2, 3]);
    expect(moveQueued([item(1)], 0, 1)).toHaveLength(1);
  });

  it("editQueued：空文本/纯空白/越界原样返回（不制造空消息、不吞条目）", () => {
    const before = [item(1), item(2)];
    expect(editQueued(before, 0, "   ").map((i) => i.text)).toEqual(before.map((i) => i.text));
    expect(editQueued(before, 0, "").map((i) => i.text)).toEqual(before.map((i) => i.text));
    expect(editQueued(before, 5, "x").map((i) => i.text)).toEqual(before.map((i) => i.text));
    expect(editQueued(before, -1, "x").map((i) => i.text)).toEqual(before.map((i) => i.text));
  });
});

describe("composerLocked（整卡禁用口径，v2.17）", () => {
  it("仅新建往返中与活动会话的门槛锁输入——运行本身不在输入里", () => {
    expect(composerLocked({ creating: false, gateActive: false })).toBe(false);
    expect(composerLocked({ creating: true, gateActive: false })).toBe(true);
    expect(composerLocked({ creating: false, gateActive: true })).toBe(true);
    expect(composerLocked({ creating: true, gateActive: true })).toBe(true);
  });
});

describe("composerLockReason（占位文案与快捷键回执的唯一锁因，2026-10-18）", () => {
  it("优先级：门 > 队列读回 > 新建；未锁 = null", () => {
    expect(composerLockReason({ creating: false, gateActive: false })).toBeNull();
    expect(composerLockReason({ creating: true, gateActive: false })).toBe("creating");
    expect(composerLockReason({ queueLoading: true, creating: false, gateActive: false })).toBe("queue");
    expect(composerLockReason({ creating: false, gateActive: true })).toBe("gate");
    // 门未决时同时碰上队列读回：占位必须说「等你的决定」，不能被队列/创建盖掉。
    expect(composerLockReason({ queueLoading: true, creating: true, gateActive: true })).toBe("gate");
  });
});

describe("askBelongsToSession（审批卡归属，v2.18）", () => {
  it("归属已知：只认本会话那张卡，别人的卡不上屏（此前是渲染最后到达的那张）", () => {
    expect(askBelongsToSession({ sessionId: "甲" }, "甲")).toBe(true);
    expect(askBelongsToSession({ sessionId: "乙" }, "甲")).toBe(false);
  });

  it("归属未知（老载荷／headless）：照旧显示——不静默吞卡，也不猜成当前会话", () => {
    expect(askBelongsToSession({ sessionId: undefined }, "甲")).toBe(true);
    expect(askBelongsToSession({}, "甲")).toBe(true);
    expect(askBelongsToSession({ sessionId: undefined }, null)).toBe(true);
  });

  it("没有卡 ⇒ false；但「有活动会话却配空字符串 id」不算本会话（空串是未知，不是通配）", () => {
    expect(askBelongsToSession(null, "甲")).toBe(false);
    expect(askBelongsToSession(null, null)).toBe(false);
    expect(askBelongsToSession({ sessionId: "" }, "甲")).toBe(true);
  });
});

describe("drainQueue（收束后自动派下一条）", () => {
  it("一次一条、按 FIFO 顺序派到队空", async () => {
    const seen: string[] = [];
    const pending = [item(2), item(3)];
    await drainQueue(
      { text: "消息1", attachments: [] },
      async (msg) => { seen.push(msg.text); await Promise.resolve(); return true; },
      () => pending.shift() ?? null,
    );
    expect(seen).toEqual(["消息1", "消息2", "消息3"]);
  });

  it("run 报 false（本轮失败）即停：剩余队列留在表里，不吞不掉", async () => {
    const seen: string[] = [];
    const pending = [item(2)];
    await drainQueue(
      { text: "消息1", attachments: [] },
      async (msg) => { seen.push(msg.text); return false; },
      () => pending.shift() ?? null,
    );
    expect(seen).toEqual(["消息1"]);
    expect(pending.map((i) => i.id)).toEqual([2]);
  });
});

describe("continueAfterRun（一轮收束后是否续派）", () => {
  it("用户打断是正常收束：aborted=true 不丢后续队列", () => {
    expect(continueAfterRun({ ok: false, aborted: true })).toBe(true);
  });

  it("真实失败停表：只有 ok=false 且非用户打断才不续派", () => {
    expect(continueAfterRun({ ok: false })).toBe(false);
    expect(continueAfterRun({ ok: true })).toBe(true);
  });
});

describe("发送队列持久化载荷", () => {
  it("落盘只保留 text/attachments；读回时重建新的渲染 id", () => {
    const live: QueuedSend[] = [
      { id: 7, text: "重启后继续", attachments: [] },
      { id: 9, text: "带引用", attachments: [{ path: "src/a.ts", kind: "file", explicit: true }] },
    ];
    const entries = toSessionQueueEntries(live);
    expect(entries).toEqual([
      { text: "重启后继续", attachments: [] },
      { text: "带引用", attachments: [{ path: "src/a.ts", kind: "file", explicit: true }] },
    ]);
    let next = 0;
    expect(fromSessionQueueEntries(entries, () => ++next)).toEqual([
      { id: 1, text: "重启后继续", attachments: [] },
      { id: 2, text: "带引用", attachments: [{ path: "src/a.ts", kind: "file", explicit: true }] },
    ]);
  });

  it("占位的 /goal 不落盘：重启后不能把一条没设过目标的消息派出去", () => {
    const entries = toSessionQueueEntries([{ ...item(1), blocked: true }, item(2)]);
    expect(entries).toEqual([{ text: "消息2", attachments: [] }]);
  });
});

describe("shouldHealStaleRun（「打断/停止」陈旧旗自愈，第十三遍）", () => {
  it("真打断了一场 run（cancelOk=true）：不摘——正常收束链自会续派队列", () => {
    expect(shouldHealStaleRun({ cancelOk: true, genAtClick: 3, genNow: 3, flagPresent: true })).toBe(false);
  });

  it("main 无 controller + 旗在 + 无新派活：摘（旧代码 void 掉结果 = 点了像没点，业主实测）", () => {
    expect(shouldHealStaleRun({ cancelOk: false, genAtClick: 3, genNow: 3, flagPresent: true })).toBe(true);
  });

  it("同拍竞态：点击后收束链已先派出下一轮（代号已动）——那是真在跑，不摘", () => {
    expect(shouldHealStaleRun({ cancelOk: false, genAtClick: 3, genNow: 4, flagPresent: true })).toBe(false);
  });

  it("旗已不在（收束链自行摘掉）：无事可做，不摘", () => {
    expect(shouldHealStaleRun({ cancelOk: false, genAtClick: 3, genNow: 3, flagPresent: false })).toBe(false);
  });
});

describe("打断接线哨兵（源码级，第十三遍）", () => {
  const appSrc = readAppSurface();
  const queueSrc = readFileSync(new URL("../src/renderer/send-queue.ts", import.meta.url), "utf8");

  it("runCancel 直呼三处且各有归属：cancelRunHeal、删除前停止、watchdog 对账失败后释放", () => {
    expect(queueSrc).toContain("shouldHealStaleRun");
    // 2026-12-07 第一批 b：watchdog 判死前先向 main 对账（openSession.running）；
    // 只有对账失败（会话删了/主进程不可达）才 runCancel 释放——第三处即此，
    // 不在主进程明确说「还在跑」时乱杀（长工具/长测试的防误杀闸在 watchdog 分支里）。
    // 2026-12-07（运行状态第二批）：第四处 = 「发送时有待批卡」主动打断旧 run
    // （旧卡作废 + 消息排到队首），与上面三处各有归属，不是同一条路径的重复。
    expect(appSrc.match(/agent\.runCancel/g)?.length).toBe(4);
    expect(appSrc).toContain("await window.agent.runCancel(ref.sessionId, ref.workspace).catch(() => undefined);");
    expect(appSrc).toContain("window.agent.runCancel(sid, runWs ?? undefined).then");
    // 删除前停止不沿用 cancelRunHeal（不能把队列续进要删的会话）；但也不许 void 掉应答：
    // 读 ok 判「主进程到底有没有活动 run」，陈旧旗当场摘。
    expect(appSrc).toContain("const res = await window.agent.runCancel(id, workspace ?? undefined).catch(() => null);");
    expect(appSrc).toContain("return res !== null && res.ok === true;");
    expect(appSrc).not.toContain("void window.agent.runCancel(sid);");
    expect(appSrc).not.toContain("void window.agent.runCancel(activeId);");
    expect(appSrc).not.toContain("void window.agent.runCancel(id)");
  });

  it("✘↩ 的 front（以及插话的 steer）一路传到底：Composer → sendWithGoal → send → enqueueQueued(front)", () => {
    // 只把字面量写进 submit、不往下传＝消息仍排到队尾（打断后先发的还是老消息）。
    expect(appSrc).toContain("sendWithGoal(t, attachments, forceQueue ?? false, front ?? false, forceSteer ?? false)");
    expect(appSrc).toContain("enqueueQueued(sendQueue.current.get(sendKey!) ?? []");
    expect(appSrc).toContain("void send(text, attachments, forceQueue, front, forceSteer);");
    expect(appSrc).toContain("return send(cmd.objective, attachments, forceQueue, front, forceSteer);");
  });

  it("⌘↩ 的打断时点接线：onSend 的返回值交给 interruptAfterSend，不再拿到就打断", () => {
    // /goal 要先 await setGoal 才入队；早打断会让收束链先派走老队首（第 1206 页）。
    expect(appSrc).toContain("const dispatched = props.onSend(");
    expect(appSrc).toContain("interruptAfterSend(dispatched, props.onCancel)");
    expect(appSrc).not.toContain("if (opts?.interrupt === true && props.running) props.onCancel();");
  });

  it("三处入口全走 cancelRunHeal：打断并发送 / 停止钮 / Esc 智慧停止（hotkeysRef 两联）", () => {
    // 函数定义、两次快捷键赋值、两个 UI 调用分别计数；注释和模块间传参都不算入口。
    expect(appSrc.match(/const cancelRunHeal = useCallback/g)).toHaveLength(1);
    expect(appSrc.match(/cancelRun: cancelRunHeal/g)).toHaveLength(2);
    expect(appSrc.match(/cancelRunHeal\(activeId\)|props\.cancelRunHeal\(props\.activeId, props\.activeWorkspace\)/g)).toHaveLength(2);
    expect(appSrc).toContain("props.cancelRunHeal(props.activeId, props.activeWorkspace)");
    expect(appSrc).toContain("cancelRunHeal(activeId)");
    expect(appSrc).toContain("cancelRun: cancelRunHeal");
  });

  it("真派活代号：起跑在状态机里领身份（自愈竞态守卫的唯一供数口）", () => {
    // 2026-12-07 第一批 b：代际号收进 run-store（begin 时 +1，读取走 genOf）。
    expect(appSrc).toContain("runStore.begin(key);");
    expect(appSrc).toContain("runStore.genOf(key)");
    expect(appSrc).not.toContain("runGen.current");
  });
});

describe("⌘↩ 的打断时点（第 1206 页：先入队，后打断）", () => {
  it("普通发送同步入队（onSend 返回 undefined）⇒ 当场打断", () => {
    let cancels = 0;
    interruptAfterSend(undefined, () => { cancels += 1; });
    expect(cancels).toBe(1);
  });

  it("/goal 的准备 Promise 未落定 ⇒ 打断不发生；落定为 queued 才打断（只一次）", async () => {
    let release: (d: SendDisposition) => void = () => undefined;
    const prepared = new Promise<SendDisposition>((resolve) => { release = resolve; });
    let cancels = 0;
    interruptAfterSend(prepared, () => { cancels += 1; });
    await Promise.resolve();
    expect(cancels, "setGoal 未回就打断 ⇒ 收束链先派走老队首，新消息反而排后面").toBe(0);
    release("queued");
    await prepared;
    expect(cancels).toBe(1);
  });

  it("起跑/插话/失败都不打断：没排队就没有该打断的旧轮，自己刚起跑的那轮更不能杀", async () => {
    for (const disposition of ["started", "steered", "failed"] as const) {
      let cancels = 0;
      await interruptAfterSend(Promise.resolve(disposition), () => { cancels += 1; });
      expect(cancels, `${disposition} 不该触发打断`).toBe(0);
    }
  });

  it("准备 Promise 拒绝 ⇒ 不打断（失败那一支已把原文还回输入框）", async () => {
    let cancels = 0;
    await interruptAfterSend(Promise.reject(new Error("setGoal failed")), () => { cancels += 1; });
    expect(cancels).toBe(0);
  });

  it("占位解除后的续派等 drain 真正退出，不用有限 microtask 重试（写盘可跨事件循环）", () => {
    const appSrc = readAppSurface();
    expect(appSrc).toContain("drainWaiters.current.get(key)");
    expect(appSrc).toContain("for (const wake of waiters) wake();");
    expect(appSrc).not.toContain("queueMicrotask(() => kick(8))");
  });
});

describe("发送去向的三条路（纯函数判据，不依赖 DOM/运行态；2026-12-07 业主裁：回车=排队）", () => {
  const baseInput = { sessionId: "s1", running: true, forceQueue: false, attachmentCount: 0 };

  it("★ 运行中 + 纯文本 + 没显式插话 ⇒ queue（本批核心：不再默认插话）", () => {
    expect(steerRouteOf(baseInput)).toBe("queue");
  });

  it("★ 显式插话（「插话」钮）+ 无附件 ⇒ steer（送进这一轮，不新开 run）", () => {
    expect(steerRouteOf({ ...baseInput, forceSteer: true })).toBe("steer");
  });

  it("★ 空闲 ⇒ run（不能把「起新一轮」错当插话）", () => {
    expect(steerRouteOf({ ...baseInput, running: false })).toBe("run");
  });

  it("★ 空屏（无会话）⇒ run：插话必须有会话可挂，否则无处可送", () => {
    expect(steerRouteOf({ ...baseInput, sessionId: null })).toBe("run");
  });

  it("★ forceQueue（点「加入队列」钮）⇒ queue：按钮写着「加入队列」就必须真排队", () => {
    expect(steerRouteOf({ ...baseInput, forceQueue: true })).toBe("queue");
  });

  it("★ forceQueue 与 forceSteer 同给 ⇒ queue：显式排队高于一切插话条件", () => {
    expect(steerRouteOf({ ...baseInput, forceQueue: true, forceSteer: true })).toBe("queue");
  });

  it("★ 带附件 ⇒ queue：附件要过引用校验与装载，半路塞进当前轮会绕开校验", () => {
    expect(steerRouteOf({ ...baseInput, attachmentCount: 1 })).toBe("queue");
  });

  it("forceQueue 连附件一起给 ⇒ 仍 queue（两条都指向同一结论，不许互相顶掉）", () => {
    expect(steerRouteOf({ ...baseInput, forceQueue: true, attachmentCount: 2 })).toBe("queue");
  });

  it("★ 应答判据：只认 ok === true；桩/协议兜底的 {} 读成 undefined = 吞消息", () => {
    expect(steerAccepted({ ok: true })).toBe(true);
    expect(steerAccepted({})).toBe(false); // ← 兜底值这条必须判成"没送进去"
    expect(steerAccepted({ ok: false })).toBe(false);
  });
});

describe("queueSnapshotAdoptable（磁盘快照能否覆盖本地队列）", () => {
  const key = "ws-a/session-1";
  const clean = (revisions: ReadonlyMap<string, number>) => queueSnapshotAdoptable({
    key,
    dirtyAtRead: new Set<string>(),
    revisionsAtRead: new Map([[key, 1]]),
    dirtyNow: new Set<string>(),
    revisionsNow: revisions,
  });

  it("读取期间没有本地改动 ⇒ 采纳磁盘快照", () => {
    expect(clean(new Map([[key, 1]]))).toBe(true);
    // 读取前从未改过（revision 缺席）且之后也没改：同样采纳。
    expect(queueSnapshotAdoptable({
      key,
      dirtyAtRead: new Set<string>(),
      revisionsAtRead: new Map<string, number>(),
      dirtyNow: new Set<string>(),
      revisionsNow: new Map<string, number>(),
    })).toBe(true);
  });

  it("★ 读取在飞期间本地改过（revision 前进）⇒ 拒绝：旧快照不许覆盖刚落盘的新消息", () => {
    expect(clean(new Map([[key, 2]]))).toBe(false);
  });

  it("★ 读取前就有未落盘写 ⇒ 拒绝（磁盘比本地旧）", () => {
    expect(queueSnapshotAdoptable({
      key,
      dirtyAtRead: new Set([key]),
      revisionsAtRead: new Map([[key, 1]]),
      dirtyNow: new Set([key]),
      revisionsNow: new Map([[key, 1]]),
    })).toBe(false);
  });

  it("读取后才出现未落盘写 ⇒ 拒绝（回包不许把正在排队的内容抹掉）", () => {
    expect(queueSnapshotAdoptable({
      key,
      dirtyAtRead: new Set<string>(),
      revisionsAtRead: new Map([[key, 1]]),
      dirtyNow: new Set([key]),
      revisionsNow: new Map([[key, 2]]),
    })).toBe(false);
  });

  it("别的会话改了不算：判据只认这张表的键", () => {
    expect(clean(new Map([[key, 1], ["ws-a/other", 5]]))).toBe(true);
  });
});
