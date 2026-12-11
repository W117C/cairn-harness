import "./helpers/dom-host-install";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "../../../src/events";
import type { DiffHunkView, DiffLineView } from "../../../src/main/change-diff";
import { ChangesPane } from "../src/renderer/components/ChangesPane";
import { DiffView } from "../src/renderer/components/DiffView";
import { fire, type ElementNode } from "./helpers/dom-host";

let host: ElementNode;
let root: Root;
const originalAgent = window.agent;

beforeEach(() => {
  const element = document.body.appendChild(document.createElement("div"));
  host = element as unknown as ElementNode;
  root = createRoot(element);
});

afterEach(() => {
  act(() => root.unmount());
  host.parentNode?.removeChild(host);
  Object.defineProperty(window, "agent", { configurable: true, value: originalAgent });
});

async function render(view: ReactNode): Promise<void> {
  await act(async () => { root.render(view); });
}

function button(label: string): ElementNode {
  const element = host.querySelectorAll("button").find((item) => item.textContent === label);
  if (element === undefined) throw new Error(`Missing button: ${label}`);
  return element;
}

function click(element: ElementNode): void {
  act(() => { fire(element, "onClick"); });
}

function addedHunk(first: number, count: number): DiffHunkView {
  return {
    header: `@@ -0,0 +${String(first)},${String(count)} @@`,
    lines: Array.from({ length: count }, (_, i) => ({
      kind: "add", oldNo: null, newNo: first + i, text: `new line ${String(first + i)}`,
    })),
  };
}

function eventsWithFiles(count: number): AgentEvent[] {
  const events: AgentEvent[] = [{ type: "user_message", ts: 1, content: "Update files" }];
  for (let i = 1; i <= count; i += 1) {
    const id = `write-${String(i)}`;
    events.push(
      { type: "tool_call", ts: i * 2, id, name: "edit_file", args: { path: `file-${String(i)}.ts` } },
      { type: "tool_result", ts: i * 2 + 1, callId: id, ok: true, output: "", change: "modified" },
    );
  }
  return events;
}

function fileButton(path: string): ElementNode | undefined {
  return host.querySelectorAll(".change-item").find((item) => item.querySelector(".path")?.textContent === path);
}

describe("大差异分批挂载", () => {
  it("400 行完整渲染，401 行只挂载首批", async () => {
    await render(<DiffView hunks={[addedHunk(1, 400)]} />);
    expect(host.querySelectorAll(".diff-line")).toHaveLength(400);
    expect(host.querySelector(".diff-chunk-controls")).toBeNull();

    await render(<DiffView hunks={[addedHunk(1, 401)]} />);
    expect(host.querySelectorAll(".diff-line")).toHaveLength(200);
    expect(host.textContent).not.toContain("new line 401");
  });

  it("跨 hunk 按批追加，可以收起或显示全部已加载行", async () => {
    await render(<DiffView hunks={[addedHunk(1, 151), addedHunk(300, 380)]} truncated />);
    expect(host.querySelectorAll(".diff-line")).toHaveLength(200);
    expect(host.querySelectorAll(".diff-hunk-head")).toHaveLength(2);
    expect(host.textContent).not.toContain("new line 679");

    click(button("显示更多行"));
    expect(host.querySelectorAll(".diff-line")).toHaveLength(400);
    click(button("收起更多行"));
    expect(host.querySelectorAll(".diff-line")).toHaveLength(200);

    click(button("显示全部行"));
    expect(host.querySelectorAll(".diff-line")).toHaveLength(531);
    expect(host.querySelectorAll(".diff-hunk-head")).toHaveLength(2);
    expect(host.textContent).toContain("new line 679");
    expect(host.textContent).toContain("已截断");
    click(button("收起更多行"));
    expect(host.querySelectorAll(".diff-line")).toHaveLength(200);
  });

  it("并排配对完整保留，定位和评注可用于后段行", async () => {
    const oldLines: DiffLineView[] = Array.from({ length: 500 }, (_, i) => ({
      kind: "del", oldNo: i + 1, newNo: null, text: `old line ${String(i + 1)}`,
    }));
    const hunks = [{ ...addedHunk(1, 500), lines: [...oldLines, ...addedHunk(1, 500).lines] }];
    const onComment = vi.fn();
    await render(<DiffView
      hunks={hunks}
      initialView="split"
      focus={{ side: "new", line: 450, seq: 1 }}
      comment={{ keyPrefix: "file.ts|", comments: new Map(), onComment }}
    />);

    const rows = host.querySelectorAll(".diff-split-row");
    expect(rows).toHaveLength(300);
    expect(rows[0]?.querySelectorAll(".txt").map((item) => item.textContent)).toEqual(["old line 1", "new line 1"]);
    expect(rows.some((row) => row.textContent.includes("new line 300"))).toBe(false);
    const target = rows.find((row) => row.querySelectorAll(".txt")[1]?.textContent === "new line 450");
    expect(target?.querySelectorAll(".txt").map((item) => item.textContent)).toEqual(["old line 450", "new line 450"]);
    expect(document.activeElement).toBe(target);

    click(target!.querySelector(".dl-comment")!);
    const editor = host.querySelector("textarea")!;
    expect(document.activeElement).toBe(editor);
    act(() => {
      editor.value = "Please simplify this line";
      fire(editor, "onChange");
    });
    click(button("保存评论"));
    expect(onComment).toHaveBeenCalledWith("file.ts|new:450", "Please simplify this line");
    click(button("统一"));
    expect(host.querySelectorAll(".diff-line")).toHaveLength(400);
    expect(host.textContent).toContain("new line 450");
  });
});

describe("变更窗格的大文件列表", () => {
  it("30 个文件全显示，超过后逐批追加、展开全部并收起", async () => {
    await render(<ChangesPane events={eventsWithFiles(30)} />);
    expect(host.querySelectorAll(".change-item")).toHaveLength(30);
    expect(host.querySelector(".diff-chunk-controls")).toBeNull();

    await render(<ChangesPane events={eventsWithFiles(65)} />);
    expect(host.querySelectorAll(".change-item")).toHaveLength(30);
    expect(fileButton("file-65.ts")).toBeUndefined();
    click(button("显示更多文件"));
    expect(host.querySelectorAll(".change-item")).toHaveLength(60);
    click(button("显示全部文件"));
    expect(host.querySelectorAll(".change-item")).toHaveLength(65);
    expect(fileButton("file-65.ts")).toBeDefined();
    click(button("收起更多文件"));
    expect(host.querySelectorAll(".change-item")).toHaveLength(30);
  });

  it("跳到未挂载的文件，只请求该文件并能定位其中的后段行", async () => {
    const path = "file-95.ts";
    const changeDiff = vi.fn().mockResolvedValue({
      ok: true, path, hunks: [addedHunk(1, 700)], created: false, truncated: false, bytes: { before: 0, after: 0 },
    });
    Object.defineProperty(window, "agent", { configurable: true, value: { changeDiff } });
    const events = eventsWithFiles(100);
    await render(<ChangesPane events={events} />);
    expect(fileButton(path)).toBeUndefined();
    expect(changeDiff).not.toHaveBeenCalled();

    await render(<ChangesPane events={events} focus={{ round: 1, path, seq: 1 }} />);
    expect(fileButton(path)?.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(fileButton(path));
    expect(host.querySelectorAll(".change-item").length).toBeLessThanOrEqual(60);
    expect(fileButton("file-70.ts")).toBeUndefined();
    expect(changeDiff).toHaveBeenCalledExactlyOnceWith({ path });

    await render(<ChangesPane events={events} focus={{ round: 1, path, seq: 2, line: { side: "new", line: 650 } }} />);
    expect(host.querySelectorAll(".diff-line")).toHaveLength(300);
    expect(document.activeElement?.textContent).toContain("new line 650");
    expect(changeDiff).toHaveBeenCalledTimes(1);
  });
});
