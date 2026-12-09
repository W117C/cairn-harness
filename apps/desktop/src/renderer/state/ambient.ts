/** 氛围层偏好（粒子场 + 角落辉光）。
 *
 * 与 `state/motion-pref.ts` 同族：**窗口级**偏好，落 localStorage、单点读写、只写根属性。
 * 不进 `AppSettings` / IPC —— 氛围层是纯渲染层装饰，不参与任何业务状态。
 *
 * 为什么分三档而不是开关：粒子密度是「有人觉得安静、有人觉得空」的量，
 * 一档到底只能讨好一半人；`subtle` 是缺省（Codex 式的克制），`lively` 给想要存在感的人。
 *
 * 与减弱动效的关系：**减弱动效永远压过本偏好**——粒子循环会停成一张静止散布，
 * 辉光仍然保留（它是静态渐变，不是动效）。
 */

/** 档位：关 / 微 / 活。 */
export type AmbientTier = "off" | "subtle" | "lively";

/** localStorage 键（窗口级偏好，与 `cairn.reduceMotion.v1` 同族）。 */
export const AMBIENT_KEY = "cairn.ambient.v1";

/** 根属性名（与主题的 `data-theme` 同款：写属性，不加 class）。 */
export const AMBIENT_ATTR = "data-ambient";

/** 缺省档：微。 */
export const DEFAULT_AMBIENT_TIER: AmbientTier = "subtle";

/** 档位变化事件（同窗口内的订阅面：AccountMenu 改档 → 已挂载的画布立刻换密度）。 */
export const AMBIENT_EVENT = "cairn:ambient";

/** 归一（纯函数，判卷面）：任何非法/缺失值回缺省档。 */
export function normalizeAmbientTier(value: unknown): AmbientTier {
  return value === "off" || value === "subtle" || value === "lively" ? value : DEFAULT_AMBIENT_TIER;
}

/** 读偏好（缺省 = 微）。 */
export function readAmbientTier(): AmbientTier {
  try {
    return normalizeAmbientTier(window.localStorage.getItem(AMBIENT_KEY));
  } catch {
    return DEFAULT_AMBIENT_TIER;
  }
}

/** 写根属性。CSS 只认 `html[data-ambient="…"]`。 */
export function applyAmbientTier(tier: AmbientTier): void {
  try {
    document.documentElement.setAttribute(AMBIENT_ATTR, tier);
  } catch {
    /* 属性写不上时降级为「不画氛围层」 */
  }
}

/** 设偏好并立刻落位；返回落位后的档位。 */
export function setAmbientTier(tier: AmbientTier): AmbientTier {
  const next = normalizeAmbientTier(tier);
  try {
    window.localStorage.setItem(AMBIENT_KEY, next);
  } catch {
    /* 存不下则本会话内生效 */
  }
  applyAmbientTier(next);
  try {
    window.dispatchEvent(new Event(AMBIENT_EVENT));
  } catch {
    /* 没有 window 时只落根属性 */
  }
  return next;
}

/** 启动时落位：读偏好 ⇒ 写根属性。 */
export function bootAmbientTier(): AmbientTier {
  const tier = readAmbientTier();
  applyAmbientTier(tier);
  return tier;
}

/**
 * 粒子数（纯函数，判卷面）。
 *
 * 上限刻意压得很低：这是**桌面应用里的一块装饰**，不是粒子演示。
 * 36 / 84 粒在 1440×900 的画布上疏密刚好可读，又远低于「需要离屏 sprite 批绘」的量级
 * （>1000 粒才需要），单帧开销可以忽略。
 */
export function ambientParticleCount(tier: AmbientTier): number {
  return tier === "lively" ? 84 : tier === "subtle" ? 36 : 0;
}

/** 这一档到底画不画（关档或读不到 document 时不画）。 */
export function ambientEnabled(tier: AmbientTier): boolean {
  return ambientParticleCount(tier) > 0;
}
