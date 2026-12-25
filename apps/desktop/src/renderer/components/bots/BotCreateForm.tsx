import { useRef, useState } from "react";
import type { BotDefinition } from "../../../../../../src/main/ipc-protocol";
import { botHandleFromName } from "../../../../../../src/agent/bot-handle";
import { errorText } from "../../../../../../src/error-text";
import { ModalSurface } from "../ModalSurface";
import { BOT_TOOL_CHOICES } from "./bot-tool-labels";

const DEFAULT_TOOLS = BOT_TOOL_CHOICES.map((tool) => tool.id);

function mentionHandle(name: string, prefix: string): string {
  return botHandleFromName(name, `${prefix}-${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`);
}

export function BotCreateForm(props: {
  kind: "bot" | "team";
  bots: readonly BotDefinition[];
  onClose: () => void;
  onCreated: () => void;
}): React.JSX.Element {
  const team = props.kind === "team";
  const title = team ? "创建团队" : "创建智能体";
  const nameInput = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [model, setModel] = useState("");
  const [tools, setTools] = useState<string[]>(DEFAULT_TOOLS);
  const [leadBotId, setLeadBotId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = name.trim() !== "" && (!team || props.bots.some(b => b.id === leadBotId));

  const toggle = (id: string): void => {
    setTools((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  };
  const close = (): void => { if (!busy) props.onClose(); };
  const submit = async (): Promise<void> => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (team) {
        const members = props.bots.map(b => b.id).filter(id => id !== leadBotId);
        await window.agent.upsertTeam({ name: name.trim(), handle: mentionHandle(name, "team"), leadBotId, memberBotIds: members });
      } else {
        await window.agent.upsertBot({
          name: name.trim(),
          handle: mentionHandle(name, "bot"),
          role: role.trim() || "助手",
          allowedTools: tools,
          allowedProjects: ["*"],
          ...(model.trim() !== "" ? { model: model.trim() } : {}),
        });
      }
      props.onCreated();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" role="presentation" onClick={close}>
      <ModalSurface
        className={team ? "modal-card bot-create" : "modal-card bot-create modal-wide"}
        label={title}
        initialFocusRef={nameInput}
        onClose={close}
        aria-busy={busy}
        onClick={e => { e.stopPropagation(); }}
      >
        <div className="modal-head">{title}</div>
        <form onSubmit={e => { e.preventDefault(); void submit(); }}>
          <label className="modal-field">
            {team ? "团队名称" : "名称"}
            <input ref={nameInput} value={name} disabled={busy} required
              placeholder={team ? "例如，产品组" : "例如，研究助手"}
              onChange={e => { setName(e.target.value); }} />
          </label>
          {team ? (
            <label className="modal-field">
              负责人
              <select value={leadBotId} disabled={busy} required onChange={e => { setLeadBotId(e.target.value); }}>
                <option value="" disabled>选择智能体</option>
                {props.bots.map(bot => <option key={bot.id} value={bot.id}>{bot.name} · @{bot.handle}</option>)}
              </select>
              {props.bots.length > 1 && <span className="bot-field-note">其余智能体将自动加入团队。</span>}
            </label>
          ) : (
            <>
              <div className="bot-create-fields">
                <label className="modal-field">
                  角色
                  <input value={role} disabled={busy} onChange={e => { setRole(e.target.value); }} placeholder="例如，整理资料并核对来源" />
                </label>
                <label className="modal-field">
                  模型
                  <input value={model} disabled={busy} onChange={e => { setModel(e.target.value); }} placeholder="跟随当前会话" />
                </label>
              </div>
              <fieldset disabled={busy}>
                <legend>可用工具 <span className="bot-field-note">已选 {tools.length} / {BOT_TOOL_CHOICES.length}</span></legend>
                <div className="bot-tool-list">
                  {BOT_TOOL_CHOICES.map(tool => (
                    <label key={tool.id}>
                      <input type="checkbox" checked={tools.includes(tool.id)} onChange={() => { toggle(tool.id); }} />
                      {tool.label}
                    </label>
                  ))}
                </div>
              </fieldset>
            </>
          )}
          {error !== null && <div className="form-error" role="alert">{error}</div>}
          <div className="modal-foot">
            {!team && <span className="bot-field-note">项目范围 · 所有项目</span>}
            <button type="button" className="btn secondary" disabled={busy} onClick={close}>取消</button>
            <button type="submit" className="btn primary" disabled={busy || !ready}>{busy ? "创建中…" : "创建"}</button>
          </div>
        </form>
      </ModalSurface>
    </div>
  );
}
