// worker 提示里「有哪些工具」必须与其真实工具表一致：审计实测写模式提示只列 9/14、
// 读模式 6/10——模型不知道 list_dir/read_doc/calc/read_image/fs_ops 存在，就不会用。
// 这里按 worker-tool-table 的键域钉住两份提示（新增工具时同步这三处）。
import { describe, expect, it } from "vitest";
import { WORKER_SYSTEM, WORKER_WRITE_SYSTEM } from "../src/agent/worker-prompt";

const READ_TOOLS = ["read_file", "grep", "glob", "lsp", "git_read", "list_dir", "read_doc", "calc", "read_image", "shell_ro"];
const WRITE_ONLY = ["write_file", "edit_file", "fs_ops", "shell_rw", "remember"];

describe("worker 系统提示的工具清单", () => {
  it("读模式列出全部只读工具", () => {
    for (const name of READ_TOOLS) expect(WORKER_SYSTEM).toContain(name);
    expect(WORKER_SYSTEM).not.toContain("write_file");
  });
  it("写模式列出只读 + 写向全部工具", () => {
    for (const name of [...READ_TOOLS.filter((n) => n !== "shell_ro"), ...WRITE_ONLY]) expect(WORKER_WRITE_SYSTEM).toContain(name);
  });
});
