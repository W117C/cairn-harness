// 第 1132 页：权限 chip 与菜单从 Composer 拆出；外点/Esc 仍由 Composer 的 usePopoverDismiss 持有。
//
// 2026-12-06 业主裁定，三处改动：
//   ① 芯片从扳手弹层提到**底栏常驻**——权限是安全事实，每条任务都该读得到，不该藏两层。
//   ② **运行中不再禁用**：切档本来就是下一条消息起生效，禁用没有保护价值，
//      反而逼出了「开启自动模式」那个重复入口（已删）。
//   ③ 对话模式**不再整个消失**：显示「只读 · 对话」带锁，点开仍能看见四档与任务模式分段，
//      「为什么现在改不了」在同一个视野里自解释。
// 任务模式分段并进本弹层顶部：它和权限是同一个问题（这个任务能做什么）的两半。
import { ChevronDown, Lock } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PermissionMode } from "../../../../../src/main/ipc-protocol";
import type { SessionSurfaceMode } from "../../../../../src/surface-mode";
import { ModeDot, PermissionMenu, permissionConfirmCopy } from "./PermissionMenu";
import { SurfaceModeControl } from "./SurfaceModeControl";
import { permissionModeLabels } from "../permission-labels";
import { useStrings } from "../state/locale";
import { Popover } from "./Popover";
import { fitPopover } from "./popover-bounds";

/** 弹层期望宽度（与原来一致）。容器放不下时由 fitPopover 同步收窄。 */
const PERM_POPOVER_WIDTH = 280;

export function ComposerPermissionMenu(props: {
  wrapRef: React.Ref<HTMLDivElement>;
  onKeyDown: React.KeyboardEventHandler<HTMLDivElement>;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  /** 生效档（对话表面已被强制只读）。芯片与勾选都读它，不另算一遍。 */
  mode: PermissionMode;
  /** 设置里的默认档：底部作用域说明要报出它。 */
  defaultMode?: PermissionMode;
  onModeChange: (mode: PermissionMode) => void;
  disabled: boolean;
  surfaceMode: SessionSurfaceMode;
  onSurfaceModeChange: (mode: SessionSurfaceMode) => void;
  /** 首页（还没有任务）：芯片编辑的是默认档，完全允许在这里选不了。 */
  isHome: boolean;
  onOpenSettings?: () => void;
}): React.JSX.Element {
  const strings = useStrings();
  const labels = permissionModeLabels(strings);
  const chat = props.surfaceMode === "claude";
  const modeInfo = labels[props.mode];
  // 确认卡在场时弹层不再是菜单（没有 menuitem）：语义跟着内容走，触发钮的 haspopup 同步改口。
  const [confirming, setConfirming] = useState<PermissionMode | null>(null);
  useEffect(() => { if (!props.open) setConfirming(null); }, [props.open]);
  const confirmCopy = confirming === null ? null : permissionConfirmCopy(confirming, strings);
  // 横向夹取（2026-12-06 · 1.5-1）：CSS `.pop.up { left: 0 }` 会从芯片左缘向右长，
  // 右面板打开时 `.main`（overflow-x: clip）变窄 ⇒ 超出部分被裁。
  // 实测：1100 溢出 84.5px、900 溢出 98px、480 溢出 104.5px。
  // 夹取实现与模型菜单共用 popover-bounds，不另写一份。
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const [fit, setFit] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    if (!props.open) { setFit(null); return; }
    const update = (): void => { setFit(fitPopover(chipRef.current, PERM_POPOVER_WIDTH)); };
    update();
    window.addEventListener("resize", update);
    return () => { window.removeEventListener("resize", update); };
  }, [props.open]);
  // 不可选档位 → 一句为什么。对话模式锁四档；首页只锁完全允许（它只能是任务级覆盖）。
  const locked = chat
    ? { "read-only": true as const, default: true as const, auto: true as const, "full-access": true as const }
    : props.isHome ? { "full-access": strings.permissionMenu.homeFullLocked } : undefined;
  return (
    /* data-composer-control 只由 ComposerChin 的外层槽位打（2026-12-06）。
       此前这里也打了一份，同一个控件在底栏里出现两个同名标记——
       探针按该属性取控件时会数出两个，宽度/位置统计也跟着错。单一真相：只留外层。 */
    <div style={{ position: "relative", display: "inline-flex" }} ref={props.wrapRef} onKeyDown={props.onKeyDown}>
      <button
        className="ctl"
        ref={chipRef}
        data-perm-chip="true"
        data-surface={props.surfaceMode}
        /* 档位上 DOM，供胶囊淡色底取色（2026-12-06 验收小修 2）。
           对话模式固定只读，不参与风险染色。 */
        data-mode={chat ? "readonly" : props.mode}
        aria-haspopup={confirming === null ? "menu" : "dialog"}
        aria-expanded={props.open}
        title={chat ? strings.permissionMenu.chatChipTip : `${modeInfo.label} · ${modeInfo.desc}`}
        onClick={props.onToggle}
        disabled={props.disabled}
      >
        {chat ? <Lock size={11} aria-hidden="true" /> : <ModeDot mode={props.mode} />}
        <span>{chat ? strings.permissionMenu.chatChip : modeInfo.label}</span>
        <span className="ctl-caret" aria-hidden="true"><ChevronDown size={10} /></span>
      </button>
      <Popover
        open={props.open}
        up
        role={confirming === null ? "menu" : "alertdialog"}
        aria-label={confirmCopy?.aria}
        style={fit === null ? { minWidth: PERM_POPOVER_WIDTH } : { left: fit.left, width: fit.width, minWidth: 0 }}
      >
        {props.open && (
          <PermissionMenu
            mode={props.mode}
            onModeChange={props.onModeChange}
            onClose={props.onClose}
            onConfirmingChange={setConfirming}
            header={<SurfaceModeControl mode={props.surfaceMode} onModeChange={props.onSurfaceModeChange} {...(props.isHome ? { label: strings.surfaceMode.homeLabel } : {})} />}
            {...(chat ? { notice: strings.permissionMenu.chatNotice } : {})}
            {...(locked !== undefined ? { disabled: locked } : {})}
            {...(props.isHome ? { label: strings.permissionMenu.homeLabel } : {})}
            footer={
              <div className="perm-scope" data-perm-scope="true">
                <span>{props.isHome
                  ? strings.permissionMenu.scopeHome
                  : strings.permissionMenu.scopeTask.replace("{mode}", labels[props.defaultMode ?? props.mode].label)}</span>
                {!props.isHome && props.onOpenSettings !== undefined && (
                  <button type="button" className="perm-scope-link" onClick={() => { props.onOpenSettings?.(); props.onClose(); }}>
                    {strings.permissionMenu.editDefault}
                  </button>
                )}
              </div>
            }
          />
        )}
      </Popover>
    </div>
  );
}