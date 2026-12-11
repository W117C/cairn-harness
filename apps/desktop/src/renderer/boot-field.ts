/** 开屏粒子场：微粒自外向内聚拢到品牌标周围，循环呼吸；应用壳挂载后随整屏一起淡出。
 *
 * 为什么是独立模块而不是 index.html 里的内联脚本：**CSP 是 `script-src 'self'`**，
 * 内联脚本会被直接拦掉（实测控制台报「Executing inline script violates … script-src 'self'」），
 * 画布一句都不会跑。放在 main.tsx 之前作为独立 module script 载入即可——同源、合规，
 * 且体积远小于主 bundle，先于 React 挂载执行。
 *
 * 减弱动效：只画一帧静止散布（不做 0.01ms 的假减弱）。
 */

/** 设备像素比上限：再高只是白烧填充率。 */
const MAX_DPR = 2;

/** 粒子数：启动屏只露几百毫秒，多了也只是噪声。 */
const COUNT = 46;

interface Mote {
  a: number;
  r: number;
  s: number;
  p: number;
  w: number;
}

function bootField(): void {
  const cv = document.querySelector<HTMLCanvasElement>("#boot .boot-field");
  if (cv === null) return;
  const ctx = cv.getContext("2d");
  if (ctx === null) return;

  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
  const dark = window.matchMedia?.("(prefers-color-scheme: dark)").matches === true;
  // 与应用内氛围层同色系（冷蓝 / 淡紫），不用灰黑——灰黑圆点在白底上读作「灰尘」而不是「微粒」。
  const hues = dark
    ? ["hsl(214 90% 72%)", "hsl(262 80% 76%)"]
    : ["hsl(214 60% 56%)", "hsl(262 55% 62%)"];
  const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);

  let width = 0;
  let height = 0;
  let cx = 0;
  let cy = 0;
  let radius = 0;

  const size = (): void => {
    width = window.innerWidth;
    height = window.innerHeight;
    cv.width = Math.round(width * dpr);
    cv.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cx = width / 2;
    cy = height / 2 - 26;
    radius = Math.min(width, height) * 0.44;
  };
  size();
  window.addEventListener("resize", size);

  const motes: Mote[] = [];
  for (let i = 0; i < COUNT; i += 1) {
    motes.push({
      a: Math.random() * 6.2832,
      r: 0.3 + Math.random() * 0.7,
      s: 0.7 + Math.random() * 1.5,
      p: Math.random(),
      w: 0.5 + Math.random() * 0.9,
    });
  }

  const draw = (t: number): void => {
    ctx.clearRect(0, 0, width, height);
    for (let i = 0; i < motes.length; i += 1) {
      const q = motes[i]!;
      const k = reduced ? q.p : (q.p + (t / 3200) * q.w) % 1;
      const rr = radius * (1 - k) * q.r + 30;
      const ang = q.a + k * 1.4;
      const alpha = Math.sin(k * Math.PI) * 0.5;
      if (alpha <= 0.01) continue;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = hues[i % hues.length]!;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(ang) * rr, cy + Math.sin(ang) * rr, q.s, 0, 6.2832);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  };

  if (reduced) {
    draw(0);
    return;
  }

  let fadeAt = 0;
  const loop = (t: number): void => {
    const root = document.getElementById("root");
    if (root !== null && root.children.length > 0 && fadeAt === 0) fadeAt = t;
    // 壳挂载后立刻停绘 2×DPR 画布以免与 React 首帧抢主线程；600ms 后连同 #boot 节点一并摘除。
    if (fadeAt !== 0 && t - fadeAt > 600) {
      window.removeEventListener("resize", size);
      document.getElementById("boot")?.remove();
      return;
    }
    if (fadeAt === 0) draw(t);
    window.requestAnimationFrame(loop);
  };
  window.requestAnimationFrame(loop);
}

try {
  bootField();
} catch {
  /* 启动屏只是装饰：画不出来就静默退回纯标记 */
}
