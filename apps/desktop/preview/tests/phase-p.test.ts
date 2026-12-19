import assert from "node:assert/strict"
import test from "node:test"
import { advance, examples, hasChanges, lastTurn, session, submit, type Session } from "../src/phase-p/session"

function draft(s: Session, text: string) {
  return { ...s, draft: { text, attachments: [] } }
}

test("待授权和失败示例不会提前展示完成结果", () => {
  const pending = examples().filter(s => s.turns[0].phase !== "done")
  assert.deepEqual(pending.map(s => s.turns[0].phase), ["approval", "failed"])
  for (const s of pending) {
    assert.equal(s.turns[0].length, 0)
    assert.equal(hasChanges(s), false)
    assert.deepEqual(advance(s), s)
  }
  assert.equal(hasChanges(lastTurn(pending[0], { phase: "denied" })), false)
})

test("补充、排队和打断相互独立，排队消息保留原模式", () => {
  const current = submit(draft(session("a"), "检查布局"), "send", true)
  const steered = submit(draft(current, "关注窄窗"), "send", true)
  const queued = submit(draft(steered, "继续"), "queue", false)
  assert.equal(queued.turns.length, 1)
  assert.deepEqual(queued.turns[0].additions, ["关注窄窗"])
  assert.equal(queued.turns[0].phase, "reading")
  const next = submit(draft(queued, "重新开始"), "interrupt", true)
  assert.deepEqual(next.turns.map(t => t.phase), ["stopped", "reading"])
  assert.equal(next.queue.length, 1)
  assert.equal(advance(lastTurn(next, { phase: "done" })).turns.at(-1)?.demo, "preview")
})

test("允许一次不会自动授权下一轮，排队期间的草稿保留", () => {
  const gate = advance(submit(draft(session("b"), "修改侧栏"), "send", true))
  const queued = submit(draft(gate, "修改背景色"), "queue", true)
  assert.equal(advance(queued).turns[0].phase, "approval")
  let active = draft(lastTurn(queued, { phase: "working" }), "未发送")
  for (let i = 0; i < 100 && active.turns.length === 1; i++) active = advance(active)
  assert.equal(active.turns.length, 2)
  assert.equal(hasChanges(active), true)
  assert.equal(active.draft.text, "未发送")
  assert.equal(advance(active).turns[1].phase, "approval")
})
