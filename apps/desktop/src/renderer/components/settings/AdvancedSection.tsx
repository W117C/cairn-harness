// 高级段（2026-12-02 迁到 ui 骨架）。
// 每个开关一行；数字字段是非受控输入（失焦即存），校验错误显示在行内。
import { useState } from "react";
import type { AppSettings } from "../../../../../../src/main/ipc-protocol";
import { Badge } from "../settings-ui";
import { Card, Row, Section, TextInput, ToggleRow } from "../ui";
import { LspStatusRow } from "./LspStatusRow";
import { STR } from "../../strings";

/** 花费闸的两个数字字段：0 = 关（与 settings.ts 的缺省口径逐字一致）。
 *  校验放在这里而不是只靠后端：后端对非法值静默回退默认，界面必须先拦住并说清，
 *  否则用户输入 1e9 看到「已保存」实际存的是 0——「视图说成功、事实没发生」。 */
export function parseBudgetField(raw: string, max: number): { ok: true; value: number } | { ok: false; error: string } {
  const t = raw.trim();
  if (t === "") return { ok: true, value: 0 }; // 空 = 0 = 关（与缺省同义）
  const n = Number(t);
  if (!Number.isFinite(n) || n < 0) return { ok: false, error: "要填一个不小于 0 的数字" };
  if (n > max) return { ok: false, error: `上限是 ${String(max)}` };
  return { ok: true, value: n };
}

/** 定时并发上限（1-8 的整数）：后端对非法值静默回退 2，界面必须先拦——否则用户改 0/12
 *  看到「已保存」，实际跑的是 2。与花费闸同一个理由：视图不许说成功而事实没发生。 */
export function parseCapField(raw: string): { ok: true; value: number } | { ok: false; error: string } {
  const t = raw.trim();
  const n = Number(t);
  if (t === "" || !Number.isInteger(n) || n < 1 || n > 8) return { ok: false, error: "要填 1-8 的整数" };
  return { ok: true, value: n };
}

/** 数字行：非受控（defaultValue + onBlur 提交），错误显示在输入框下方。 */
function NumberRow(props: {
  label: string;
  desc?: string;
  ariaLabel: string;
  defaultValue: string;
  inputMode: "decimal" | "numeric";
  error: string | null;
  onCommit: (raw: string) => void;
}): React.JSX.Element {
  const [draft, setDraft] = useState(props.defaultValue);
  return (
    <div className="ui-row-stack">
      <Row
        label={props.label}
        {...(props.desc === undefined ? {} : { desc: props.desc })}
        control={
          <TextInput
            ariaLabel={props.ariaLabel}
            value={draft}
            onChange={setDraft}
            width="sm"
            mono
            onBlur={() => { props.onCommit(draft); }}
            onEnter={() => { props.onCommit(draft); }}
          />
        }
      />
      {props.error !== null && <p className="ui-row-error" role="alert">{props.error}</p>}
    </div>
  );
}

export function AdvancedSection(props: {
  settings: AppSettings;
  /** 单键直写（不走 panelPatch 白名单——那份白名单与其判卷口径保持原样；
   *  与 saveCtrlTab 同一条路：window.agent.setSettings({ [key]: value })）。 */
  onSaveKey: (key: string, value: boolean | number) => void;
}): React.JSX.Element {
  const [budgetErr, setBudgetErr] = useState<string | null>(null);
  const [priceErr, setPriceErr] = useState<string | null>(null);
  const [capErr, setCapErr] = useState<string | null>(null);
  const s = props.settings;
  return (
    <>
      <Section title={STR.advanced.memoryTitle}>
        <Card>
          <ToggleRow label={STR.advanced.autoMemory} desc={STR.advanced.autoMemoryDesc} checked={s.autoMemory} onChange={(next) => props.onSaveKey("autoMemory", next)} />
          <ToggleRow label={STR.advanced.impactAnalysis} desc={STR.advanced.impactAnalysisDesc} checked={s.impactAnalysis} onChange={(next) => props.onSaveKey("impactAnalysis", next)} />
          <ToggleRow label={STR.advanced.promptCache} desc={STR.advanced.promptCacheDesc} checked={s.promptCache} onChange={(next) => props.onSaveKey("promptCache", next)} />
        </Card>
      </Section>

      <Section title={STR.advanced.budgetTitle}>
        <Card>
          <NumberRow
            label={STR.advanced.maxBudgetUsd}
            desc={STR.advanced.maxBudgetUsdDesc}
            ariaLabel={STR.advanced.maxBudgetUsd}
            defaultValue={typeof s.maxBudgetUsd === "number" && Number.isFinite(s.maxBudgetUsd) ? String(s.maxBudgetUsd) : "0"}
            inputMode="decimal"
            error={budgetErr}
            onCommit={(raw) => {
              const r = parseBudgetField(raw, 10000);
              if (!r.ok) { setBudgetErr(r.error); return; }
              setBudgetErr(null);
              if (r.value !== s.maxBudgetUsd) props.onSaveKey("maxBudgetUsd", r.value);
            }}
          />
          <NumberRow
            label={STR.advanced.budgetPrice}
            desc={STR.advanced.budgetPriceDesc}
            ariaLabel={STR.advanced.budgetPrice}
            defaultValue={typeof s.budgetPricePerMTok === "number" && Number.isFinite(s.budgetPricePerMTok) ? String(s.budgetPricePerMTok) : "0"}
            inputMode="decimal"
            error={priceErr}
            onCommit={(raw) => {
              const r = parseBudgetField(raw, 10000);
              if (!r.ok) { setPriceErr(r.error); return; }
              setPriceErr(null);
              if (r.value !== s.budgetPricePerMTok) props.onSaveKey("budgetPricePerMTok", r.value);
            }}
          />
        </Card>
      </Section>

      <Section title={STR.advanced.privacyTitle}>
        <Card>
          <Row label={STR.advanced.telemetry} control={<Badge>未收集</Badge>} />
        </Card>
      </Section>

      <Section title={STR.advanced.verifyTitle}>
        <Card>
          <ToggleRow label={STR.advanced.subagentTools} desc={STR.advanced.subagentToolsDesc} checked={s.subagentTools} onChange={(next) => props.onSaveKey("subagentTools", next)} />
          <ToggleRow label={STR.advanced.autoVerify} desc={STR.advanced.autoVerifyDesc} checked={s.autoVerify} onChange={(next) => props.onSaveKey("autoVerify", next)} />
          <ToggleRow label={STR.advanced.autoVerifyRepair} desc={STR.advanced.autoVerifyRepairDesc} checked={s.autoVerifyRepair} onChange={(next) => props.onSaveKey("autoVerifyRepair", next)} />
        </Card>
      </Section>

      <Section title={STR.advanced.lspTitle}>
        <Card><LspStatusRow /></Card>
      </Section>

      <Section title={STR.advanced.scheduleTitle}>
        <Card>
          <NumberRow
            label={STR.advanced.scheduleCap}
            desc={STR.advanced.scheduleCapDesc}
            ariaLabel={STR.advanced.scheduleCap}
            defaultValue={typeof s.scheduleConcurrencyCap === "number" && Number.isFinite(s.scheduleConcurrencyCap) ? String(s.scheduleConcurrencyCap) : "1"}
            inputMode="numeric"
            error={capErr}
            onCommit={(raw) => {
              const r = parseCapField(raw);
              if (!r.ok) { setCapErr(r.error); return; }
              setCapErr(null);
              if (r.value !== s.scheduleConcurrencyCap) props.onSaveKey("scheduleConcurrencyCap", r.value);
            }}
          />
        </Card>
      </Section>
    </>
  );
}
