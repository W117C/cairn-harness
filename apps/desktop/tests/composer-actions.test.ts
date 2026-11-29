// P2 环境行/worktree 行的路由裁决判卷（纯函数；调用点接线在 composer/WorkbenchView 两端）。
import { describe, expect, it, vi } from "vitest";
import {
  routeComposerEnvironment,
  routeComposerWorktreeAction,
  type ComposerWorktreeAction,
} from "../src/renderer/components/composer/composer-actions";

const PROJECT = { id: "p1", path: "/ws/demo", name: "Demo", createdAt: 1, missing: false } as never;

describe("routeComposerEnvironment", () => {
  it("null = 本机：走 useThisComputer，不碰项目切换", () => {
    const pickProject = vi.fn();
    const useThisComputer = vi.fn();
    routeComposerEnvironment(null, { pickProject, useThisComputer });
    expect(useThisComputer).toHaveBeenCalledTimes(1);
    expect(pickProject).not.toHaveBeenCalled();
  });

  it("真实项目：走 pickProject（原样透传）", () => {
    const pickProject = vi.fn();
    const useThisComputer = vi.fn();
    routeComposerEnvironment(PROJECT, { pickProject, useThisComputer });
    expect(pickProject).toHaveBeenCalledWith(PROJECT);
    expect(useThisComputer).not.toHaveBeenCalled();
  });
});

describe("routeComposerWorktreeAction", () => {
  const session = { id: "s1", workspace: "/ws/demo", isolated: true } as never;
  const routes = () => ({ confirm: vi.fn(), execute: vi.fn() });

  it("无会话 fail-closed：既不确认也不执行", () => {
    const r = routes();
    routeComposerWorktreeAction("merge", null, r);
    expect(r.confirm).not.toHaveBeenCalled();
    expect(r.execute).not.toHaveBeenCalled();
  });

  it("破坏性动作（非 create/merge）先确认，不直接执行", () => {
    const r = routes();
    routeComposerWorktreeAction("discard" as ComposerWorktreeAction, session, r);
    expect(r.confirm).toHaveBeenCalledWith(session);
    expect(r.execute).not.toHaveBeenCalled();
  });

  it("create 与 merge 直跑", () => {
    for (const action of ["create", "merge"] as const) {
      const r = routes();
      routeComposerWorktreeAction(action, session, r);
      expect(r.execute).toHaveBeenCalledWith(action, session);
      expect(r.confirm).not.toHaveBeenCalled();
    }
  });
});
