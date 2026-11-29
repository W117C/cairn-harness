// P2 Task 4：官方 conversation 原语（消息动作 / 工具步骤簇 / 提问卡）。
//
// 这条判卷钉的是**官方契约**，不是某个组件长什么样：
//   - 十个 `data-cds` 标记必须在**应用面**上真实存在（readAppSurface，不读单文件——
//     代码搬走时单文件判卷会静默失明）；
//   - 每个新原语的 DOM 祖先关系必须满足官方选择器
//     （`components.json` 的 sampleSelectors 是唯一事实源）：
//       TurnStatus / TurnStatusStep → AssistantMessage[data-cds-reply-type] 内，
//         且步骤是 `>div:first-child` 结构；
//       DiffIndicator[data-variant=text] → [data-cds-reply-type] 内；
//       FileDiff → AssistantMessage 下的容器型组件；
//       MessageAttachmentsFile / Quote → MessageAttachments[data-fit=natural][data-natural-tiles] 的子元素。
//
// 为什么先钉契约再钉外观：`message-user` / `message-assistant` / `tool-step`
// 在封存语料里读不出来，所以这一批**不签视觉一致**——签的是「结构与官方选择器对得上」。
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { render } from "./helpers/render";
import { readAppSurface } from "./helpers/app-surface";
import { fire, reactPropsOf, type ElementNode } from "./helpers/dom-host";
import { OfficialTurnStatus } from "../src/renderer/components/conversation/OfficialTurnStatus";
import { OfficialMessageActions } from "../src/renderer/components/conversation/OfficialMessageActions";
import { OfficialAskUserQuestion } from "../src/renderer/components/conversation/OfficialAskUserQuestion";
import { Stream } from "../src/renderer/components/Stream";
import type { StreamRow } from "../src/renderer/projections";
import { ClarifyCard } from "../src/renderer/components/ClarifyCard";
import { ApprovalCard } from "../src/renderer/components/ApprovalCard";
import { setLocale } from "../src/renderer/state/locale";
import type { AskPayload } from "../../../src/main/ipc-protocol";

describe("P2 Task 4：官方 conversation 原语（应用面标记）", () => {
  it("官方消息、附件、动作、差异标记覆盖应用面", () => {
    const surface = readAppSurface();
    for (const marker of [
      "UserMessage",
      "AssistantMessage",
      "Prose",
      "MessageActions",
      "MessageAttachments",
      "MessageAttachmentsImage",
      "MessageAttachmentsFile",
      "MessageAttachmentsQuote",
      "DiffIndicator",
      "FileDiff",
    ]) {
      expect(surface, marker).toContain(`data-cds="${marker}"`);
    }
  });
});

describe("P2 Task 4：OfficialTurnStatus（工具步骤簇）", () => {
  it("工具簇渲染官方步骤语义，同时保留真实输出", () => {
    const host = document.createElement("div");
    render(
      <OfficialTurnStatus
        steps={[{ id: "read", label: "Read file", state: "ok", detail: "src/example.ts" }]}
        expanded
        onExpandedChange={() => {}}
      />,
      host,
    );
    expect(host.querySelector('[data-cds="TurnStatus"]')).not.toBeNull();
    expect(host.querySelectorAll('[data-cds="TurnStatusStep"]')).toHaveLength(1);
    expect(host.textContent).toContain("Read file");
  });

  it("步骤容器必须是 TurnStatus 的首个 div 子元素（官方选择器要求 >div:first-child）", () => {
    // 官方 CSS 的选择器是
    //   [data-cds=TurnStatus] > div:first-child
    //   [data-cds=TurnStatusStep] > div:first-child
    // 也就是说 TurnStatus 下面**第一层 div** 就是步骤容器，每个步骤自己也是一个容器，
    // 步骤标签在它自己的首个 div 里。结构错了官方样式就整段不生效。
    const host = document.createElement("div");
    render(
      <OfficialTurnStatus
        steps={[
          { id: "a", label: "Read file", state: "ok" },
          { id: "b", label: "Write file", state: "running" },
        ]}
        expanded
        onExpandedChange={() => {}}
      />,
      host,
    );
    const status = host.querySelector('[data-cds="TurnStatus"]');
    expect(status).not.toBeNull();
    // TurnStatus 的首个元素子节点必须是一个 div。
    const firstElement = status!.children[0];
    expect(firstElement?.localName, "TurnStatus 的首个元素子节点必须是 div").toBe("div");
    // 每个步骤自己也是一个 div 容器。
    const steps = host.querySelectorAll('[data-cds="TurnStatusStep"]');
    expect(steps.length).toBe(2);
    for (const step of steps) {
      expect(step.localName, "TurnStatusStep 必须是 div").toBe("div");
      expect(step.children[0]?.localName, "TurnStatusStep 的首个元素子节点必须是 div").toBe("div");
    }
  });

  it("步骤状态是可见的（四态各自可辨），不是只藏在 data 属性里", () => {
    const host = document.createElement("div");
    render(
      <OfficialTurnStatus
        steps={[
          { id: "p", label: "Pending step", state: "pending" },
          { id: "r", label: "Running step", state: "running" },
          { id: "o", label: "Done step", state: "ok" },
          { id: "e", label: "Failed step", state: "error" },
        ]}
        expanded
        onExpandedChange={() => {}}
      />,
      host,
    );
    const steps = [...host.querySelectorAll('[data-cds="TurnStatusStep"]')];
    const states = steps.map((step) => step.getAttribute("data-state"));
    expect(states).toEqual(["pending", "running", "ok", "error"]);
    // 四条标签都要在文本里（可读，不是空壳）
    for (const label of ["Pending step", "Running step", "Done step", "Failed step"]) {
      expect(host.textContent).toContain(label);
    }
  });

  it("收起时不渲染步骤本体，展开时渲染；展开状态由外部持有", () => {
    // 展开状态归 Stream 持有（官方任务书：stable group/row expansion 仍由 Stream 拥有）。
    // 所以这个组件必须是**受控**的：props.expanded 决定收不收起，它自己不偷偷记状态。
    const collapsed = document.createElement("div");
    render(<OfficialTurnStatus steps={[{ id: "a", label: "Read file", state: "ok" }]} expanded={false} onExpandedChange={() => {}} />, collapsed);
    expect(collapsed.querySelectorAll('[data-cds="TurnStatusStep"]')).toHaveLength(0);

    const expanded = document.createElement("div");
    render(<OfficialTurnStatus steps={[{ id: "a", label: "Read file", state: "ok" }]} expanded onExpandedChange={() => {}} />, expanded);
    expect(expanded.querySelectorAll('[data-cds="TurnStatusStep"]')).toHaveLength(1);
  });

  it("详情（detail）是真实信息，不能被丢掉", () => {
    const host = document.createElement("div");
    render(
      <OfficialTurnStatus
        steps={[{ id: "read", label: "Read file", state: "ok", detail: "src/example.ts" }]}
        expanded
        onExpandedChange={() => {}}
      />,
      host,
    );
    expect(host.textContent).toContain("src/example.ts");
  });
});

describe("P2 Task 4：OfficialMessageActions（消息动作）", () => {
  it("消息动作组标签与提问卡取消按钮消费活动英文文案", () => {
    act(() => { setLocale("en-US"); });
    try {
      const rows: StreamRow[] = [
        { kind: "user", text: "Hello", seq: 0, round: 1 },
        { kind: "assistant", text: "Hi", seq: 1, eventId: 2, round: 1 },
      ];
      const html = renderToStaticMarkup(<Stream rows={rows} actions={{ onCopyText: () => undefined }} streaming={false} />);
      expect(html).toContain('aria-label="Message actions"');
      expect(html).toContain('aria-label="Output actions"');

      const questionHtml = renderToStaticMarkup(
        <OfficialAskUserQuestion
          question="Which one?"
          choices={[{ id: "a", label: "A" }]}
          onSubmit={() => undefined}
          onCancel={() => undefined}
        />,
      );
      expect(questionHtml).toContain(">Cancel</button>");
    } finally {
      act(() => { setLocale("zh-CN"); });
    }
  });

  it("承载传入的动作节点，并带官方 MessageActions 标记", () => {
    const host = document.createElement("div");
    render(
      <OfficialMessageActions
        label="Copy this message"
        actions={<button type="button">copy</button>}
      />,
      host,
    );
    const actions = host.querySelector('[data-cds="MessageActions"]');
    expect(actions).not.toBeNull();
    expect(actions?.querySelector("button")?.textContent).toBe("copy");
  });

  it("不得带 data-reveal：官方 reveal 的 hover 归属 Cairn 没有，操作条会永久隐形", () => {
    // 官方 `[data-reveal][data-cds=MessageActions]` 默认 opacity:0，靠
    // `group/message-row:hover` 或 `[data-cds-actions-scope]:hover` 才显出。
    // Cairn 两个祖先都没有——加了 data-reveal，操作条就**永远看不见**。
    // cds-components.css 的 MessageActions 一节写明了同一个判断（「不加 data-reveal」）。
    // 这条判卷钉住它，免得哪天有人「照官方补全」就把操作条弄没了。
    const host = document.createElement("div");
    render(
      <OfficialMessageActions label="Copy this message" actions={<button type="button">copy</button>} />,
      host,
    );
    const actions = host.querySelector('[data-cds="MessageActions"]');
    expect(actions?.hasAttribute("data-reveal")).toBe(false);
  });

  it("无障碍标签要落在可读处（不是只有 title）", () => {
    const host = document.createElement("div");
    render(
      <OfficialMessageActions
        label="Copy this message"
        actions={<button type="button">copy</button>}
      />,
      host,
    );
    const actions = host.querySelector('[data-cds="MessageActions"]');
    const label = actions?.getAttribute("aria-label") ?? actions?.getAttribute("title") ?? "";
    expect(label).toContain("Copy this message");
  });
});

describe("P2 Task 4：OfficialAskUserQuestion（提问卡）", () => {
  it("用原生按钮承载选项，提交走既有回调", () => {
    const host = document.createElement("div");
    const picked: string[] = [];
    render(
      <OfficialAskUserQuestion
        question="Which one?"
        choices={[
          { id: "a", label: "Option A", description: "the first" },
          { id: "b", label: "Option B" },
        ]}
        onSubmit={(choiceId) => { picked.push(choiceId); }}
      />,
      host,
    );
    const root = host.querySelector('[data-cds="AskUserQuestion"]');
    expect(root).not.toBeNull();
    expect(host.textContent).toContain("Which one?");
    const buttons = [...host.querySelectorAll("button")];
    expect(buttons.length).toBeGreaterThanOrEqual(2);
    // 用仓库自带的 fire 走 React 合成事件（这个最小 DOM 宿主没有 HTMLElement.click()）。
    act(() => { fire(buttons[0] as unknown as ElementNode, "onClick"); });
    expect(picked).toEqual(["a"]);
  });

  it.each(["Enter", " "])("%s 显式激活选项并提交", (key) => {
    const host = document.createElement("div");
    const picked: string[] = [];
    render(
      <OfficialAskUserQuestion
        question="Which one?"
        choices={[{ id: "a", label: "Option A" }]}
        onSubmit={(choiceId) => { picked.push(choiceId); }}
      />,
      host,
    );
    const radio = host.querySelector('[role="radio"]') as unknown as ElementNode;
    const handler = reactPropsOf(radio)?.onKeyDown;
    expect(typeof handler).toBe("function");
    act(() => {
      (handler as (event: { key: string; preventDefault(): void }) => void)({ key, preventDefault() {} });
    });
    expect(picked).toEqual(["a"]);
  });

  it("忙碌态禁用提交，且不吞掉既有回调语义", () => {
    const host = document.createElement("div");
    const picked: string[] = [];
    render(
      <OfficialAskUserQuestion
        question="Which one?"
        choices={[{ id: "a", label: "Option A" }]}
        busy
        onSubmit={(choiceId) => { picked.push(choiceId); }}
      />,
      host,
    );
    const button = host.querySelector("button") as unknown as ElementNode | null;
    expect(button?.hasAttribute("disabled")).toBe(true);
    // 忙碌态下提交按钮不响应（原生 disabled 语义；这里显式再挡一次，
    // 因为本仓的最小 DOM 宿主不执行浏览器的 disabled 行为）。
    fire(button as ElementNode, "onClick");
    expect(picked).toEqual([]);
  });

  it("单选是受控 radio group，箭头键移动选择，问题只渲染一次", () => {
    const host = document.createElement("div");
    const answers: Array<readonly [string, Record<string, string | string[]>]> = [];
    render(
      <ClarifyCard
        callId="clarify-1"
        questions={[{
          question: "Which environment?",
          header: "Environment",
          options: [
            { label: "Local", description: "this machine" },
            { label: "Remote", description: "another machine" },
          ],
        }]}
        onSubmit={(callId, values) => { answers.push([callId, values]); }}
      />,
      host,
    );
    expect(host.textContent?.match(/Which environment\?/g)).toHaveLength(1);
    const radios = [...host.querySelectorAll('[role="radio"]')];
    expect(radios).toHaveLength(2);
    expect(radios[0]?.getAttribute("aria-checked")).toBe("false");
    expect(radios[1]?.getAttribute("aria-checked")).toBe("false");

    act(() => { fire(radios[1] as unknown as ElementNode, "onClick"); });
    expect(radios[1]?.getAttribute("aria-checked")).toBe("true");
    expect(radios[0]?.getAttribute("aria-checked")).toBe("false");

    act(() => {
      const handler = reactPropsOf(radios[1])?.onKeyDown;
      if (typeof handler !== "function") throw new Error("missing onKeyDown handler");
      handler({
        key: "ArrowLeft",
        target: radios[1],
        currentTarget: radios[1],
        preventDefault(): void {},
      });
    });
    expect(radios[0]?.getAttribute("aria-checked")).toBe("true");
    expect(radios[1]?.getAttribute("aria-checked")).toBe("false");

    const submit = host.querySelector('[data-gate-accept]') as unknown as ElementNode;
    act(() => { fire(submit, "onClick"); });
    expect(answers).toEqual([["clarify-1", { "Which environment?": "Local" }]]);
  });

  it("radio group 支持 Home/End 与 roving tabindex", () => {
    const host = document.createElement("div");
    render(
      <OfficialAskUserQuestion
        question="Pick one"
        choices={[{ id: "a", label: "A" }, { id: "b", label: "B" }, { id: "c", label: "C" }]}
        onSubmit={() => {}}
      />,
      host,
    );
    const radios = [...host.querySelectorAll('[role="radio"]')] as unknown as ElementNode[];
    expect(radios.map((radio) => radio.getAttribute("tabindex"))).toEqual(["0", "-1", "-1"]);
    act(() => {
      const handler = reactPropsOf(radios[0])?.onKeyDown;
      if (typeof handler !== "function") throw new Error("missing onKeyDown handler");
      handler({ key: "End", target: radios[0], currentTarget: radios[0], preventDefault(): void {} });
    });
    expect(radios[2]?.getAttribute("aria-checked")).toBe("true");
    expect(radios.map((radio) => radio.getAttribute("tabindex"))).toEqual(["-1", "-1", "0"]);
    act(() => {
      const handler = reactPropsOf(radios[2])?.onKeyDown;
      if (typeof handler !== "function") throw new Error("missing onKeyDown handler");
      handler({ key: "Home", target: radios[2], currentTarget: radios[2], preventDefault(): void {} });
    });
    expect(radios[0]?.getAttribute("aria-checked")).toBe("true");
  });
});

describe("P2 Task 4 review fixes（RED → GREEN）", () => {
  it("tool cluster 只保留一个可工作的官方摘要控制，真实工具输出仍由组展开", () => {
    const host = document.createElement("div");
    const rows: StreamRow[] = [
      { kind: "tool", seq: 0, tool: "read_file", summary: "src/a.ts", args: '{"path":"src/a.ts"}', output: "REAL_TOOL_OUTPUT", ok: true },
      { kind: "tool", seq: 1, tool: "read_file", summary: "src/b.ts", output: "SECOND_REAL_OUTPUT", ok: true },
    ];
    render(<Stream rows={rows} view="thinking" streaming={false} />, host);
    const cluster = host.querySelector(".toolcluster") as unknown as ElementNode;
    const status = cluster.querySelector('[data-cds="TurnStatus"]') as unknown as ElementNode;
    const head = status?.querySelector(".turn-status-head") as unknown as ElementNode;
    expect(head?.querySelectorAll("button")).toHaveLength(1);
    expect(cluster.children.filter((child) => child.localName === "button")).toHaveLength(0);
    const toggle = head?.querySelector("button") as unknown as ElementNode;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    act(() => { fire(toggle, "onClick"); });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const firstToolHead = cluster.querySelector(".tool-head") as unknown as ElementNode;
    act(() => { fire(firstToolHead, "onClick"); });
    expect(cluster.textContent).toContain("REAL_TOOL_OUTPUT");
    const secondToolHead = cluster.querySelectorAll(".tool-head")[1] as unknown as ElementNode;
    act(() => { fire(secondToolHead, "onClick"); });
    expect(cluster.textContent).toContain("SECOND_REAL_OUTPUT");
    act(() => { fire(toggle, "onClick"); });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("TurnStatusStep 满足官方选择器的 reply-type/unframed 祖先前提", () => {
    const host = document.createElement("div");
    render(
      <div data-cds="AssistantMessage" data-cds-reply-type="true">
        <OfficialTurnStatus
          steps={[{ id: "a", label: "Read file", state: "ok" }]}
          expanded
          onExpandedChange={() => {}}
        />
      </div>,
      host,
    );
    const status = host.querySelector('[data-cds="TurnStatus"]') as unknown as ElementNode;
    const step = host.querySelector('[data-cds="TurnStatusStep"]') as unknown as ElementNode;
    expect(status.hasAttribute("data-unframed") || status.hasAttribute("data-cds-reply-type")).toBe(true);
    let assistant: ElementNode | null = null;
    for (let node = step.parentNode as ElementNode | null; node !== null; node = node.parentNode as ElementNode | null) {
      if (node.hasAttribute("data-cds") && node !== status && node.getAttribute("data-cds") !== "AssistantMessage") {
        expect(node.hasAttribute("data-cds-reply-type") || node.hasAttribute("data-unframed")).toBe(true);
      }
      if (node.getAttribute("data-cds") === "AssistantMessage") {
        assistant = node;
        expect(node.hasAttribute("data-cds-reply-type"), "官方选择器要求 AssistantMessage 带 data-cds-reply-type").toBe(true);
        break;
      }
    }
    expect(assistant, "TurnStatusStep 必须位于官方 AssistantMessage 回复容器内").not.toBeNull();
  });

  it("审批由 OfficialAskUserQuestion + Panel/Banner 组合，同时保留批准、拒绝和二次确认", () => {
    const host = document.createElement("div");
    const decisions: Array<[boolean, string | undefined]> = [];
    const ask: AskPayload = {
      askId: "approval-1",
      tool: "run_shell",
      args: { command: "pnpm test" },
      risk: "medium",
      tierWarning: "建议降档回默认档",
    };
    render(
      <ApprovalCard
        ask={ask}
        onDowngrade={() => {}}
        onDecide={(approved, scope) => { decisions.push([approved, scope]); }}
      />,
      host,
    );
    expect(host.querySelector('[data-cds="Panel"]')).not.toBeNull();
    expect(host.querySelector('[data-cds="Banner"]')).not.toBeNull();
    const question = host.querySelector('[data-cds="AskUserQuestion"]') as unknown as ElementNode;
    expect(question).not.toBeNull();
    const radios = [...question.querySelectorAll('[role="radio"]')] as unknown as ElementNode[];
    expect(radios.map((radio) => radio.textContent)).toEqual(["拒绝", "总是允许", "允许 · 本次"]);

    const always = radios.find((radio) => radio.textContent?.includes("总是允许"))!;
    act(() => { fire(always, "onClick"); });
    expect(decisions).toEqual([]);
    const confirmAlways = [...host.querySelectorAll('[role="radio"]')].find((radio) => radio.textContent?.includes("确认 · 总是")) as unknown as ElementNode;
    expect(confirmAlways).toBeDefined();
    act(() => { fire(confirmAlways, "onClick"); });
    expect(decisions).toEqual([[true, "always"]]);
  });
});
