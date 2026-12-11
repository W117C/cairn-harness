// 氛围层：角落辉光（零 JS）+ 粒子画布。**只在空态首页全强度出现**——任务开始后淡出，
// 阅读列不被任何东西打扰（Codex 式的克制：动效只放在该出现的地方）。
//
// 性能与停跑纪律（每一条都能在真机上被证伪）：
//   · DPR 封顶 2，resize 时重设缓冲区并 setTransform，不靠改 style 宽高糊弄；
//   · 粒子状态放在定长 Float32Array 里，循环内零对象分配、零字符串拼接
//     （墨色串按 alpha 分 4 桶预计算）；
//   · 三件套暂停：`visibilitychange`、IntersectionObserver、非激活态——缺一个就是常驻烧 CPU；
//   · 恢复时不跳变：`elapsed` 累加而不是拿绝对时钟，`last` 在起跑时重置；
//   · 减弱动效（系统或应用内）⇒ 只画一帧静止散布，不跑循环（0.01ms 的假减弱不算）。
import { useEffect, useRef, useState } from "react";
import {
  AMBIENT_EVENT,
  ambientParticleCount,
  bootAmbientTier,
  readAmbientTier,
  type AmbientTier,
} from "../state/ambient";
import { appMotionReduced } from "../state/motion-pref";
/* 样式在 main.tsx 里按层载入（components/ambient-field.css，与 session-header.css 同款）——
   氛围层依赖与 cairn-theme 的层叠次序，不适合跟着懒加载 chunk 走。 */

/** 设备像素比上限：再高也只是白烧填充率。 */
const MAX_DPR = 2;

/** 墨色 alpha 四桶（预渲染成精灵，循环里只按下标 drawImage）。 */
const ALPHAS = [0.16, 0.28, 0.42, 0.6] as const;

/** 精灵边长（px）：离屏预渲染一次，绘制时缩放到位。 */
const SPRITE = 32;

/** 指针视差的最大位移（px，按粒子深度缩放）。 */
const PARALLAX_PX = 14;

export interface AmbientFieldProps {
  /** 空态首页为 true；进入会话后转 false（淡出并停循环）。 */
  active: boolean;
}

export function AmbientField(props: AmbientFieldProps): React.JSX.Element | null {
  const [tier, setTier] = useState<AmbientTier>(() => bootAmbientTier());
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const { active } = props;

  useEffect(() => {
    const onTier = (): void => { setTier(readAmbientTier()); };
    window.addEventListener(AMBIENT_EVENT, onTier);
    return () => { window.removeEventListener(AMBIENT_EVENT, onTier); };
  }, []);

  const count = ambientParticleCount(tier);

  useEffect(() => {
    const cv = canvasRef.current;
    if (cv === null || count === 0) return;
    const ctx = cv.getContext("2d");
    if (ctx === null) return;

    const still = appMotionReduced();
    let width = 1;
    let height = 1;
    let sprites: HTMLCanvasElement[] = [];
    const px = new Float32Array(count);
    const py = new Float32Array(count);
    const vx = new Float32Array(count);
    const vy = new Float32Array(count);
    const size = new Float32Array(count);
    const depth = new Float32Array(count);
    const phase = new Float32Array(count);
    let targetX = 0;
    let targetY = 0;
    let smoothX = 0;
    let smoothY = 0;

    const seed = (): void => {
      for (let i = 0; i < count; i += 1) {
        const d = 0.35 + Math.random() * 0.65;
        depth[i] = d;
        px[i] = Math.random() * width;
        py[i] = Math.random() * height;
        // 横向只做极慢的漂移，纵向缓慢上浮；速度按深度缩放 ⇒ 远慢近快。
        vx[i] = (Math.random() - 0.5) * 0.014 * d;
        vy[i] = -(0.006 + Math.random() * 0.018) * d;
        // 精灵半径：近处略大、远处略小；柔光核只有 1–2px，所以大的是**晕**不是**点**。
        size[i] = 3 + d * 5;
        phase[i] = Math.random() * 6.2832;
      }
    };

    const readInk = (): void => {
      const style = getComputedStyle(document.documentElement);
      const hues = ["--ambient-ink-a", "--ambient-ink-b"]
        .map((name) => style.getPropertyValue(name).trim())
        .filter((v) => v !== "");
      // 读不到就保留上一批精灵：绝不拿空串去拼颜色（`hsl( / 0.1)` 会直接抛错）。
      if (hues.length === 0) return;
      sprites = hues.flatMap((triplet) => ALPHAS.map((a) => {
        const s = document.createElement("canvas");
        s.width = SPRITE;
        s.height = SPRITE;
        const c = s.getContext("2d");
        if (c !== null) {
          const half = SPRITE / 2;
          const g = c.createRadialGradient(half, half, 0, half, half, half);
          g.addColorStop(0, `hsl(${triplet} / ${a})`);
          g.addColorStop(0.28, `hsl(${triplet} / ${a * 0.42})`);
          g.addColorStop(1, `hsl(${triplet} / 0)`);
          c.fillStyle = g;
          c.fillRect(0, 0, SPRITE, SPRITE);
        }
        return s;
      }));
    };

    const resize = (): void => {
      const rect = cv.getBoundingClientRect();
      width = Math.max(1, Math.round(rect.width));
      height = Math.max(1, Math.round(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      cv.width = Math.round(width * dpr);
      cv.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      readInk();
    };

    const draw = (t: number, dt: number): void => {
      ctx.clearRect(0, 0, width, height);
      smoothX += (targetX - smoothX) * 0.04;
      smoothY += (targetY - smoothY) * 0.04;
      for (let i = 0; i < count; i += 1) {
        const d = depth[i]!;
        px[i] = px[i]! + vx[i]! * dt;
        py[i] = py[i]! + vy[i]! * dt;
        if (py[i]! < -12) { py[i] = height + 12; px[i] = Math.random() * width; }
        if (px[i]! < -12) px[i] = width + 12;
        if (px[i]! > width + 12) px[i] = -12;
        const twinkle = 0.5 + 0.5 * Math.sin(phase[i]! + t * 0.0006 * (0.6 + d));
        // 精灵表按「色相 × alpha 桶」排：偶数号微粒走冷蓝、奇数号走淡紫，与两团辉光同色系。
        const hue = i % 2 === 0 ? 0 : 1;
        const sprite = sprites[hue * ALPHAS.length + Math.min(ALPHAS.length - 1, Math.floor(twinkle * ALPHAS.length))];
        if (sprite === undefined) continue;
        const r = size[i]!;
        ctx.drawImage(sprite, px[i]! + smoothX * PARALLAX_PX * d - r, py[i]! + smoothY * PARALLAX_PX * d - r, r * 2, r * 2);
      }
    };

    resize();
    seed();
    draw(0, 0);

    let raf = 0;
    let last = 0;
    let elapsed = 0;
    const step = (now: number): void => {
      const dt = Math.min(50, Math.max(0, now - last));
      last = now;
      elapsed += dt;
      draw(elapsed, dt);
      raf = window.requestAnimationFrame(step);
    };
    const start = (): void => {
      if (raf !== 0 || !active || document.visibilityState !== "visible") return;
      last = performance.now();
      raf = window.requestAnimationFrame(step);
    };
    const stop = (): void => {
      if (raf === 0) return;
      window.cancelAnimationFrame(raf);
      raf = 0;
    };

    const onVisibility = (): void => {
      if (document.visibilityState === "visible") start();
      else stop();
    };
    const onPointer = (e: PointerEvent): void => {
      targetX = (e.clientX / Math.max(1, width)) * 2 - 1;
      targetY = (e.clientY / Math.max(1, height)) * 2 - 1;
    };
    const io = new IntersectionObserver((entries) => {
      const seen = entries.some((entry) => entry.isIntersecting);
      if (seen) start();
      else stop();
    });
    // 画布**自身**的尺寸变化（侧栏收放、检查器拖宽、面板开合）不会触发 window.resize；
    // 只听 window 就会拿着旧缓冲区被浏览器拉伸 ⇒ 微粒被压成椭圆（真机截图抓到过）。
    const boxWatcher = new ResizeObserver(() => {
      resize();
      draw(elapsed, 0);
    });
    // 主题切换会改 --ambient-ink-*：属性一变就重读墨色（不是每帧读）。
    const themeWatcher = new MutationObserver(() => { readInk(); draw(elapsed, 0); });

    // 尺寸与主题两条观察在减弱动效下**也要**挂上——静帧同样不能被拉伸成椭圆。
    boxWatcher.observe(cv);
    themeWatcher.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-mode"] });
    if (still) {
      return () => {
        boxWatcher.disconnect();
        themeWatcher.disconnect();
      };
    }

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pointermove", onPointer, { passive: true });
    io.observe(cv);
    start();

    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pointermove", onPointer);
      io.disconnect();
      boxWatcher.disconnect();
      themeWatcher.disconnect();
    };
  }, [count, active]);

  if (count === 0) return null;
  return (
    <>
      <div className="ambient-aura" data-active={active ? "true" : "false"} aria-hidden="true" />
      <canvas ref={canvasRef} className="ambient-field" data-active={active ? "true" : "false"} aria-hidden="true" />
    </>
  );
}
