import type { PermissionMode } from "../../../../src/main/ipc-protocol";
import { STR, type StringCatalog } from "./strings";
// 「下一档」循环的唯一实现住在核心档位表旁：renderer 这里只转出，不另抄顺序。
export { nextPermissionMode, nextSafePermissionMode } from "../../../../src/permissions/modes";

/** 这次档位变更是否必须先确认：自动/完全允许是危险档，且只有「真的换过去」才问。 */
export function permissionNeedsConfirm(current: PermissionMode, next: PermissionMode): boolean {
  return next !== current && (next === "auto" || next === "full-access");
}
export function permissionModeLabels(strings: StringCatalog = STR): Record<PermissionMode, { label: string; desc: string; warn?: boolean }> {
  return {
    "read-only": { label: strings.permissionModes.readOnly, desc: strings.permissionModes.readOnlyDesc },
    default: { label: strings.permissionModes.default, desc: strings.permissionModes.defaultDesc },
    guided: { label: strings.permissionModes.guided, desc: strings.permissionModes.guidedDesc },
    auto: { label: strings.permissionModes.auto, desc: strings.permissionModes.autoDesc, warn: true },
    "full-access": { label: strings.permissionModes.fullAccess, desc: strings.permissionModes.fullAccessDesc, warn: true },
  };
}

export const MODE_LABEL = permissionModeLabels();

/** 团队成员档位显示名：会话内团队窗格 / 侧栏成员区与设置页同读这一份词表（此前窗格与
 *  侧栏直出英文枚举，设置页才是中文——同一档位三面三个说法）。未知档位直出原值（不猜、不编）。 */
export function modeLabelOf(tier: string, strings: StringCatalog = STR): string {
  const labels = strings.permissionModes;
  switch (tier) {
    case "read-only": return labels.readOnly;
    case "default": return labels.default;
    case "guided": return labels.guided;
    case "auto": return labels.auto;
    case "full-access": return labels.fullAccess;
    default: return tier;
  }
}
