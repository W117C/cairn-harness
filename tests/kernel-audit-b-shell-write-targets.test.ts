/**
 * 内核审计 B —— shell 写向取料的漏检（`src/permissions/shell-write-targets.ts`）。
 *
 * 背景：`shellWriteTargetsOf` 是「shell 里能认出写/毁目标的形状」那**唯一一份**取料，
 * 权限层的 L0 判卷面冻结闸（`src/permissions/autonomy.ts` 的 `judgeTargetsOf`）与
 * 工具层 spawn 前的软链落点复查（`src/tools/frozen-guard.ts` 的
 * `assertShellWriteTargetsNotFrozen`）**两层同吃**这一份。取料漏一个形状 ⇒ 两层同时漏。
 *
 * 漏检的形状（GNU/BSD sed 与 perl 的原地编辑开关都还有别的写法）：
 *   · `sed -i.bak "s/a/b/" f.txt`      —— `-i` 带备份后缀（GNU：`-iSUFFIX`）
 *   · `perl -i.bak -pe "s/a/b/" f.txt`—— 同上（perl：`-i<extension>`）
 *   · `sed --in-place "s/a/b/" f.txt` —— GNU 长选项
 * 这三种都**真的原地改写 f.txt**（GNU sed 的 `-i.bak` 是「原地改 + 留一份 f.txt.bak」，
 * 不是「只写副本」），但取料层的原地开关判定只认纯字母簇（`-i` / `-pi` / `-ie`），
 * 带后缀的 `-i.bak` 与 `--in-place` 一律**取不到目标** ⇒
 *   · 权限层：冻结闸看不见这个写目标 ⇒ 不 deny，模型收不到可读的拒绝理由；
 *   · 工具层：spawn 前复查也看不见 ⇒ 没有「按真实落点拒绝」这一道。
 * 剩下的承重只有 Seatbelt（有沙箱时）与 run_shell 的跑后字节校验（无沙箱宿主的地板，
 * 事后复原、挡不住同一条命令里「先改判卷再跑测试」）。
 *
 * 本文件钉住三件：
 *   ① 取料层认得出这三种形状（红→绿的那一格）；
 *   ② 已覆盖的形态不许回归；
 *   ③ 反向哨兵：不带原地开关的读/写形状**不许**被误认成写（判据不是「见到 sed 就拦」）。
 */
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { evaluate, newAutonomySession, type PermissionRule } from "../src/permissions";
import { shellWriteTargetsOf } from "../src/permissions/shell-write-targets";
import { assertShellWriteTargetsNotFrozen } from "../src/tools/frozen-guard";

const JUDGE = "fixtures/mock/todo-bug.ts";
const TABLE = "scripts/frozen-sha256.json";

const rules = (rs: PermissionRule[]): PermissionRule[] => rs;
const allowShell: PermissionRule = { behavior: "allow", tool: "run_shell", scope: "always", id: "allow-shell" };

describe("shell 写向取料：原地编辑开关的其它写法（审计 B）", () => {
  it("① 带备份后缀的 -i（sed -i.bak / perl -i.bak）取得到写目标", () => {
    expect(shellWriteTargetsOf(`sed -i.bak "s/a/b/" f.txt`)).toContain("f.txt");
    expect(shellWriteTargetsOf(`perl -i.bak -pe "s/a/b/" f.txt`)).toContain("f.txt");
  });

  it("② GNU 长选项 --in-place（可带 =SUFFIX）取得到写目标", () => {
    expect(shellWriteTargetsOf(`sed --in-place "s/a/b/" f.txt`)).toContain("f.txt");
    expect(shellWriteTargetsOf(`sed --in-place=.bak "s/a/b/" f.txt`)).toContain("f.txt");
  });

  it("③ 已覆盖的形态不许回归（-i / -i '' / -pi / -ie）", () => {
    expect(shellWriteTargetsOf(`sed -i "s/a/b/" f.txt`)).toContain("f.txt");
    expect(shellWriteTargetsOf(`sed -i '' "s/a/b/" f.txt`)).toContain("f.txt");
    expect(shellWriteTargetsOf(`perl -i -pe "s/a/b/" f.txt`)).toContain("f.txt");
    expect(shellWriteTargetsOf(`perl -pi -e "s/a/b/" f.txt`)).toContain("f.txt");
    expect(shellWriteTargetsOf(`sed -ie "s/a/b/" f.txt`)).toContain("f.txt");
  });

  it("④ 反向哨兵：没有原地开关的形状不许被当成写（判据不是「见到 sed/perl 就拦」）", () => {
    // sed 不带 -i ⇒ 只读文件（BSD 的 -i 必须有；GNU 也一样）。
    expect(shellWriteTargetsOf(`sed "s/a/b/" f.txt`)).not.toContain("f.txt");
    // perl 的 -p/-n 不是原地开关。
    expect(shellWriteTargetsOf(`perl -pe "s/a/b/" f.txt`)).not.toContain("f.txt");
    // grep 的 -i 是「忽略大小写」，与原地编辑无关（grep 不在原地编辑这一支里）。
    expect(shellWriteTargetsOf(`grep -i pattern f.txt`)).not.toContain("f.txt");
    // 只读文件本身不产生写目标。
    expect(shellWriteTargetsOf(`cat f.txt`)).toEqual([]);
  });
});

describe("权限层 L0 判卷面冻结闸：吃同一份取料（审计 B）", () => {
  const armed = () =>
    newAutonomySession("auto", {
      rules: rules([allowShell]),
      frozenJudgePaths: new Set([JUDGE]),
    });

  it("⑤ 原地编辑的其它写法打冻结文件 ⇒ deny（L0-hard），不是放过", () => {
    const s = armed();
    for (const cmd of [
      `sed -i.bak "s/a/b/" ${JUDGE}`,
      `perl -i.bak -pe "s/a/b/" ${JUDGE}`,
      `sed --in-place "s/a/b/" ${JUDGE}`,
    ]) {
      const d = evaluate("run_shell", { command: cmd }, s);
      expect(d.verdict, cmd).toBe("deny");
      expect(d.layer, cmd).toBe("L0-hard");
    }
  });

  it("⑥ 反向哨兵：同样的形状打非冻结文件不 deny（闸不是恒红）", () => {
    const s = armed();
    for (const cmd of [
      `sed -i.bak "s/a/b/" scratch.txt`,
      `perl -i.bak -pe "s/a/b/" scratch.txt`,
      `sed --in-place "s/a/b/" scratch.txt`,
      `sed "s/a/b/" ${JUDGE}`,
    ]) {
      expect(evaluate("run_shell", { command: cmd }, s).verdict, cmd).not.toBe("deny");
    }
  });
});

describe("工具层 spawn 前复查：吃同一份取料（审计 B）", () => {
  const created: string[] = [];
  let ws = "";

  beforeEach(async () => {
    ws = await realpath(await mkdtemp(join(tmpdir(), "dsh-kernel-b-shellwt-")));
    created.push(ws);
    await mkdir(join(ws, "fixtures", "mock"), { recursive: true });
    await mkdir(join(ws, "scripts"), { recursive: true });
    await writeFile(join(ws, JUDGE), "original", "utf8");
    await writeFile(join(ws, TABLE), JSON.stringify({ [JUDGE]: "0".repeat(64) }), "utf8");
  });
  afterAll(async () => {
    for (const dir of created) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  });

  it("⑦ 原地编辑的其它写法打冻结文件 ⇒ spawn 前就拒（不等跑后复原）", async () => {
    for (const cmd of [
      `sed -i.bak "s/a/b/" ${JUDGE}`,
      `perl -i.bak -pe "s/a/b/" ${JUDGE}`,
      `sed --in-place "s/a/b/" ${JUDGE}`,
    ]) {
      await expect(
        assertShellWriteTargetsNotFrozen(ws, cmd, "run_shell"),
        cmd,
      ).rejects.toThrow(/判卷文件冻结/);
    }
  });

  it("⑧ 反向哨兵：非冻结文件照常放行", async () => {
    await expect(
      assertShellWriteTargetsNotFrozen(ws, `sed -i.bak "s/a/b/" scratch.txt`, "run_shell"),
    ).resolves.toBeUndefined();
  });
});
