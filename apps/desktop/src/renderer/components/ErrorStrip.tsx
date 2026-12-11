// C-17 ErrorStrip（产品化形态）：左色条 + alert 图标 + 消息 + 关闭钮（用户主动关，或到点自己走）。
// role="alert"；App 持 lastError state（会话键控 Map），切会话各看各的。
//
// 停留即走，不常驻（2026-11-03 业主裁决，推翻本条早先的「只由用户关闭，不自动消失」）：
//   业主原话「这个需要优化，不要常驻，停留几秒就自己消失」（截图：一条 RunRequest.model 未登记 的红条）。
//   本轮实现：挂载 / 换消息起 AUTO_DISMISS_MS 倒计时，到点调 props.onDismiss()；
//   指针悬停（鼠标停在条上还在读）或键盘焦点进入条内（Tab 到了关闭钮）**暂停**倒计时，
//   离开 / 移焦后接着剩下的时间走——这条暂停是 a11y 底线，不因「简洁」删。
//   注意：真的在读屏（role="alert" 正在播报）时不会悬停，改口径见 PROGRESS 页的欠账。
//
// 两种载荷（2026-11-02 真机订正）：
//   · 一句话（多数错误）——照旧一行读完；
//   · 结构化（SurfaceError：原因 / 依据 / 下一步）——分行渲染，每段有话说清自己是哪一段。
//     此前这类错误是把三段用「——」拍成一行塞进来（真机截图：预览失败那一行），
//     读的人分不清结论、证据与待办 ⇒ 结构化载荷 + 分行渲染是同一件事的两头。
//
// 2026-12-03（任务 D）在结构化载荷上再分一层**语气**：
//   · danger（缺省）＝运行时真的失败了：红，照旧 6.5s 走；
//   · warning ＝配置类问题（缺模型密钥 / 选择解不开）：琥珀 + 左侧 3px 细色条，
//     **不整块红底红字**，而且**不自动消失**——它等的是用户去做一件事（去配置 / 切演示），
//     几秒后自己走掉等于把「下一步」抽走，用户只会记得「点了发送没反应」。
//     关闭钮仍在，用户想关就关。
//   两个就地操作（actions）也在这里渲染：id → 文案 + 副作用都由这一处出，
//   不许再长一个「长得不一样的错误组件」。
import { useAutoDismiss } from "./useAutoDismiss";
import { AlertTriangle, ChevronDown, ChevronRight, FileText, X } from "lucide-react";
import { useState } from "react";
import { isSurfaceError, toneOf, type SurfaceError, type SurfaceErrorAction } from "../surface-error";
import { STR } from "../strings";

/** 自动消失的停留时长：6.5s。下界 6s＝足以读完一条两行结构错误；上界 8s＝再长就又在挡路。
 *  业主 2026-11-03 只给了「几秒」，这里定死一个数并写进判卷（tests/error-strip-dismiss.test.tsx）。 */
export const AUTO_DISMISS_MS = 6500;

/** 换消息要重新计时，但效应不能直接依赖 message：结构化载荷是每帧新建的对象字面量，
 *  依赖它会让计时器每帧归零、条永远不消失。取「读得出差别」的稳定键：字符串载荷取原文，
 *  结构化载荷取标题（标题变了就是另一件事；正文微调不算，条不刷新表）。 */
function countdownKey(message: string | SurfaceError): string {
  return typeof message === "string" ? message : message.title;
}

/** 动作 id → 文案。加一个新动作 = surface-error.ts 加一格 + 这里加一行 + 调用方接副作用。 */
function actionLabel(action: SurfaceErrorAction): { label: string; title: string } {
  switch (action) {
    case "open-provider-settings":
      return { label: STR.providerFailure.actionOpenSettings, title: STR.providerFailure.actionOpenSettingsTip };
    case "open-custom-provider-settings":
      return { label: STR.providerFailure.actionOpenCustomSettings, title: STR.providerFailure.actionOpenCustomSettingsTip };
    case "switch-to-demo":
      return { label: STR.providerFailure.actionSwitchDemo, title: STR.providerFailure.actionSwitchDemoTip };
    case "retry-last":
      // 2026-12-07（运行状态第二批）：用户拒绝收束后的「换个办法继续」。
      // 点击 = 重发上一条输入（模型重新选路）；不是续跑旧 run。
      return { label: "换个办法继续", title: "重发上一条，让模型换个做法再试" };
    default:
      return { label: String(action), title: "" };
  }
}

export function ErrorStrip(props: {
  message: string | SurfaceError;
  /** 关闭钮。配置横幅一般**不传**：配置没改好之前它就一直在（关掉只会让人以为问题解决了）。
   *  例外：工作区 `.agent/providers.json` broken 的全局提示（2026-12-04 业主裁决）可关闭——
   *  关闭只记当前工作区，切项目/修好后会重新评估。 */
  onDismiss?: () => void;
  onViewLog?: () => void;
  /** 结构化载荷里的 actions 在这里落地（WorkbenchView 接线：去配置 → 设置 provider 分区，切演示 → 真的切）。 */
  onAction?: (action: SurfaceErrorAction) => void;
  /** 形制（2026-12-03 业主第 1 条）：
   *  `strip`（缺省）= 跟着内容流走的一行错误条；
   *  `banner` = 固定在主区顶栏下方的一张卡（与输入框同宽），**不进居中的 logo 组**。 */
  variant?: "strip" | "banner";
}) {
  const error = isSurfaceError(props.message) ? props.message : null;
  const tone = error === null ? "danger" : toneOf(error);
  // 配置类问题等的是「用户去做一件事」：给它无限时长（null = 不自动走），别把下一步抽走。
  const dismiss = props.onDismiss ?? (() => undefined);
  const { containerProps } = useAutoDismiss(countdownKey(props.message), dismiss, tone === "warning" ? null : AUTO_DISMISS_MS);
  const [detailOpen, setDetailOpen] = useState(false);

  return (
    <div
      className={`error-strip${error === null ? "" : " is-structured"}${tone === "warning" ? " is-warning" : ""}${props.variant === "banner" ? " is-banner" : ""}`}
      role="alert"
      style={{ display: "flex" }}
      {...containerProps}
    >
      <span className="ico" aria-hidden="true">
        <AlertTriangle size={14} />
      </span>
      {error === null ? (
        <span className="msg">{props.message as string}</span>
      ) : (
        <span className="body">
          <span className="title">{error.title}</span>
          {error.body !== undefined && <span className="line">{error.body}</span>}
          {error.reasons !== undefined && error.reasons.length > 0 && (
            <span className="row">
              <span className="tag">{STR.errorStrip.why}</span>
              <ul className="reasons">
                {error.reasons.map((reason, i) => (
                  <li key={i}>{reason}</li>
                ))}
              </ul>
            </span>
          )}
          {error.next !== undefined && (
            <span className="row">
              <span className="tag">{STR.errorStrip.next}</span>
              <span className="line">{error.next}</span>
            </span>
          )}
          {error.actions !== undefined && error.actions.length > 0 && props.onAction !== undefined && (
            <span className="acts">
              {error.actions.map((action, index) => (
                <button
                  key={action}
                  className="error-act"
                  data-tone={index === 0 ? "primary" : "secondary"}
                  title={actionLabel(action).title}
                  onClick={() => { props.onAction?.(action); }}
                >
                  {actionLabel(action).label}
                </button>
              ))}
            </span>
          )}
          {/* 技术原文（环境变量名 / provider / 「通道」这类词只许待在这里）：折叠收起，默认不占版面。 */}
          {error.detail !== undefined && error.detail !== "" && (
            <span className="detail">
              <button
                className="btn-ghost error-detail-toggle"
                aria-expanded={detailOpen}
                onClick={() => { setDetailOpen((open) => !open); }}
              >
                {detailOpen ? <ChevronDown size={11} aria-hidden="true" /> : <ChevronRight size={11} aria-hidden="true" />}
                {detailOpen ? STR.errorStrip.hideDetail : STR.errorStrip.viewDetail}
              </button>
              {detailOpen && <code className="detail-text">{error.detail}</code>}
            </span>
          )}
        </span>
      )}
      {props.onViewLog !== undefined && (
        <button className="btn-ghost error-log" title={STR.logViewer.openTip} onClick={props.onViewLog}>
          <FileText size={12} aria-hidden="true" /> {STR.logViewer.open}
        </button>
      )}
      {props.onDismiss !== undefined && (
        <button className="x" onClick={props.onDismiss} aria-label={STR.logViewer.errorDismiss}>
          <X size={12} />
        </button>
      )}
    </div>
  );
}
