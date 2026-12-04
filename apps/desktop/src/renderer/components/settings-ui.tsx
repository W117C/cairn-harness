// 设置页公共组件（2026-12-02 起是**薄适配层**）：
// 页面骨架已收进 components/ui（PageShell / Section / Card / Row / EmptyState）。这里保留旧名字，
// 让逐页迁移期间老调用点不集体爆红；新代码一律直接用 components/ui。
// 「设置页 720 / 列表页 960」由 PageShell 决定，本文件不再出现任何 max-width。
import type { KeyboardEvent, ReactNode } from "react";
import { STR } from "../strings";
import { Card, EmptyState as UiEmptyState, PageShell, Row, Section } from "./ui";

/** @deprecated 用 ui/PageShell（width="settings"）。 */
export function SettingsPage(props: { title: string; desc?: string; children: ReactNode }): React.JSX.Element {
  return (
    <PageShell
      title={props.title}
      {...(props.desc === undefined ? {} : { description: props.desc })}
      width="settings"
    >
      {props.children}
    </PageShell>
  );
}

/** @deprecated 用 ui/Section + ui/Card。 */
export function SettingsSection(props: { title?: string; hint?: ReactNode; children: ReactNode }): React.JSX.Element {
  return (
    <Section {...(props.title === undefined ? {} : { title: props.title })} {...(props.hint === undefined ? {} : { hint: props.hint })}>
      <Card>{props.children}</Card>
    </Section>
  );
}

/** @deprecated 用 ui/ToggleRow / SelectRow / InputRow / Row。 */
export function SettingsRow(props: { label: ReactNode; desc?: string; children?: ReactNode; stacked?: boolean; note?: ReactNode }): React.JSX.Element {
  return (
    <Row
      label={props.label}
      {...(props.desc === undefined ? {} : { desc: props.desc })}
      {...(props.children === undefined ? {} : { control: props.children })}
      {...(props.stacked === undefined ? {} : { stacked: props.stacked })}
      {...(props.note === undefined ? {} : { note: props.note })}
    />
  );
}

/** @deprecated 用 ui/EmptyState（一句话 + 一个操作）。 */
export function EmptyState(props: {
  icon?: ReactNode;
  title: string;
  desc?: string;
  action?: ReactNode;
}): React.JSX.Element {
  return (
    <UiEmptyState
      {...(props.icon === undefined ? {} : { icon: props.icon })}
      text={props.title}
      {...(props.desc === undefined ? {} : { desc: props.desc })}
      {...(props.action === undefined ? {} : { action: props.action })}
    />
  );
}

/** @deprecated 用 ui/InputRow（输入行：名称在上、输入框占满卡片）。 */
export function SettingsInputRow(props: { label: string; desc?: string; children: ReactNode }): React.JSX.Element {
  return (
    <Row
      label={props.label}
      {...(props.desc === undefined ? {} : { desc: props.desc })}
      stacked
      control={props.children}
    />
  );
}

export function OptionCard(props: {
  checked: boolean;
  title: string;
  desc?: string;
  /** 危险档（如「自动 · 免审批」）：整体危险色 + 警示行。 */
  danger?: boolean;
  /** 风险档位（2026-11-02）：normal / warn（黄）/ danger（红）。缺省沿用 danger 布尔。 */
  tone?: "normal" | "warn" | "danger";
  /** 危险档的额外警示行（显示在说明下方）。 */
  warn?: string;
  /** 风险徽标（2026-12-03 业主第 5 条）：风险只用一个很小的标签说，不染整张卡。 */
  riskTag?: string;
  riskTone?: "warn" | "danger";
  /** 单选组里只有选中项是 Tab 停点（方向键移动由组的 helper 处理）。 */
  tabIndex?: 0 | -1;
  onKeyDown?: (e: KeyboardEvent<HTMLButtonElement>) => void;
  onSelect: () => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={props.checked}
      {...(props.tabIndex === undefined ? {} : { tabIndex: props.tabIndex })}
      {...(props.onKeyDown === undefined ? {} : { onKeyDown: props.onKeyDown })}
      className={"ss-opt"
        + (props.checked ? " on" : "")
        + (props.danger === true ? " danger" : "")
        + (props.tone === undefined || props.tone === "normal" ? "" : ` tone-${props.tone}`)}
      onClick={props.onSelect}
    >
      {/* 选中标记：圆点 + 对勾（2026-12-03 业主第 5 条）——只靠一个空心/实心圆点，
          扫视时和「未选中」的差别不够一眼。 */}
      <span className="ss-opt-dot" aria-hidden="true">{props.checked ? "✓" : ""}</span>
      <span className="ss-opt-text">
        <span className="ss-opt-title">{props.title}</span>
        {props.desc !== undefined && <span className="ss-opt-desc">{props.desc}</span>}
        {props.warn !== undefined && <span className="ss-opt-warn">{props.warn}</span>}
        {props.riskTag !== undefined && (
          <span className={`ss-opt-risk${props.riskTone === "danger" ? " is-danger" : ""}`}>{props.riskTag}</span>
        )}
      </span>
    </button>
  );
}

export function Banner(props: {
  tone: "info" | "warn";
  icon?: ReactNode;
  children: ReactNode;
  /** 配法/示例等长内容：折叠进「技术详情」（原生 details，展开零 JS）。 */
  details?: ReactNode;
}): React.JSX.Element {
  return (
    <div className={`ss-banner ${props.tone}`}>
      <div className="ss-banner-row">
        {props.icon !== undefined && <span className="ss-banner-ico" aria-hidden="true">{props.icon}</span>}
        <span className="ss-banner-text">{props.children}</span>
      </div>
      {props.details !== undefined && (
        <details className="ss-banner-details">
          <summary>{STR.common.techDetails}</summary>
          <div className="ss-banner-detail-body">{props.details}</div>
        </details>
      )}
    </div>
  );
}

// ── 2026-10-16 模型/通道页重做：控件契约三件（Field / Badge / StatusDot）────────
// 设计裁定（业主）：输入框/下拉框/按钮统一 36px 高、8px 圆角（--radius-field）、
// 焦点清晰描边、禁用态明显区分；原生 select 与按钮风格割裂 ⇒ appearance:none + CSS 自绘箭头。
// Field 只做「外壳 + 宽度档」，尺寸/四态全在 CSS（.ss-field）——组件层不写一个数。

/** 控件宽度档（设计裁定：表单控件统一宽度、最大 420px）。
 *  sm 160 / md 240 / lg 320 / full：flex 弹性、上限 420（只给 select/input 用宽度档）。 */
export type FieldWidth = "sm" | "md" | "lg" | "full";

/** @deprecated 用 ui/TextInput / ui/SelectRow；Field 仅留给尚未迁移的自绘控件。 */
export function Field(props: { children: ReactNode; width?: FieldWidth; select?: boolean }): React.JSX.Element {
  return (
    <span className="ss-field" data-w={props.width ?? "md"} {...(props.select === true ? { "data-select": "true" } : {})}>
      {props.children}
    </span>
  );
}

/** 小徽章（已存 key 等）：中性胶囊；给 onRemove 时带「×」删除钮（aria-label 由调用方给全）。 */
export function Badge(props: {
  children: ReactNode;
  tone?: "neutral" | "ok";
  onRemove?: () => void;
  removeLabel?: string;
}): React.JSX.Element {
  return (
    <span className={"ss-badge " + (props.tone ?? "neutral")}>
      {props.children}
      {props.onRemove !== undefined && (
        <button className="x" aria-label={props.removeLabel ?? STR.common.remove} onClick={props.onRemove}>×</button>
      )}
    </span>
  );
}

/** 状态点（联网搜索等）：8px 圆点；ok=绿 / warn=橙 / off=灰。纯装饰（旁边有文字，读屏不看它）。 */
export function StatusDot(props: { tone: "ok" | "warn" | "off" }): React.JSX.Element {
  return <span className="ss-dot" data-tone={props.tone} aria-hidden="true" />;
}
