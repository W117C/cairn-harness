import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { MemorySnapshot } from "../../../src/main/ipc-protocol";
import { MemoryPane, updateMemoryTopicStatus } from "../src/renderer/components/MemoryPane";

const snap: MemorySnapshot = {
  project: {
    path: "/workspace/.agent/memory",
    index: "- indent-rule · project · 2026-11-05T10:00:00.000Z · 使用制表符缩进\n",
    pendingExternalRefs: [],
    topics: [
      {
        topic: "indent-rule",
        type: "project",
        modified: "2026-11-05T10:00:00.000Z",
        bytes: 120,
        body: "所有 TypeScript 文件使用制表符缩进。",
        tier: "rule",
        status: "active",
        source: "user_override",
        confirmedAt: "2026-11-05T10:00:00.000Z",
        supersedes: "旧规则：使用 2 个空格缩进",
      },
      {
        topic: "paused-rule",
        type: "project",
        modified: "2026-11-04T09:00:00.000Z",
        bytes: 80,
        body: "暂时停用的校验规范。",
        tier: "candidate",
        status: "paused",
        source: "session_distill",
        confirmedAt: "2026-11-04T09:00:00.000Z",
      },
    ],
  },
  global: {
    path: "/home/.cairn/memory",
    index: null,
    pendingExternalRefs: [],
    topics: [
      {
        topic: "revoked-pref",
        type: "user",
        modified: "2026-11-03T08:00:00.000Z",
        bytes: 64,
        body: "已撤销的旧偏好。",
        tier: "preference",
        status: "revoked",
        source: "user_explicit",
        confirmedAt: "2026-11-03T08:00:00.000Z",
      },
    ],
  },
};

describe("MemoryPane governance UI (M3 Track B)", () => {
  it("renders tier, status, and source badges on memory cards", () => {
    const html = renderToStaticMarkup(<MemoryPane snap={snap} onError={() => {}} refresh={() => {}} />);
    expect(html).toContain('data-memory-tier="rule"');
    expect(html).toContain('data-memory-tier="candidate"');
    expect(html).toContain('data-memory-tier="preference"');
    expect(html).toContain('data-memory-status="active"');
    expect(html).toContain('data-memory-status="paused"');
    expect(html).toContain('data-memory-status="revoked"');
    expect(html).toContain(">生效中<");
    expect(html).toContain(">已暂停<");
    expect(html).toContain(">已撤销<");
    expect(html).toContain("用户覆盖");
    expect(html).toContain("会话沉淀");
  });

  it("renders provenance, confirmedAt, supersedes, and Pause/Revoke/Delete controls in the drawer", () => {
    const activeHtml = renderToStaticMarkup(
      <MemoryPane snap={snap} onError={() => {}} refresh={() => {}} initialSelected="project:indent-rule" />,
    );
    expect(activeHtml).toContain("<h3>治理与来源</h3>");
    expect(activeHtml).toContain("规则 (rule)");
    expect(activeHtml).toContain("用户覆盖 (user_override)");
    expect(activeHtml).toContain("旧规则：使用 2 个空格缩进");
    expect(activeHtml).toContain("确认时间：");
    expect(activeHtml).toContain(">暂停<");
    expect(activeHtml).toContain(">撤销<");
    expect(activeHtml).toContain(">删除主题<");

    const pausedHtml = renderToStaticMarkup(
      <MemoryPane snap={snap} onError={() => {}} refresh={() => {}} initialSelected="project:paused-rule" />,
    );
    expect(pausedHtml).toContain(">恢复<");
    expect(pausedHtml).toContain(">撤销<");
  });

  it("calls setMemoryStatus for Pause, Resume, and Revoke and reports errors cleanly", async () => {
    const setMemoryStatus = vi.fn(async () => ({ ok: true }));
    const onError = vi.fn();
    const onSuccess = vi.fn();
    const refresh = vi.fn();

    await updateMemoryTopicStatus("project", "indent-rule", "paused", {
      setMemoryStatus,
      onError,
      onSuccess,
      refresh,
    });
    expect(setMemoryStatus).toHaveBeenLastCalledWith("project", "indent-rule", "paused");
    expect(onSuccess).toHaveBeenLastCalledWith("已暂停该记忆主题");
    expect(refresh).toHaveBeenCalledTimes(1);

    await updateMemoryTopicStatus("project", "indent-rule", "active", {
      setMemoryStatus,
      onError,
      onSuccess,
      refresh,
    });
    expect(setMemoryStatus).toHaveBeenLastCalledWith("project", "indent-rule", "active");
    expect(onSuccess).toHaveBeenLastCalledWith("已恢复该记忆主题");
    expect(refresh).toHaveBeenCalledTimes(2);

    await updateMemoryTopicStatus("global", "revoked-pref", "revoked", {
      setMemoryStatus,
      onError,
      onSuccess,
      refresh,
    });
    expect(setMemoryStatus).toHaveBeenLastCalledWith("global", "revoked-pref", "revoked");
    expect(onSuccess).toHaveBeenLastCalledWith("已撤销该记忆主题");
    expect(refresh).toHaveBeenCalledTimes(3);
    expect(onError).not.toHaveBeenCalled();

    const failSetStatus = vi.fn(async () => ({ ok: false, error: "topic 不存在" }));
    await updateMemoryTopicStatus("project", "missing", "paused", {
      setMemoryStatus: failSetStatus,
      onError,
      onSuccess,
      refresh,
    });
    expect(onError).toHaveBeenCalledWith("topic 不存在");
  });

  it("wires setMemoryStatus and deleteMemory directly to window.agent in MemoryPane.tsx", () => {
    const src = readFileSync(fileURLToPath(new URL("../src/renderer/components/MemoryPane.tsx", import.meta.url)), "utf8");
    expect(src).toContain("window.agent.setMemoryStatus");
    expect(src).toContain("window.agent.deleteMemory(ask.layer, ask.topic)");
  });
});
