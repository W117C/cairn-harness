// 侧栏 ↑↓ 导航判卷（2026-10-18 补 roving focus）。
//
// 缺口：会话行每行都可 Tab、可 Enter/Space 打开，但**没有方向键**——也没有 listbox/option 结构。
// 后果：① 换会话得逐行 Tab，还要穿过每行行内的「…」按钮，二十个会话就是二十次 Tab；
//       ② 读屏念不出「第几项 / 共几项」，也无从判断列表边界。
// 修法：.sidenav 升为 role=listbox，行升为 role=option（带 aria-selected / posinset / setsize），
//       ↑/↓ 在**看得见**的行之间移动焦点（折叠组的行仍在 DOM 里，必须滤掉）。
// 选中语义不变：option 的激活键仍是 Enter/Space，与 activates() 同口径。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readAppSurface } from "./helpers/app-surface";

const sidebar = readFileSync(fileURLToPath(new URL("../src/renderer/components/Sidebar.tsx", import.meta.url)), "utf8");

describe("侧栏会话列表 ARIA 结构", () => {
  it(".sidenav 是 listbox（一组可选项、一次选一个的正解）", () => {
    // 2026-12-02：nav 属性拆成了多行（加了 data-single-workspace），所以分两段验，
    // 不再钉「同一行里连着出现」。钉的是**语义**（它是 listbox 且有名字），不是排版。
    expect(sidebar).toContain('className="sidenav"');
    expect(sidebar).toContain('role="listbox"');
  });

  it("行是 option，带选中态与位置读数", () => {
    expect(sidebar).toContain("role=\"option\"");
    expect(sidebar).toContain("aria-selected={s.id === props.activeId}");
    expect(sidebar).toContain("aria-posinset={props.posInSet}");
    expect(sidebar).toContain("aria-setsize={props.setSize}");
  });

  it("位置读数由渲染序算出（与 ↑↓ 依据同源）", () => {
    expect(sidebar).toContain("const flatOrder: WorkspaceSession[] = [];");
    expect(sidebar).toContain("const positionOf = new Map<WorkspaceSession, number>();");
    expect(sidebar).toContain("posInSet={positionOf.get(s) ?? 1}");
    // 否定断言读整个应用面：位置读数若搬进行组件，读 Sidebar 单文件会空过
    expect(readAppSurface()).not.toContain("posInSet={flatOrder.indexOf(s) + 1}");
    expect(sidebar).toContain("setSize={flatOrder.length}");
    expect(sidebar).toContain("positionOf.set(s, flatOrder.length);");
    // 归档组在末尾（与渲染顺序一致，不能漏）
    expect(sidebar).toContain("for (const s of visibleArchived) {");
  });

  it("不再把行当裸 button（那会儿读屏报不出位置）", () => {
    const rowAt = sidebar.indexOf('data-session-id={s.id}');
    // 锚点找不到时 slice(-201, 199) 会读文件尾巴（非空），下面那条否定断言就会空过。
    expect(rowAt, "Sidebar 里找不到会话行的 data-session-id ⇒ 反向锚会读文件尾巴空过").toBeGreaterThan(-1);
    const row = sidebar.slice(Math.max(0, rowAt - 200), rowAt + 200);
    expect(row).toContain("data-session-id={s.id}");
    expect(row).not.toContain('role="button"');
  });
});

describe("↑↓ 在会话之间移动焦点", () => {
  it("↑/↓ 都接，且 preventDefault（否则页面跟着滚）", () => {
    const at = sidebar.indexOf('if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;');
    expect(at).toBeGreaterThan(-1);
    const seg = sidebar.slice(at, at + 900);
    expect(seg).toContain("e.preventDefault()");
    expect(seg).toContain('e.key === "ArrowDown" ? 1 : -1');
  });

  it("Enter/Space 仍打开（选中语义不因改 role 而变）", () => {
    const at = sidebar.indexOf('if (e.key === "Enter" || e.key === " ") { e.preventDefault(); props.onOpen(s.id, s.workspace); return; }');
    expect(at).toBeGreaterThan(-1);
  });

  it("只把看得见的行算进移动序列（折叠组仍在 DOM 里）", () => {
    expect(sidebar).toContain('.querySelectorAll<HTMLElement>(".session")');
    expect(sidebar).toContain("el.getClientRects().length > 0");
    // 反向：不能用 [inert] 判（折叠组用的是 visibility:hidden，不是 inert）；读整个应用面
    expect(readAppSurface()).not.toContain('".session:not([inert])"');
  });

  it("Shift+F10 / ContextMenu 可从键盘打开行菜单（右键等价）", () => {
    expect(sidebar).toContain('if ((e.key === "F10" && e.shiftKey) || e.key === "ContextMenu")');
    expect(sidebar).toContain("setCtxOpen(true)");
    expect(sidebar).toContain("ctxByKeyboard.current = true");
    expect(sidebar).toContain("onCloseAutoFocus");
    expect(sidebar).toContain("rowRef.current?.focus()");
    expect(sidebar).toContain("置顶会重排列表");
  });

  it("Home/End 跳到可见列表首尾（标准 listbox 语义）", () => {
    expect(sidebar).toContain('if (e.key === "Home" || e.key === "End")');
    expect(sidebar).toContain('e.key === "Home" ? rows[0] : rows[rows.length - 1]');
  });

  it("到边界不环绕（rows[at±1] 为 undefined 时静默不动）", () => {
    expect(sidebar).toContain("next?.focus()");
    // 没有取模 ⇒ 首行按 ↑、末行按 ↓ 都是 no-op，不跳到另一端。全应用禁令：读面不读
    // Sidebar 单文件（行移动逻辑搬去 hook/子组件后，单文件否定会空过；第 1305 页口径）。
    expect(readAppSurface()).not.toMatch(/rows\[\(at \+ [^)]*\) % rows\.length\]/);
  });

  it("行内「…」按钮的方向键不冒泡触发行移动（只在宿主聚焦时处理）", () => {
    expect(sidebar).toContain("if (props.renaming || e.target !== e.currentTarget) return;");
  });
});
