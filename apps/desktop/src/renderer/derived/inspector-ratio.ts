// 右栏宽度比例纯函数（2026-12-08 批 1：从像素制升级为比例制，默认 36%）。
// I3 契约：无 IO、无时钟、无随机、无模块级可变态。

export const INSPECTOR_RATIO_MIN = 0.28;
export const INSPECTOR_RATIO_MAX = 0.55;
export const INSPECTOR_RATIO_DEFAULT = 0.36;
export const INSPECTOR_MIN_PX = 340;

export const INSPECTOR_RATIO_KEY = "cairn.inspector.ratio";
export const INSPECTOR_LEGACY_WIDTH_KEY = "cairn.inspector.width";

/** 将比例夹取到合法域 [0.28, 0.55]；非法值回退默认 0.36。 */
export function clampInspectorRatio(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return INSPECTOR_RATIO_DEFAULT;
  return Math.min(INSPECTOR_RATIO_MAX, Math.max(INSPECTOR_RATIO_MIN, Number(ratio.toFixed(4))));
}

/** 根据当前窗口宽计算右侧检查器目标像素宽；窄窗 max < min（55% < 340）时返回 0。 */
export function inspectorPxForWidth(ratio: number, windowWidth: number): number {
  if (!Number.isFinite(windowWidth) || windowWidth <= 0) return INSPECTOR_MIN_PX;
  const maxPx = Math.round(windowWidth * INSPECTOR_RATIO_MAX);
  if (maxPx < INSPECTOR_MIN_PX) return 0;
  const target = Math.round(windowWidth * clampInspectorRatio(ratio));
  return Math.min(maxPx, Math.max(INSPECTOR_MIN_PX, target));
}

/** 读取比例并兼容旧像素键（cairn.inspector.width）一次性迁移。 */
export function migrateInspectorWidthToRatio(
  rawRatio: string | null,
  rawLegacyWidth: string | null,
  windowWidth: number,
): { ratio: number; migratedFromLegacy: boolean } {
  if (rawRatio !== null && rawRatio.trim() !== "") {
    const parsed = Number(rawRatio);
    if (Number.isFinite(parsed) && parsed > 0) {
      return { ratio: clampInspectorRatio(parsed), migratedFromLegacy: false };
    }
  }
  if (rawLegacyWidth !== null && rawLegacyWidth.trim() !== "") {
    const px = Number(rawLegacyWidth);
    const w = Number.isFinite(windowWidth) && windowWidth > 0 ? windowWidth : 1280;
    if (Number.isFinite(px) && px > 0) {
      return { ratio: clampInspectorRatio(px / w), migratedFromLegacy: true };
    }
  }
  return { ratio: INSPECTOR_RATIO_DEFAULT, migratedFromLegacy: false };
}
