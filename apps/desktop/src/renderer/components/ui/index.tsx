// 页面骨架的唯一一套件（2026-12-02 业主第 1 条）：
//   PageShell / Section / Card / ToggleRow / SelectRow / InputRow / EmptyState / ErrorBanner / TextInput
// 目的不是「再抽一层」，而是把**页面的几何与文案层级**收成一处：
//   · 内容列宽只有两个值（设置页 720 / 列表页 960），由 PageShell 决定，页面不许自己写 max-width；
//   · 小节标题与上一张卡片、与下一张卡片的间距只有一处定义（Section）；
//   · 卡片只有一种形制（Card）；行只有三种（开关 / 选择 / 输入），另有 Row 兜底放按钮与只读值；
//   · 空状态只有一句话 + 一个操作（EmptyState）——不允许「标题 + 解释 + 再解释」三段式；
//   · 错误永远是一句人话，技术原文收进「技术详情」（ErrorBanner）。
// 判卷见 tests/ui-kit.test.tsx：页面组件里出现自写 max-width / 裸 <input> 要能被点名。
import { useId, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { Switch } from "../Switch";
import { isCompositionEnter } from "../../ime";
import { useStrings } from "../../state/locale";

export { UiDialog } from "./dialog";
export { UiSelect } from "./select";
export { UiTooltip } from "./tooltip";

/* ── 页面壳 ─────────────────────────────────────────────────────────────── */

export type PageWidth = "settings" | "list";

/** 页面壳：标题 + 说明 + 固定内容列。设置页 720，列表页 960（业主 2026-12-02 原话）。 */
export function PageShell(props: {
  title: ReactNode;
  description?: string;
  /** 内容列宽档。设置页 = settings(720)，列表/看板 = list(960)。 */
  width?: PageWidth;
  /** 标题右侧的动作区（刷新、新建…）。 */
  actions?: ReactNode;
  /** 标题下方、内容上方的一行工具区（搜索/筛选）。 */
  tools?: ReactNode;
  /** 上一级页的入口（二级页用）：`通用 › 壁纸` 里的「通用」。
   *  为什么不是页内的「返回」按钮：返回要说「回哪」——放在标题上方读作路径，
   *  放在右上角读作退出，同一个词两种意思（业主 2026-12-03 第 F 条）。 */
  parent?: { label: string; onOpen: () => void };
  children: ReactNode;
}): React.JSX.Element {
  return (
    <div className="ui-page" data-width={props.width ?? "settings"}>
      <header className="ui-page-head">
        <div className="ui-page-heading">
          {props.parent !== undefined && (
            <nav className="ui-page-crumb" aria-label={`${props.parent.label} ›`}>
              <button type="button" onClick={props.parent.onOpen}>{props.parent.label}</button>
              <span aria-hidden="true">›</span>
              {/* 当前页名也在这一行（2026-12-03 业主第 2 条）：只有「通用 ›」会读成没写完。 */}
              <span className="ui-page-crumb-here" aria-current="page">{typeof props.title === "string" ? props.title : ""}</span>
            </nav>
          )}
          <h1 className="ui-page-title">{props.title}</h1>
          {props.description !== undefined && props.description !== "" && (
            <p className="ui-page-desc">{props.description}</p>
          )}
        </div>
        {props.actions !== undefined && <div className="ui-page-actions">{props.actions}</div>}
      </header>
      {props.tools !== undefined && <div className="ui-page-tools">{props.tools}</div>}
      <div className="ui-page-body">{props.children}</div>
    </div>
  );
}

/* ── 小节与卡片 ─────────────────────────────────────────────────────────── */

/** 小节：标题 + 卡片。间距只在这里定义（上 32 / 标题到卡 8）。 */
export function Section(props: {
  /** 小节标题。**缺省 = 不画小节头**（2026-12-03 业主 F 条：二级页的页面标题已经说了这件事，
   *  再画一个小节头就是同一句话两遍）。 */
  title?: string;
  /** 标题右侧的一句同层信息（计数、范围）。不是解释标题的第二句话。 */
  hint?: ReactNode;
  /** 标题右侧的操作（添加、刷新）。 */
  action?: ReactNode;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <section className="ui-section">
      {(props.title !== undefined && props.title !== "") || props.hint !== undefined || props.action !== undefined ? (
        <div className="ui-section-head">
          {props.title !== undefined && props.title !== "" && <h2 className="ui-section-title">{props.title}</h2>}
          {props.hint !== undefined && <span className="ui-section-hint">{props.hint}</span>}
          {props.action !== undefined && <span className="ui-section-action">{props.action}</span>}
        </div>
      ) : null}
      {props.children}
    </section>
  );
}

/** 卡片：一种形制（底色 + 细描边 + 14 圆角）。行式卡片上下不补内距，表单卡补。 */
export function Card(props: {
  children: ReactNode;
  className?: string;
  /** 语义标签：列表卡片可以是 article / section；缺省 div。 */
  as?: "div" | "article" | "section";
  /** 页面测试/状态钩子用的 data-*（只放字符串，不放事件）。 */
  attrs?: Record<string, string | undefined>;
}): React.JSX.Element {
  const Tag = props.as ?? "div";
  return (
    <Tag
      className={"ui-card" + (props.className === undefined ? "" : " " + props.className)}
      data-cds="Card"
      {...props.attrs}
    >
      {props.children}
    </Tag>
  );
}

/* ── 三种行 ─────────────────────────────────────────────────────────────── */

/** 行骨架：左列标签 + 说明（同列上下），右列控件。只有三种行用它。 */
export function Row(props: {
  label: ReactNode;
  desc?: ReactNode;
  /** 控件在右列；缺省则不渲染右列（只读行）。 */
  control?: ReactNode;
  /** 控件换行到标签下方（长表单）。 */
  stacked?: boolean;
  /** 标签旁的注记（「需重启」）。 */
  note?: ReactNode;
  /** 说明文字铺满整行（2026-12-03 业主第 5 条：网络卡片的说明不缩在 62ch 里）。 */
  wide?: boolean;
}): React.JSX.Element {
  return (
    <div className="ui-row" data-stacked={props.stacked === true ? "true" : undefined} data-wide={props.wide === true ? "true" : undefined}>
      <div className="ui-row-main">
        <span className="ui-row-label">
          {props.label}
          {props.note !== undefined && <span className="ui-row-note">{props.note}</span>}
        </span>
        {props.desc !== undefined && props.desc !== "" && <span className="ui-row-desc">{props.desc}</span>}
      </div>
      {props.control !== undefined && <div className="ui-row-ctl">{props.control}</div>}
    </div>
  );
}

/** 列表行（可点整行 + 独立动作）：设置/管理列表共用的一种行。
 *
 *  为什么不是 Row：Row 是「左标签 + 右控件」的只读/表单行；列表行需要**整行可点**，
 *  同时右侧还可能有独立的按钮（清理/启用…）。按钮里不能嵌按钮，所以打开区与动作区分开。
 *  行高/内距/悬停与 Row 对齐（52px），空态仍走 EmptyState。 */
export function ListRow(props: {
  title: ReactNode;
  desc?: ReactNode;
  icon?: ReactNode;
  status?: ReactNode;
  /** 状态字的语气：warn/danger 只染状态列，不染整行。 */
  statusTone?: "default" | "warn" | "danger";
  actions?: ReactNode;
  onOpen?: () => void;
  selected?: boolean;
  ariaLabel?: string;
  className?: string;
  attrs?: Record<string, string | undefined>;
}): React.JSX.Element {
  const content = (
    <>
      {props.icon !== undefined && <span className="ui-list-row-icon" aria-hidden="true">{props.icon}</span>}
      <span className="ui-list-row-main">
        <span className="ui-list-row-title">{props.title}</span>
        {props.desc !== undefined && props.desc !== "" && <span className="ui-list-row-desc">{props.desc}</span>}
      </span>
      {props.status !== undefined && <span className="ui-list-row-status">{props.status}</span>}
    </>
  );
  return (
    <div
      className={"ui-list-row" + (props.className === undefined ? "" : " " + props.className)}
      data-selected={props.selected === true ? "true" : undefined}
      data-status-tone={props.statusTone === undefined || props.statusTone === "default" ? undefined : props.statusTone}
      {...props.attrs}
    >
      {props.onOpen !== undefined
        ? <button type="button" className="ui-list-row-open" aria-label={props.ariaLabel} onClick={props.onOpen}>{content}</button>
        : <div className="ui-list-row-open">{content}</div>}
      {props.actions !== undefined && <div className="ui-list-row-actions">{props.actions}</div>}
    </div>
  );
}

/** 开关行：右列一个开关。 */
export function ToggleRow(props: {
  label: string;
  desc?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  busy?: boolean;
  note?: ReactNode;
}): React.JSX.Element {
  return (
    <Row
      label={props.label}
      {...(props.desc === undefined ? {} : { desc: props.desc })}
      {...(props.note === undefined ? {} : { note: props.note })}
      control={
        <Switch
          label={props.label}
          checked={props.checked}
          onChange={props.onChange}
          {...(props.disabled === undefined ? {} : { disabled: props.disabled })}
          {...(props.busy === undefined ? {} : { busy: props.busy })}
        />
      }
    />
  );
}

/**
 * 选择行：右列一个**原生 select**（统一外观由 .ui-select 承担）。
 *
 * 为什么原生而不是 Radix DropdownMenu：原生下拉在 macOS 上是系统弹出菜单
 * （蓝色勾选、系统字体），它在**小尺寸/内嵌弹窗**里反而是最稳的——
 * Radix 菜单要在 portal 里算定位，嵌在滚动容器里会被裁切且要处理多层浮层互斥。
 * 业主截图点名的四个毛病（蓝勾盖标签、原生感）全部来自原生弹层**本身**，
 * 不是我们样式的问题——但修复路径不是换条目样式，而是：原生弹层出现时只留
 * 我们自己控制的触发钮外观（.ui-select 已做 appearance:none + 自绘箭头），
 * 或者在不需要时根本不渲染下拉（只有一个选项时连钮都不摆，见
 * CustomProviderForm 的「首选」）。
 */
export function SelectRow<T extends string>(props: {
  label: string;
  desc?: string;
  value: T;
  options: readonly { value: T; label: string; disabled?: boolean }[];
  onChange: (next: T) => void;
  disabled?: boolean;
  /** 宽度档：默认 min(240px, 100%)。 */
  width?: "sm" | "md" | "lg" | "full";
  ariaLabel?: string;
}): React.JSX.Element {
  return (
    <Row
      label={props.label}
      {...(props.desc === undefined ? {} : { desc: props.desc })}
      control={
        <span className="ui-select" data-w={props.width ?? "md"}>
          <select
            aria-label={props.ariaLabel ?? props.label}
            value={props.value}
            disabled={props.disabled === true}
            onChange={(event) => { props.onChange(event.target.value as T); }}
          >
            {props.options.map((option) => (
              <option key={option.value} value={option.value} disabled={option.disabled === true}>{option.label}</option>
            ))}
          </select>
        </span>
      }
    />
  );
}

/** 输入行：右列一个文本框（数字/文本/密钥）。校验错误显示在行内，不静默。 */
export function InputRow(props: {
  label: string;
  desc?: string;
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  type?: "text" | "password" | "number" | "url";
  width?: "sm" | "md" | "lg" | "full";
  disabled?: boolean;
  invalid?: boolean;
  error?: string;
  /** 输入框右侧紧邻的一个动作（保存、测量…）。 */
  control?: ReactNode;
  onBlur?: () => void;
  onEnter?: () => void;
  inputRef?: React.RefObject<HTMLInputElement>;
  suffix?: string;
  mono?: boolean;
  ariaLabel?: string;
  autoComplete?: React.InputHTMLAttributes<HTMLInputElement>["autoComplete"];
  required?: boolean;
}): React.JSX.Element {
  return (
    <div className="ui-row-stack">
      <Row
        label={props.label}
        stacked
        {...(props.desc === undefined ? {} : { desc: props.desc })}
        control={
          <span className="ui-input-row">
            <TextInput
              {...(props.type === undefined ? {} : { type: props.type })}
              width={props.width ?? "full"}
              {...(props.placeholder === undefined ? {} : { placeholder: props.placeholder })}
              {...(props.disabled === undefined ? {} : { disabled: props.disabled })}
              {...(props.invalid === undefined ? {} : { invalid: props.invalid })}
              {...(props.onBlur === undefined ? {} : { onBlur: props.onBlur })}
              {...(props.onEnter === undefined ? {} : { onEnter: props.onEnter })}
              {...(props.inputRef === undefined ? {} : { inputRef: props.inputRef })}
              {...(props.mono === undefined ? {} : { mono: props.mono })}
              {...(props.autoComplete === undefined ? {} : { autoComplete: props.autoComplete })}
              required={props.required === true}
              ariaLabel={props.ariaLabel ?? props.label}
              value={props.value}
              onChange={props.onChange}
            />
            {props.suffix !== undefined && <span className="ui-input-suffix">{props.suffix}</span>}
            {props.control}
          </span>
        }
      />
      {props.error !== undefined && <p className="ui-row-error" role="alert">{props.error}</p>}
    </div>
  );
}

/* ── 输入框 ─────────────────────────────────────────────────────────────── */

/** 统一输入框。全站页面只许用这一个（裸 <input> 的样式会因为页面不同而漂）。 */
export function TextInput(props: {
  value?: string;
  onChange?: (next: string) => void;
  /** 非受控（密钥输入：明文零进 React state）。给了 uncontrolled 就不再传 value/onChange。 */
  uncontrolled?: boolean;
  defaultValue?: string;
  ariaLabel: string;
  placeholder?: string;
  type?: "text" | "password" | "number" | "url";
  width?: "sm" | "md" | "lg" | "full";
  disabled?: boolean;
  invalid?: boolean;
  mono?: boolean;
  inputRef?: React.RefObject<HTMLInputElement>;
  onBlur?: () => void;
  onEnter?: () => void;
  id?: string;
  name?: string;
  autoComplete?: InputHTMLAttributes<HTMLInputElement>["autoComplete"];
  inputMode?: "decimal" | "numeric" | "text";
  required?: boolean;
}): React.JSX.Element {
  return (
    <span
      className="ui-input"
      data-w={props.width ?? "md"}
      data-invalid={props.invalid === true ? "true" : undefined}
      data-mono={props.mono === true ? "true" : undefined}
    >
      <input
        {...(props.id === undefined ? {} : { id: props.id })}
        {...(props.name === undefined ? {} : { name: props.name })}
        {...(props.autoComplete === undefined ? {} : { autoComplete: props.autoComplete })}
        {...(props.inputMode === undefined ? {} : { inputMode: props.inputMode })}
        ref={props.inputRef}
        type={props.type ?? "text"}
        aria-label={props.ariaLabel}
        aria-invalid={props.invalid === true ? true : undefined}
        {...(props.uncontrolled === true
          ? { defaultValue: props.defaultValue ?? "" }
          : { value: props.value ?? "" })}
        placeholder={props.placeholder ?? ""}
        disabled={props.disabled === true}
        required={props.required === true}
        onChange={(event) => { props.onChange?.(event.target.value); }}
        {...(props.onBlur === undefined ? {} : { onBlur: props.onBlur })}
        {...(props.onEnter === undefined ? {} : {
          onKeyDown: (event) => {
            if (event.key === "Enter" && !isCompositionEnter(event, null)) props.onEnter?.();
          },
        })}
      />
    </span>
  );
}

/* ── 空状态与错误 ───────────────────────────────────────────────────────── */

/** 空状态：一个图标、一句话、一个操作。没有第二句解释（布局自己说话）。 */
export function EmptyState(props: {
  icon?: ReactNode;
  text: string;
  desc?: string;
  action?: ReactNode;
}): React.JSX.Element {
  return (
    <div className="ui-empty">
      {props.icon !== undefined && <div className="ui-empty-icon" aria-hidden="true">{props.icon}</div>}
      <p className="ui-empty-text">{props.text}</p>
      {props.desc !== undefined && props.desc !== "" && <p className="ui-empty-desc">{props.desc}</p>}
      {props.action !== undefined && <div className="ui-empty-action">{props.action}</div>}
    </div>
  );
}

/** 前置说明卡：这件事还没轮到做（不是坏了）。
 *
 *  刻意**不用错误色**——错误红会让人去排查配置，而正确动作是去开一个项目 / 做那一步。
 *  与 ErrorBanner 分开是为了让「没做」和「做失败了」在视觉上永远不是同一件事。 */
export function NeedsSetup(props: { title: string; body: string }): React.JSX.Element {
  return (
    <div className="ui-needs">
      <p className="ui-needs-title">{props.title}</p>
      <p className="ui-needs-body">{props.body}</p>
    </div>
  );
}

/** 错误条：一句人话 + 「技术详情」折叠 + 可选重试/跳转。 */
export function ErrorBanner(props: {
  summary: string;
  detail?: string;
  /** 初始展开技术详情：供应商页的 broken 提示要求 path + 原始错误当场可见，不用再点一次。 */
  detailOpen?: boolean;
  onRetry?: () => void;
  action?: { label: string; run: () => void };
  tone?: "danger" | "warn";
}): React.JSX.Element {
  const STR = useStrings();
  const [open, setOpen] = useState(props.detailOpen === true);
  const detailId = useId();
  const hasDetail = props.detail !== undefined && props.detail !== "";
  return (
    <div className="ui-error" data-tone={props.tone ?? "danger"} role="alert">
      <div className="ui-error-row">
        <span className="ui-error-summary">{props.summary}</span>
        {props.action !== undefined && (
          <button type="button" className="ui-error-btn" onClick={props.action.run}>{props.action.label}</button>
        )}
        {props.onRetry !== undefined && (
          <button type="button" className="ui-error-btn" onClick={props.onRetry}>{STR.settingsPanel.errRetry}</button>
        )}
        {hasDetail && (
          <button
            type="button"
            className="ui-error-toggle"
            aria-expanded={open}
            aria-controls={detailId}
            onClick={() => { setOpen((v) => !v); }}
          >
            {STR.common.techDetails}
          </button>
        )}
      </div>
      {open && hasDetail && <pre className="ui-error-detail" id={detailId}>{props.detail}</pre>}
    </div>
  );
}

/** 原生 details 的「技术详情」：环境变量名、原始计数串这类术语只许住在这里。 */
export function TechDetails(props: { children: ReactNode; label?: string }): React.JSX.Element {
  const STR = useStrings();
  return (
    <details className="ui-tech">
      <summary className="ui-fold-summary"><ChevronRight size={11} className="ui-fold-chev" aria-hidden="true" />{props.label ?? STR.common.techDetails}</summary>
      <div className="ui-tech-body">{props.children}</div>
    </details>
  );
}

/* ── 按钮 ───────────────────────────────────────────────────────────────── */

export function Button(props: {
  children: ReactNode;
  onClick?: () => void;
  tone?: "default" | "primary" | "danger" | "ghost";
  size?: "sm" | "md";
  disabled?: boolean;
  busy?: boolean;
  type?: "button" | "submit";
  title?: string;
  ariaLabel?: string;
  /** 只给布局类（如抽屉/页脚里的间距）；颜色与尺寸仍由 ui-btn 决定。 */
  className?: string;
  /** 仅补 aria-* / data-* 等连接属性；样式与禁停仍由 ui-btn 决定。 */
  attrs?: Record<string, string | boolean | undefined>;
  buttonRef?: React.RefObject<HTMLButtonElement>;
}): React.JSX.Element {
  return (
    <button
      ref={props.buttonRef}
      type={props.type ?? "button"}
      className={"ui-btn" + (props.className === undefined ? "" : " " + props.className)}
      data-tone={props.tone ?? "default"}
      data-size={props.size ?? "sm"}
      disabled={props.disabled === true || props.busy === true}
      onClick={props.onClick}
      {...(props.title === undefined ? {} : { title: props.title })}
      {...(props.ariaLabel === undefined ? {} : { "aria-label": props.ariaLabel })}
      {...props.attrs}
    >
      {props.busy === true ? "…" : props.children}
    </button>
  );
}

/** 图标按钮（关闭 / 收藏 / 行内危险动作）。与 Button 同尺寸节奏，只省掉文字内距。 */
export function IconButton(props: {
  children: ReactNode;
  onClick?: () => void;
  ariaLabel: string;
  title?: string;
  pressed?: boolean;
  tone?: "default" | "danger";
  disabled?: boolean;
  className?: string;
  buttonRef?: React.RefObject<HTMLButtonElement>;
}): React.JSX.Element {
  return (
    <button
      ref={props.buttonRef}
      type="button"
      className={"ui-icon-btn" + (props.className === undefined ? "" : " " + props.className)}
      data-tone={props.tone ?? "default"}
      disabled={props.disabled === true}
      aria-label={props.ariaLabel}
      {...(props.title === undefined ? {} : { title: props.title })}
      {...(props.pressed === undefined ? {} : { "aria-pressed": props.pressed })}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}

/** 只读值（右侧对齐的灰字）。用于「当前版本 / 当前档位」这类不可编辑的行。 */
export function Value(props: { children: ReactNode; mono?: boolean }): React.JSX.Element {
  return <span className="ui-value" data-mono={props.mono === true ? "true" : undefined}>{props.children}</span>;
}
